/**
 * BENDR performances returned into CUTR (project format 3): how they play over the arrangement.
 *
 * A returned performance lies over a span. The shots underneath are untouched; the evaluator works
 * the arrangement out as always and then, inside the span, lets the take have its say:
 *
 *   REPLACE   the take plays the span as BENDR plays it: every control, the mixer, the bends,
 *             the GRADE (in place of the Colour Lab), the FRAME GUARD and, where the take put a
 *             different source on a channel, that source
 *   OVERLAY   only the take's chosen keys, moved toward the take by AMOUNT, over CUTR's own
 *             evaluation (so CUTR edits to everything else in the span still show)
 *
 * Switching a performance off (or removing it) gives back exactly the original. Pure, like
 * evaluate(): the same project and time give the same frame.
 */
import { BI, frameToGuard, gradeFinish, specToSource, switchToGlobal, treatmentToGrade } from '../bendr/interchange';
import type { TakeFrame, TakeIndex, TakeState } from '../../vendor/bendr/bendr-interchange.mjs';
import { clampParam, PARAM } from '../bendr/params';
import type { BendrPatch, Channel, ParamMap } from '../bendr/types';
import type { PerformanceOverlay, Project, ShotSource } from '../project/schema';
import { ASPECTS } from '../project/schema';
import { sourceSig } from '../playback/driver';
import { hash32 } from '../util/rng';
import type { ChannelState, FrameState, Timeline } from './evaluate';

const CH: Channel[] = ['A', 'B', 'C', 'D'];

interface Prepared {
  idx: TakeIndex;
  len: number;
  sources: unknown[];
}
const cache = new WeakMap<BendrPatch, Prepared>();

function prepare(p: BendrPatch): Prepared {
  let c = cache.get(p);
  if (!c) {
    const take = BI.takeNormalize(p.perfTake);
    c = { idx: BI.takeIndex(take), len: BI.takeLength(take, typeof p.perfLen === 'number' ? p.perfLen : 0), sources: Array.isArray(p.perfSources) ? p.perfSources : [] };
    cache.set(p, c);
  }
  return c;
}

/** The take's state at project time t (null outside its span). */
export function sampleOverlay(o: PerformanceOverlay, t: number): TakeState | null {
  if (t < o.start || t >= o.end) return null;
  const c = prepare(o.patch);
  return BI.takeSample(c.idx, Math.max(0, Math.min(c.len, t - (o.origin ?? o.start))));
}

/** Which performances are playing at t (enabled, covering t), in the order they apply. */
export function activeOverlays(p: Project, t: number): PerformanceOverlay[] {
  return (p.performances ?? []).filter((o) => o.enabled && t >= o.start && t < o.end);
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function sourceAspect(p: Project, src: ShotSource): number {
  if (src.kind !== 'media') return 1;
  const m = p.media.find((x) => x.id === src.mediaId);
  if (!m?.width || !m.height) return 1;
  return m.width / m.height / ASPECTS[p.output.aspect];
}

/** Lay every active performance over an evaluated frame (in place). */
export function applyPerformances(tl: Timeline, f: FrameState): void {
  const list = activeOverlays(tl.project, f.time);
  if (!list.length) return;
  f.performances = [];
  for (const o of list) {
    const s = sampleOverlay(o, f.time);
    if (!s) continue;
    applyOne(tl, f, o, s);
    f.performances.push(o.id);
  }
}

function applyOne(tl: Timeline, f: FrameState, o: PerformanceOverlay, s: TakeState): void {
  const replace = o.mode === 'replace';
  const k = replace ? 1 : Math.max(0, Math.min(1, o.amount));
  const want = replace ? null : new Set(o.keys);
  const has = (key: string) => key in s.v && (!want || want.has(key));
  const mixNum = (a: number | undefined, b: number, id: string) => clampParam(id, k >= 1 || a === undefined ? b : a + (b - a) * k);
  const local = f.time - (o.origin ?? o.start);

  // sources: where the take put a different source on a live channel, it plays that one
  if (replace) for (const st of f.live) {
    const i = s.src[st.ch];
    if (i === undefined) continue;
    const spec = BI.sourceNormalize(prepare(o.patch).sources[i]);
    if (!spec) continue;
    const src = specToSource(tl.project, spec);
    if (!src || sourceSig(src) === sourceSig(st.source)) continue;
    const at = s.srcAt[st.ch] ?? 0;
    swapSource(st, src, spec, o, at, local);
  }

  // channel controls
  for (const st of f.live) {
    if (st.key.startsWith('title:') && !replace) continue;
    for (const key in s.v) {
      if (!has(key)) continue;
      const pk = BI.parseKey(key);
      if (pk.kind !== 'channel' || pk.ch !== st.ch) continue;
      const v = s.v[key];
      if (!num(v) || !PARAM[pk.id] || PARAM[pk.id]!.master) continue;
      st.params[pk.id] = mixNum(st.params[pk.id], v, pk.id);
    }
  }

  // master controls (GRADE's apart) and switches
  const grade: ParamMap = {};
  let gradeTouched = false;
  let bends: Record<string, boolean> | null = null;
  for (const key in s.v) {
    if (!has(key)) continue;
    const pk = BI.parseKey(key);
    const v = s.v[key]!;
    if (pk.kind === 'master') {
      if (!num(v) || !PARAM[pk.id]?.master) continue;
      if (pk.id.startsWith('grade')) { grade[pk.id] = v; gradeTouched = true; continue; }
      // the mixer positions are CUTR's cut: a take's own are kept only when it replaces
      if (!replace && (pk.id === 'abMix' || pk.id === 'cdMix' || pk.id === 'busMix')) continue;
      f.master[pk.id] = mixNum(f.master[pk.id], v, pk.id);
    } else if (pk.kind === 'switch' && !pk.ch) {
      if (BI.BENDS.includes(pk.name)) { (bends ??= {})[pk.name] = !!v; continue; }
      if (pk.name === 'pal') { gradeTouched = true; continue; }
      if (pk.name === 'fg') continue;
      if (/^b[12][ab]$/.test(pk.name)) continue; // bus routing stays CUTR's (it follows the cut)
      switchToGlobal(f.globals, pk.name, v);
    }
  }
  if (bends) f.bends = { held: bends, ch: f.live[0]?.ch ?? 'A' };

  // GRADE: the take's grade in place of the Colour Lab's (an overlay blends between them)
  if (replace || gradeTouched) {
    const own = treatmentToGrade(f.grade?.treatment ?? null, f.grade?.hue ?? 0);
    const m: ParamMap = { ...own.master };
    for (const id in BI.GRADE_NEUTRAL) {
      const v = replace ? (num(s.v['M:' + id]) ? (s.v['M:' + id] as number) : BI.GRADE_NEUTRAL[id]!) : grade[id];
      if (v === undefined) continue;
      m[id] = k >= 1 ? v : (m[id] ?? 0) + (v - (m[id] ?? 0)) * k;
    }
    const palKey = replace || (want?.has('#pal') ?? false);
    const palette = palKey && typeof s.v['#pal'] === 'string' ? BI.paletteFrom(s.v['#pal']) : own.palette;
    // hue cycling in the take turns with CUTR's tempo, as it turned with BENDR's
    const cycle = m.gradeCycle ?? 0;
    if (cycle) m.gradeHue = (m.gradeHue ?? 0) + cycle * (tl.tempo.free ? f.time / 16 : tl.tempo.barAt(f.time) / 8);
    f.finish = gradeFinish(m, palette);
  }

  // FRAME GUARD: the take's guard holds its own controls, as it does in BENDR
  if (replace || want?.has('#fg') || CH.some((c) => want?.has('#fg:' + c))) {
    const master = typeof s.v['#fg'] === 'string' ? BI.guardParse(s.v['#fg'] as string) : null;
    const gm = master ?? (f.frame ? frameToGuard(f.frame.master) : null);
    for (const st of f.live) {
      if (st.key.startsWith('title:')) continue;
      const own = typeof s.v['#fg:' + st.ch] === 'string' && s.v['#fg:' + st.ch] ? BI.guardParse(s.v['#fg:' + st.ch] as string) : null;
      BI.guardChannel(st.params, own ?? gm, sourceAspect(tl.project, st.source), clampParam);
    }
    if (gm) {
      BI.guardMaster(f.master, gm);
      if (gm.mode !== 'free') f.globals.edgeMode = BI.guardEdgeMode(gm);
      else if (typeof s.v['#edge'] === 'number') f.globals.edgeMode = s.v['#edge'] as number;
    }
  }
}

/** Put the take's source on a channel: it starts (and resets) where the take changed it. */
function swapSource(st: ChannelState, src: ShotSource, spec: Record<string, unknown>, o: PerformanceOverlay, at: number, local: number): void {
  const since = Math.max(0, local - at);
  st.source = src;
  st.key = `perf:${o.id}:${st.ch}:${at}`;
  st.onset = (o.origin ?? o.start) + at;
  st.local = since;
  st.clock = (num(spec.clock) ? spec.clock : 0) + since;
  st.video = undefined;
  if (src.kind === 'media' && spec.kind === 'file' && !spec.still) {
    const speed = num(spec.speed) ? spec.speed : 1;
    st.video = { time: (num(spec.in) ? spec.in : 0) + since * speed, rate: speed };
  }
}

/**
 * The fingerprint of what CUTR plays in a span: the shots that overlap it (with their scenes'
 * master), the titles in it, the project-wide controls and timing. A performance sent to BENDR
 * carries it; when it comes back, a different fingerprint means the project was edited there in
 * the meantime.
 */
export function spanFingerprint(p: Project, start: number, end: number): string {
  const shots = p.scenes.flatMap((sc) => sc.shots.filter((s) => s.end > start && s.start < end).map((s) => ({ s, m: sc.master, e: sc.events.filter((e) => e.time < end && e.time + e.duration > start) })));
  const titles = p.titles.filter((t) => t.end > start && t.start < end);
  const others = (p.performances ?? []).filter((o) => o.end > start && o.start < end).map((o) => [o.id, o.enabled, o.mode, o.amount, o.keys]);
  const body = JSON.stringify([shots, titles, p.controls ?? null, p.tempo, p.output.aspect, p.director.reducedFlashing, others]);
  return (hash32(body, 'span') >>> 0).toString(16).padStart(8, '0') + ':' + (hash32(body, 'span2') >>> 0).toString(16).padStart(8, '0');
}

/** What a returned take changed relative to the take that was sent (its perfOrig). */
export function changedKeys(patch: BendrPatch): { changed: string[]; unknown: boolean } {
  const take = BI.takeNormalize(patch.perfTake);
  const orig = Array.isArray(patch.perfOrig) ? BI.takeNormalize(patch.perfOrig) : null;
  const keys = Object.keys(BI.takeKeys(take));
  if (!orig || !orig.length) return { changed: keys, unknown: true };
  const lane = (t: TakeFrame[], k: string) => JSON.stringify(BI.takeLane(t, k));
  const all = new Set([...keys, ...Object.keys(BI.takeKeys(orig))]);
  const changed = [...all].filter((k) => lane(take, k) !== lane(orig, k));
  // a changed source table or source changes count as a change to the sources
  const srcs = (t: TakeFrame[]) => JSON.stringify(t.filter((x) => x.src).map((x) => [x.t, x.src]));
  if (srcs(take) !== srcs(orig)) changed.push('src');
  return { changed, unknown: false };
}
