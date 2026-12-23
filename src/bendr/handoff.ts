/**
 * SEND TO BENDR: hand material to standalone BENDR as files (BENDR is a separate page with its
 * own storage, so the handoff is always a file the user opens with BENDR's own LOAD):
 *
 *   CURRENT LOOK     the engine's whole state at the playhead as a BENDR patch (.json)
 *   PERFORMANCE      a shot or region as a BENDR patch carrying a performance take: BENDR's own
 *                    recorder format (perfTake: keyframes of every control at 24 Hz, only what
 *                    changed), recorded by rendering the span through the engine frame by frame
 *   RENDERED CLIP    the span exported as video (with or without the song)
 *   STILL            one frame as PNG
 *   PACKAGE          a .zip with the patch (and performance), the media files it uses, a
 *                    thumbnail, and cutr.json describing where it came from and what BENDR
 *                    cannot reproduce
 *
 * What BENDR cannot hold is listed (disclosures()), never silently dropped. Every patch is
 * checked by loading it into a second, editor-mode copy of the pinned BENDR (verifyPatch).
 */
import { createZip } from '@slopfactory/core/export';
import type { App } from '../app/app';
import { controlsOf } from '../control/defaults';
import type { GuardSettings, SourceSpec, TakeFrame } from '../../vendor/bendr/bendr-interchange.mjs';
import { sourceSig } from '../playback/driver';
import { buildTimeline, evaluate, frameOf, type FrameState, type Timeline } from '../timeline/evaluate';
import { spanFingerprint } from '../timeline/performance';
import { BendrEngine } from './adapter';
import { BI, frameToGuard, mediaRef, sourceSpec, treatmentToGrade } from './interchange';
import type { BendrPatch, Channel, ParamMap } from './types';

const CHANNELS: Channel[] = ['A', 'B', 'C', 'D'];

export const PERF_HZ = 24;

export interface Span {
  start: number;
  end: number;
}

export interface PerfResult {
  patch: BendrPatch;
  frames: number;
  keys: number;
  /** the passage's length (the take is `preroll` longer) */
  len: number;
  preroll: number;
  /** project time of the take's t = 0 */
  origin: number;
}

/** Render the timeline exactly from the span's channel onsets up to `t` (the engine is claimed). */
async function renderTo(app: App, tl: Timeline, from: number, to: number, each?: (k: number, t: number) => void, signal?: AbortSignal): Promise<void> {
  const d = app.driver!;
  const fps = app.project.output.fps;
  d.invalidate();
  d.bridge.flushAll();
  const f0 = evaluate(tl, from);
  const onset = f0.live.length ? Math.min(...f0.live.map((l) => l.onset)) : from;
  const first = frameOf(Math.max(onset, from - 2), fps);
  const last = frameOf(to, fps);
  for (let k = first; k <= last; k++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const f = evaluate(tl, k / fps);
    await d.prepare(f);
    await d.render(f, k, 1 / fps, { exact: true });
    each?.(k, k / fps);
    if (k % 12 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}

/**
 * CURRENT LOOK: the engine's whole state at `t`, as BENDR's own SAVE writes it, with the Colour
 * Lab grade as BENDR GRADE, Frame Control as FRAME GUARD, and each channel's source by spec
 * (footage by content hash).
 */
export async function captureLook(app: App, t: number, tl: Timeline = app.timeline): Promise<BendrPatch> {
  if (!app.driver) throw new Error('BENDR is not running');
  const tlFree = buildTimeline(tl.project, tl.analysis, { ...(tl.bypass ?? {}), frame: true });
  await app.claimEngine();
  try {
    await renderTo(app, tlFree, t, t);
    const p = app.driver.bridge.capturePatch();
    p.perfTake = [];
    p.perfLen = 0;
    const f = evaluate(tlFree, t);
    const fp = evaluate(tl, t);
    const g = treatmentToGrade(f.grade?.treatment ?? null, f.grade?.hue ?? 0);
    p.master = { ...(p.master as ParamMap), ...g.master };
    p.gradePalette = g.palette;
    const chan: Record<string, GuardSettings> = {};
    const gm = frameToGuard(fp.frame?.master);
    for (const ch of CHANNELS) {
      const own = fp.frame?.ch[ch];
      if (own && BI.guardString(frameToGuard(own)) !== BI.guardString(gm)) chan[ch] = frameToGuard(own);
    }
    p.frameGuard = { ...gm, chan };
    const srcFile: Record<string, SourceSpec> = {};
    const used = new Set<string>();
    for (const st of f.live) {
      const spec = sourceSpec(tl.project, st.source, st.clock, 0);
      if (spec.kind === 'file' && st.video) spec.in = st.video.time;
      if (spec.kind !== 'file') continue;
      srcFile[st.ch] = spec;
      used.add(String(spec.media));
    }
    p.srcFile = srcFile;
    p.media = tl.project.media.filter((m) => used.has(m.hash)).map((m) => mediaRef(m));
    return p;
  } finally {
    app.releaseEngine();
  }
}

/** How long a performance may reach back before its passage to fill feedback and delays. */
export const MAX_PREROLL = 4;

export interface CaptureOptions {
  /** CUTR's version, written into the patch's provenance */
  cutrVersion?: string;
  /** carry pre-roll so BENDR's feedback and delays are full when the passage starts (default on) */
  preroll?: boolean;
}

/** Where a channel's source came from in the take (to notice a change). */
interface SrcSeen { key: string; sig: string }

/**
 * PERFORMANCE: render the span through the engine and sample every control 24 times a second,
 * as BENDR's recorder does, keeping only what changed (BENDR take format 2):
 *
 *   controls      every channel and master control, before Frame Control, so BENDR's FRAME GUARD
 *                 (set from Frame Control) protects them, and relaxing it in BENDR shows the rest
 *   GRADE         the Colour Lab's composed grade as BENDR GRADE controls and palette, per frame
 *   FRAME GUARD   Frame Control as the guard, the picture's and each shot channel's
 *   sources       a source change (src) and a reset of the channel's memory at every cut
 *   marks         each shot's start, named
 *   song          a reference to the song by content hash, at the passage's place in it
 *   pre-roll      the take starts up to MAX_PREROLL s before the passage, at the onset of the
 *                 shots already playing, so feedback and delays are full when it starts; the
 *                 passage is the take's loop (perfLoop) and its marks say where it is
 *   ext.cutr      where it came from (project, span, a fingerprint of the span) so CUTR can tell,
 *                 when it comes back, whether the project changed in the meantime
 */
export async function capturePerformance(app: App, span: Span, onProgress?: (f: number) => void, signal?: AbortSignal, tl: Timeline = app.timeline, opts: CaptureOptions = {}): Promise<PerfResult> {
  if (!app.driver) throw new Error('BENDR is not running');
  const b = app.driver.bridge;
  const project = tl.project;
  const fps = project.output.fps;
  // values before Frame Control (it travels as BENDR's FRAME GUARD); the frame settings themselves
  // come from the ordinary evaluation
  const tlFree = buildTimeline(project, tl.analysis, { ...(tl.bypass ?? {}), frame: true });
  const f0 = evaluate(tl, span.start);
  const earliest = f0.live.filter((l) => !l.key.startsWith('title:')).reduce((m, l) => Math.min(m, l.onset), span.start);
  const preroll = opts.preroll === false ? 0 : Math.max(0, Math.min(MAX_PREROLL, span.start - earliest));
  const origin = Math.max(0, span.start - preroll);
  await app.claimEngine();
  try {
    await renderTo(app, tlFree, origin, origin, undefined, signal);
    const patch = b.capturePatch();
    // CUTR loads sources by URL: the take says what they are (by content hash), not the engine
    delete patch.srcFile;
    const sources: SourceSpec[] = [];
    const srcIndex = new Map<string, number>();
    const srcOf = (spec: SourceSpec) => {
      const k = BI.sourceKey(spec);
      let i = srcIndex.get(k);
      if (i === undefined) { i = sources.length; sources.push(BI.sourceNormalize(spec)!); srcIndex.set(k, i); }
      return i;
    };
    const seen = new Map<Channel, SrcSeen>();
    const extras = new Map<number, { src: Record<string, number>; reset: Set<string> }>();
    const extraAt = (t: number) => {
      const k = Math.round(Math.max(0, t) * 1e4) / 1e4;
      let e = extras.get(k);
      if (!e) { e = { src: {}, reset: new Set() }; extras.set(k, e); }
      return e;
    };
    const media = new Set<string>();
    /** the controls BENDR's recorder would see at this frame, with CUTR's colour and frame */
    const flatAt = (time: number, fFree: FrameState): Record<string, number | string> => {
      const v = b.perfFlat() as Record<string, number | string>;
      const fp = evaluate(tl, time);
      const g = treatmentToGrade(fFree.grade?.treatment ?? null, fFree.grade?.hue ?? 0);
      for (const id in g.master) v['M:' + id] = g.master[id]!;
      v['#pal'] = BI.paletteString(g.palette);
      const fm = fp.frame?.master ?? null;
      const gm = BI.guardString(frameToGuard(fm));
      v['#fg'] = gm;
      for (const ch of CHANNELS) {
        const own = fp.frame?.ch[ch];
        const s2 = own ? BI.guardString(frameToGuard(own)) : '';
        v['#fg:' + ch] = s2 && s2 !== gm ? s2 : '';
      }
      // sources: a change of shot on a channel is a source change and a fresh start there
      for (const st of fFree.live) {
        const sig = sourceSig(st.source);
        const was = seen.get(st.ch);
        if (was && was.key === st.key && was.sig === sig) continue;
        const arrive = Math.max(origin, st.onset);
        const since = time - arrive;
        const spec = sourceSpec(project, st.source, st.clock - since, 0);
        if (spec.kind === 'file' && st.video) {
          spec.in = Math.max(0, st.video.time - since * (st.video.rate || 0));
          spec.speed = st.video.rate;
          if (st.source.kind === 'media' && (st.source.reverse || st.source.runout === 'pingpong')) spec.speed = st.video.rate;
        }
        if (spec.kind === 'file') media.add(String(spec.media));
        const e = extraAt(arrive - origin);
        e.src[st.ch] = srcOf(spec);
        if (was && was.key !== st.key) e.reset.add(st.ch);
        if (!was && st.onset > origin) e.reset.add(st.ch);
        seen.set(st.ch, { key: st.key, sig });
      }
      return v;
    };
    const fStart = evaluate(tlFree, origin);
    const first = flatAt(origin, fStart);
    const data: TakeFrame[] = [{ t: 0, v: { ...first } }];
    const last = { ...first };
    let next = 1 / PERF_HZ;
    const len = span.end - origin;
    const k0 = frameOf(origin, fps);
    const kEnd = frameOf(span.end, fps);
    const total = Math.max(1, kEnd - k0);
    let keys = 0;
    for (let k = k0 + 1; k <= kEnd; k++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const time = k / fps;
      const f = evaluate(tlFree, time);
      await app.driver.prepare(f);
      await app.driver.render(f, k, 1 / fps, { exact: true });
      const t = time - origin;
      if (t + 1e-6 >= next) {
        next += 1 / PERF_HZ;
        const now = flatAt(time, f);
        const d: Record<string, number | string> = {};
        let n = 0;
        for (const key in now) if (now[key] !== last[key]) { d[key] = now[key]!; last[key] = now[key]!; n++; }
        if (n) { data.push({ t: Math.round(t * 1e4) / 1e4, v: d }); keys += n; }
      }
      if (k % 12 === 0) {
        onProgress?.((k - k0) / total);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    // source changes and resets go on keyframes at their own moments
    for (const [t, e] of extras) {
      let fr = data.find((x) => Math.abs(x.t - t) < 1e-6);
      if (!fr) { fr = { t, v: {} }; data.push(fr); }
      if (Object.keys(e.src).length) fr.src = { ...(fr.src ?? {}), ...e.src };
      if (e.reset.size) fr.reset = [...e.reset];
    }
    data.sort((a, c) => a.t - c.t);
    // the patch opens on the take's first frame: its grade, palette and guard too
    const g0 = treatmentToGrade(fStart.grade?.treatment ?? null, fStart.grade?.hue ?? 0);
    patch.master = { ...(patch.master as ParamMap), ...g0.master };
    patch.gradePalette = g0.palette;
    const fg0 = BI.guardParse(String(first['#fg'])) ?? BI.guardDefault('free');
    const chanGuard: Record<string, GuardSettings> = {};
    for (const ch of CHANNELS) if (first['#fg:' + ch]) chanGuard[ch] = BI.guardParse(String(first['#fg:' + ch]))!;
    patch.frameGuard = { ...fg0, chan: chanGuard };
    // the take itself
    patch.perfV = 2;
    patch.perfTake = data;
    patch.perfLen = Math.round(len * 1e4) / 1e4;
    patch.perfSources = sources;
    const marks = tl.shots
      .filter((s) => s.shot.end > span.start && s.shot.start < span.end)
      .map((s) => ({ t: Math.round(Math.max(0, s.shot.start - origin) * 1e4) / 1e4, name: `${(project.sections.find((x) => x.id === s.scene.sectionId)?.label ?? 'SHOT')} ${s.index + 1}`.toUpperCase() }));
    if (preroll > 0) marks.unshift({ t: Math.round(preroll * 1e4) / 1e4, name: 'PASSAGE' });
    patch.perfMarks = marks;
    patch.perfLoop = { a: Math.round(preroll * 1e4) / 1e4, b: patch.perfLen, on: preroll > 0 };
    const refs = project.media.filter((m) => media.has(m.hash)).map((m) => mediaRef(m));
    if (project.song) {
      const sm = project.media.find((m) => m.id === project.song!.mediaId);
      const song = { id: project.song.hash, hash: project.song.hash, name: project.song.name, bytes: project.song.bytes, mime: sm?.mime ?? 'audio/wav', kind: 'audio' as const };
      patch.perfAudio = { media: song.hash, offset: Math.round(origin * 1e4) / 1e4, name: song.name };
      refs.push(song);
    }
    patch.media = refs;
    patch.ext = {
      ...((patch.ext as Record<string, unknown>) ?? {}),
      cutr: {
        v: 1,
        app: 'cutr',
        version: opts.cutrVersion ?? '',
        project: project.id,
        projectName: project.name,
        span: { start: span.start, end: span.end },
        origin,
        preroll,
        base: spanFingerprint(project, span.start, span.end),
        ref: 'cutr-' + Math.random().toString(36).slice(2, 10),
        sentAt: new Date().toISOString(),
        shots: marks.length,
      },
    };
    return { patch, frames: data.length, keys, len: span.end - span.start, preroll, origin };
  } finally {
    app.releaseEngine();
  }
}

export type FidelityStatus = 'SUPPORTED' | 'RECORDED' | 'APPROXIMATE' | 'PRE-ROLL' | 'NOT CARRIED' | 'NONE IN SPAN';

export interface FidelityRow {
  area: string;
  status: FidelityStatus;
  note: string;
}

export interface Fidelity {
  /** the transfer is an editable BENDR performance (always, for a performance) */
  editable: boolean;
  /** CUTR never claims a visually exact match it has not proven frame by frame */
  visuallyExact: 'NOT PROVEN';
  rows: FidelityRow[];
}

/**
 * What a PERFORMANCE of this span carries into BENDR, area by area. An EDITABLE transfer is not
 * the same as visually exact output: BENDR plays the take with its own clock, its own chance and
 * its own analysis of the song, so the result is never called exact unless it has been compared.
 */
export function fidelity(app: App, span: Span, tl: Timeline = app.timeline): Fidelity {
  const p = tl.project;
  const c = controlsOf(p);
  const shots = tl.shots.filter((s) => s.shot.end > span.start && s.shot.start < Math.max(span.end, span.start + 1e-3));
  const rows: FidelityRow[] = [];
  const row = (area: string, status: FidelityStatus, note: string) => rows.push({ area, status, note });
  const media = shots.flatMap((s) => (s.shot.source.kind === 'media' ? [s.shot.source] : []));
  const srcs = new Set(shots.map((s) => sourceSig(s.shot.source)));
  const odd = media.filter((m) => m.reverse || m.runout === 'pingpong' || m.runout === 'last');
  const missing = media.filter((m) => !p.media.some((x) => x.id === m.mediaId && !x.missing));
  row('SOURCES', odd.length || missing.length ? 'APPROXIMATE' : 'SUPPORTED',
    `${srcs.size} source${srcs.size === 1 ? '' : 's'}; each cut changes the channel's source at its moment and starts its memory again.` +
    (odd.length ? ' Footage played backwards, ping-pong or held on its last frame plays forwards and loops in BENDR.' : '') +
    (missing.length ? ` ${missing.length} clip${missing.length === 1 ? ' is' : 's are'} missing here, so BENDR will ask for ${missing.length === 1 ? 'it' : 'them'}.` : '') +
    (media.length ? ' Footage goes by content hash: the package or the live link carries the files, and BENDR never loads one twice.' : ''));
  row('GENERATOR SETTINGS', 'SUPPORTED', 'Patterns, synth shapes, waves and colours, text and shaders, with every channel control.');
  row('SHOT TIMINGS', 'SUPPORTED', `${shots.length} shot${shots.length === 1 ? '' : 's'}, each a named mark in the take.`);
  const trans = shots.filter((s, i) => i > 0 && s.shot.transition.duration > 0).length;
  row('TRANSITIONS', trans ? 'SUPPORTED' : 'NONE IN SPAN', trans ? `${trans} mixer transition${trans === 1 ? '' : 's'}: mode, blend, key and position recorded frame by frame.` : 'Cuts only.');
  const lanes = shots.reduce((n, s) => n + s.shot.automation.filter((l) => l.enabled).length, 0);
  row('EFFECTS AND AUTOMATION', 'RECORDED', `Every control's movement (${lanes} automation lane${lanes === 1 ? '' : 's'}, events, holds, rules) as take lanes: take over, overdub, clear or restore any one in BENDR.`);
  const anyColour = !c.colour.bypass && (() => {
    const step = Math.max(1 / 12, (span.end - span.start) / 48);
    for (let t = span.start; t <= Math.max(span.start, span.end) + 1e-6; t += step) if (evaluate(tl, t).finish) return true;
    return false;
  })();
  row('COLOUR', anyColour ? 'SUPPORTED' : 'NONE IN SPAN', anyColour ? 'The Colour Lab grade (corrections, palettes, restriction, dithering, hue cycling) as BENDR GRADE controls: the same numbers reach the same shader.' : 'No Colour Lab grade in this span; GRADE starts neutral.');
  const fm = c.frame.mode !== 'free' || Object.keys(c.frameShots).length || Object.keys(c.frameScenes).length;
  row('FRAME CONTROL', c.frameBypass || !fm ? 'NONE IN SPAN' : 'SUPPORTED', fm && !c.frameBypass ? 'As BENDR FRAME GUARD (mode, features, edge fill, per channel), holding the same controls the same way. The take keeps the movement under it, so relaxing the guard in BENDR shows it.' : 'Frame Control is FREE here.');
  const audioLanes = shots.some((s) => s.shot.automation.some((l) => l.enabled && ['bass', 'mid', 'high', 'rms', 'loudness', 'centroid', 'flux', 'density', 'onset', 'kick', 'hat'].includes(l.source)));
  row('AUDIO RESPONSE', 'APPROXIMATE', (audioLanes ? 'The song\'s effect on the controls is recorded as movement, so it plays the same. ' : '') + 'BENDR\'s own sound-reactive effects listen to BENDR\'s analysis of the song, which is close to CUTR\'s but not the same.');
  const f0 = evaluate(tl, span.start);
  const earliest = f0.live.filter((l) => !l.key.startsWith('title:')).reduce((m, l) => Math.min(m, l.onset), span.start);
  const need = span.start - earliest;
  row('FEEDBACK STATE', need <= 1e-3 ? 'SUPPORTED' : need <= MAX_PREROLL ? 'PRE-ROLL' : 'APPROXIMATE',
    need <= 1e-3 ? 'The passage starts on a cut, where the memory starts empty anyway.'
      : need <= MAX_PREROLL ? `The take starts ${need.toFixed(2)} s early, at the shot's start, so feedback, trails and delays are full when the passage begins; the passage is its loop.`
        : `The shot started ${need.toFixed(1)} s before the passage; the take carries the last ${MAX_PREROLL} s, so very long feedback trails may differ.`);
  row('CHANCE', 'APPROXIMATE', 'Noise, grain and glitch timing come from BENDR\'s own random numbers, not CUTR\'s per-frame seeds.');
  if (p.titles.some((t) => t.end > span.start && t.start < span.end)) row('TITLES', 'SUPPORTED', 'Each title is a text source on channel D, changing when the title does.');
  return { editable: true, visuallyExact: 'NOT PROVEN', rows };
}

/** What BENDR cannot reproduce of this span, in words. */
export function disclosures(app: App, span: Span, kind: 'look' | 'performance' | 'clip' | 'still' | 'package', tl: Timeline = app.timeline): string[] {
  if (kind === 'clip' || kind === 'still') return [];
  const out: string[] = [];
  const c = controlsOf(tl.project);
  if (kind === 'look') {
    const shots = tl.shots.filter((s) => s.shot.end > span.start && s.shot.start <= span.start);
    if (shots.some((s) => s.shot.source.kind === 'media')) out.push('Footage and stills: a patch names them by content hash; the package carries the files.');
    return out;
  }
  for (const r of fidelity(app, span, tl).rows) if (r.status === 'APPROXIMATE') out.push(`${r.area}: ${r.note}`);
  if (c.holds.some((h) => h.end > span.start && h.start < span.end && h.behaviour === 'evolve')) out.push('An EVOLVE hold drifts the look over time: the performance records the drift as control movement.');
  return out;
}

/** Load a patch into a second, editor-mode copy of the pinned BENDR and read it back. */
export async function verifyPatch(patch: BendrPatch): Promise<{ ok: boolean; frames: number; len: number; problem?: string }> {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '320px', height: '180px', visibility: 'hidden' });
  document.body.append(host);
  let e: BendrEngine | null = null;
  try {
    e = await BendrEngine.create({ host, mode: 'editor' });
    e.bridge.applyPatch(JSON.parse(JSON.stringify(patch)) as BendrPatch);
    const info = e.bridge.perfInfo();
    const want = Array.isArray(patch.perfTake) ? (patch.perfTake as unknown[]).length : 0;
    const ok = info.frames === want;
    return { ok, frames: info.frames, len: info.len, problem: ok ? undefined : `BENDR read ${info.frames} of ${want} performance keyframes` };
  } catch (err) {
    return { ok: false, frames: 0, len: 0, problem: err instanceof Error ? err.message : String(err) };
  } finally {
    e?.dispose();
    host.remove();
  }
}

/** A file's bytes by content hash: the media library, or the song store. */
export async function mediaBlob(app: App, hash: string): Promise<Blob | null> {
  const rec = await app.library.store.get(hash).catch(() => null);
  if (rec) return rec.blob;
  const s = await app.songs.get(hash).catch(() => null);
  return s ? new Blob([s.bytes], { type: s.type || 'audio/wav' }) : null;
}

export interface PackageInput {
  name: string;
  span: Span;
  patch: BendrPatch;
  performance: boolean;
  thumb?: Blob | null;
  disclosures: string[];
  cutrVersion: string;
}

/** The PACKAGE zip: patch, media, thumbnail and cutr.json. */
export async function buildPackage(app: App, i: PackageInput, tl: Timeline = app.timeline): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const enc = new TextEncoder();
  const shots = tl.shots.filter((s) => s.shot.end > i.span.start && s.shot.start < Math.max(i.span.end, i.span.start + 1e-3));
  const mediaIds = new Set(shots.flatMap((s) => (s.shot.source.kind === 'media' ? [s.shot.source.mediaId] : [])));
  // the song the performance was made against travels too, when the take refers to it
  if (i.performance && tl.project.song && i.patch.perfAudio) mediaIds.add(tl.project.song.mediaId);
  const media = tl.project.media.filter((m) => mediaIds.has(m.id));
  if (i.performance && tl.project.song && i.patch.perfAudio && !media.some((m) => m.id === tl.project.song!.mediaId)) {
    const s = tl.project.song;
    media.push({ id: s.mediaId, kind: 'video', name: s.name, hash: s.hash, hashMode: 'full', bytes: s.bytes, mime: 'audio/wav' } as unknown as (typeof media)[number]);
  }
  const entries = [{ name: `${i.name}.bendr.json`, data: enc.encode(JSON.stringify(i.patch)) }];
  const missing: string[] = [];
  const files: { name: string; hash: string; mime: string; bytes: number }[] = [];
  for (const m of media) {
    const blob = await mediaBlob(app, m.hash);
    if (!blob) { missing.push(m.name); continue; }
    const safe = m.name.replace(/[^\w.\- ]+/g, '_');
    entries.push({ name: `media/${safe}`, data: new Uint8Array(await blob.arrayBuffer()) });
    files.push({ name: `media/${safe}`, hash: m.hash, mime: m.mime, bytes: m.bytes });
  }
  if (i.thumb) entries.push({ name: 'thumbnail.png', data: new Uint8Array(await i.thumb.arrayBuffer()) });
  const meta = {
    format: 'cutr-bendr-package',
    version: 2,
    take: i.performance ? BI.describePatch(i.patch) : null,
    fidelity: i.performance ? fidelity(app, i.span, tl) : null,
    cutr: i.cutrVersion,
    bendr: app.engine?.info.version ?? null,
    created: new Date().toISOString(),
    project: app.project.name,
    song: app.project.song?.name ?? null,
    span: i.span,
    performance: i.performance ? { frames: (i.patch.perfTake as unknown[] | undefined)?.length ?? 0, seconds: i.patch.perfLen ?? 0, rate: PERF_HZ } : null,
    shots: shots.map((s) => ({ start: s.shot.start, end: s.shot.end, source: s.shot.source.kind, ingredients: s.shot.look.ingredients })),
    media: files,
    missing,
    notSupportedByBendr: i.disclosures,
  };
  entries.push({ name: 'cutr.json', data: enc.encode(JSON.stringify(meta, null, 1)) });
  entries.push({
    name: 'README.txt',
    data: enc.encode(
      [
        `CUTR -> BENDR package: ${i.name}`,
        '',
        `1. Open BENDR and use its LOAD button on ${i.name}.bendr.json.`,
        i.performance ? '2. Press PLAY in BENDR\'s performance strip to play the take (it loops).' : '2. The patch is a single look.',
        files.length ? '3. Footage and stills are in media/: load them into the channel source in BENDR.' : '3. No media files are needed.',
        '',
        'Not carried over:',
        ...(i.disclosures.length ? i.disclosures.map((d) => ' - ' + d) : [' - nothing']),
        '',
      ].join('\n'),
    ),
  });
  return { bytes: createZip(entries), missing };
}

/**
 * SCENE AS PATCH with footage: the patch and the shot's media file in a .zip, since a BENDR patch
 * can name a file but not hold it.
 */
export async function buildShotZip(app: App, name: string, patch: BendrPatch, mediaId: string, notes: string[], tl: Timeline = app.timeline): Promise<{ bytes: Uint8Array; file: string | null }> {
  const enc = new TextEncoder();
  const entries = [{ name: `${name}.json`, data: enc.encode(JSON.stringify(patch)) }];
  const m = tl.project.media.find((x) => x.id === mediaId);
  const rec = m ? await app.library.store.get(m.hash) : null;
  let file: string | null = null;
  if (m && rec) {
    file = m.name.replace(/[^\w.\- ]+/g, '_');
    entries.push({ name: file, data: new Uint8Array(await rec.blob.arrayBuffer()) });
  }
  entries.push({
    name: 'README.txt',
    data: enc.encode(
      [
        `CUTR -> BENDR: ${name}`,
        '',
        `1. Open BENDR and use its LOAD button on ${name}.json.`,
        file ? `2. Drop ${file} on BENDR's channel A.` : '2. The footage file was missing from CUTR\'s library, so it is not included.',
        '',
        'Not carried over:',
        ...(notes.length ? notes.map((d) => ' - ' + d) : [' - nothing']),
        '',
      ].join('\n'),
    ),
  });
  return { bytes: createZip(entries), file };
}
