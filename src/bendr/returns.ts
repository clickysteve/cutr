/**
 * Bringing an edited BENDR performance back into CUTR.
 *
 * A performance comes back as BENDR's own patch file (from the live link's RETURN, or a file the
 * user opens). CUTR reads where it came from (ext.cutr: project, span, a fingerprint of the span
 * when it was sent), what BENDR changed (the take against its perfOrig, the take as sent), and
 * whether CUTR's project changed in the span since. Then, as ONE undo step, it can:
 *
 *   REPLACE   lay the performance over the span in full (it plays as BENDR plays it); any other
 *             performance there is switched off, not deleted
 *   OVERLAY   lay only what BENDR changed over the span, on top of CUTR's own evaluation
 *   MERGE     write the changes CUTR can hold natively into the project (a steady change of a
 *             control in a shot into that shot's look, a steady grade change into a colour region,
 *             a frame guard into Frame Control, a source swapped at a cut into the shot); what is
 *             left (movement) becomes an overlay of just those controls
 *   FRIDGE    keep it in THE FRIDGE as a patch, changing nothing in the project
 *
 * The shots underneath are never changed by REPLACE or OVERLAY, so bypassing or removing the
 * performance gives back the original exactly. Nothing is ever overwritten silently: when the
 * project changed in the span since the performance was sent, the caller is told what conflicts.
 */
import type { TakeFrame, TakeIndex } from '../../vendor/bendr/bendr-interchange.mjs';
import { CORRECT_BY_ID } from '../control/colour';
import { controlsOf } from '../control/defaults';
import type { ColourTreatment, ProjectControls } from '../control/types';
import type { FridgeItem } from '../fridge/fridge';
import type { PerformanceOverlay, Project, Shot } from '../project/schema';
import { buildTimeline, evaluate, type FrameState, type Timeline } from '../timeline/evaluate';
import { changedKeys, spanFingerprint } from '../timeline/performance';
import type { SongAnalysis } from '../analysis/model';
import { BI, gradeToTreatment, guardToFrame, specToSource, treatmentToGrade } from './interchange';
import { clampParam, defaultOf, PARAM } from './params';
import type { BendrPatch, Channel, ParamMap } from './types';
import { sourceSig } from '../playback/driver';

export type ReturnChoice = 'replace' | 'overlay' | 'merge' | 'fridge';

export interface CutrProvenance {
  v: number;
  project: string;
  projectName?: string;
  span: { start: number; end: number };
  origin: number;
  preroll: number;
  base: string;
  ref: string;
  sentAt: string;
}

export interface ReturnInfo {
  ok: boolean;
  problem?: string;
  name: string;
  /** where the performance plays in the project */
  start: number;
  end: number;
  origin: number;
  provenance: CutrProvenance | null;
  /** it came from this project */
  sameProject: boolean;
  /** the project changed in the span since it was sent */
  edited: boolean;
  /** controls BENDR changed */
  changed: string[];
  /** BENDR sent no original take, so every control counts as changed */
  changeUnknown: boolean;
  /** controls both BENDR and CUTR changed since it was sent */
  conflicts: string[];
  /** a summary of what changed, by area */
  areas: { controls: number; grade: boolean; guard: boolean; sources: boolean };
  frames: number;
  seconds: number;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function provenanceOf(p: BendrPatch): CutrProvenance | null {
  const e = (p.ext as Record<string, unknown> | undefined)?.cutr as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object') return null;
  const sp = e.span as { start?: unknown; end?: unknown } | undefined;
  if (!sp || !num(sp.start) || !num(sp.end) || sp.end <= sp.start) return null;
  return {
    v: num(e.v) ? e.v : 1,
    project: String(e.project ?? ''),
    projectName: typeof e.projectName === 'string' ? e.projectName : undefined,
    span: { start: sp.start, end: sp.end },
    origin: num(e.origin) ? e.origin : sp.start,
    preroll: num(e.preroll) ? e.preroll : 0,
    base: String(e.base ?? ''),
    ref: String(e.ref ?? ''),
    sentAt: String(e.sentAt ?? ''),
  };
}

/** The value a key has in CUTR's own evaluation of a frame (pre-Frame Control), if it has one. */
function cutrValue(f: FrameState, key: string): number | string | undefined {
  const pk = BI.parseKey(key);
  if (pk.kind === 'channel') {
    const st = f.live.find((l) => l.ch === pk.ch);
    return st ? st.params[pk.id] ?? defaultOf(pk.id) : undefined;
  }
  if (pk.kind === 'master') {
    if (pk.id.startsWith('grade')) return treatmentToGrade(f.grade?.treatment ?? null, f.grade?.hue ?? 0).master[pk.id];
    return f.master[pk.id] ?? defaultOf(pk.id);
  }
  if (pk.kind === 'switch' && pk.name === 'pal') return BI.paletteString(treatmentToGrade(f.grade?.treatment ?? null, f.grade?.hue ?? 0).palette);
  return undefined;
}

/** A key's value in a sampled take; a control the take never mentions is at its default. */
function origValue(v: Record<string, number | string>, key: string): number | string | undefined {
  if (key in v) return v[key];
  const pk = BI.parseKey(key);
  if (pk.kind === 'channel' || pk.kind === 'master') return PARAM[pk.id] ? (pk.kind === 'master' && pk.id.startsWith('grade') ? BI.GRADE_NEUTRAL[pk.id] : defaultOf(pk.id)) : undefined;
  return undefined;
}

const same = (a: unknown, b: unknown) => (num(a) && num(b) ? Math.abs(a - b) < 1e-6 : a === b);

/** Sample times across a span (every 1/8 s, both ends). */
function times(start: number, end: number): number[] {
  const out: number[] = [];
  const n = Math.max(1, Math.ceil((end - start) * 8));
  for (let i = 0; i <= n; i++) out.push(Math.min(end - 1e-4, start + ((end - start) * i) / n));
  return out;
}

/**
 * Read a returned patch against the project: where it goes, what BENDR changed, and what
 * conflicts with edits made in CUTR since it was sent. `fallbackSpan` places a performance that
 * did not come from CUTR (no ext.cutr), such as one recorded in BENDR from scratch.
 */
export function readReturn(project: Project, analysis: SongAnalysis | null, patch: BendrPatch, fallbackSpan?: { start: number; end: number } | null): ReturnInfo {
  const bad = (problem: string): ReturnInfo => ({ ok: false, problem, name: '', start: 0, end: 0, origin: 0, provenance: null, sameProject: false, edited: false, changed: [], changeUnknown: true, conflicts: [], areas: { controls: 0, grade: false, guard: false, sources: false }, frames: 0, seconds: 0 });
  if (!BI.isPatch(patch)) return bad('This is not a BENDR patch.');
  const take = BI.takeNormalize(patch.perfTake);
  if (!take.length) return bad('This patch has no performance in it. Use LOAD PATCH for a single look.');
  const prov = provenanceOf(patch);
  const seconds = BI.takeLength(take, num(patch.perfLen) ? patch.perfLen : 0);
  let start: number, end: number, origin: number;
  if (prov) {
    start = prov.span.start; end = prov.span.end; origin = prov.origin;
  } else if (fallbackSpan && fallbackSpan.end > fallbackSpan.start) {
    start = fallbackSpan.start; origin = start; end = Math.min(fallbackSpan.end, start + seconds);
  } else return bad('This performance did not come from CUTR. Choose a region where it should play first.');
  if (end - start < 1e-3) return bad('The performance is too short.');
  const sameProject = !!prov && prov.project === project.id;
  const edited = !!prov && sameProject && prov.base !== spanFingerprint(project, start, end);
  const { changed, unknown } = changedKeys(patch);
  // a conflict: a control BENDR changed that CUTR's own evaluation no longer has as it was sent
  const conflicts: string[] = [];
  if (edited && !unknown && Array.isArray(patch.perfOrig)) {
    const orig = BI.takeIndex(BI.takeNormalize(patch.perfOrig));
    const tl = buildTimeline(project, analysis, { frame: true, performances: true });
    const ts = times(start, end);
    const frames = ts.map((t) => ({ t, f: evaluate(tl, t), o: BI.takeSample(orig, t - origin) }));
    for (const k of changed) {
      if (k === 'src') continue;
      if (frames.some(({ f, o }) => { const c = cutrValue(f, k); return c !== undefined && !same(c, origValue(o.v, k)); })) conflicts.push(k);
    }
    if (changed.includes('src')) conflicts.push('src');
  }
  const areas = {
    controls: changed.filter((k) => { const pk = BI.parseKey(k); return pk.kind === 'channel' || (pk.kind === 'master' && !pk.id.startsWith('grade')) || pk.kind === 'macro'; }).length,
    grade: changed.some((k) => k === '#pal' || k.startsWith('M:grade')),
    guard: changed.some((k) => k === '#fg' || k.startsWith('#fg:')),
    sources: changed.includes('src'),
  };
  const name = typeof patch.name === 'string' && patch.name ? patch.name : `BENDR ${start.toFixed(1)}-${end.toFixed(1)} s`;
  return { ok: true, name, start, end, origin, provenance: prov, sameProject, edited, changed, changeUnknown: unknown, conflicts, areas, frames: take.length, seconds };
}

const newId = () => 'perf-' + Math.random().toString(36).slice(2, 10);

/** The patch as kept in the project: BENDR's own file, minus what only BENDR needs. */
function keepPatch(patch: BendrPatch): BendrPatch {
  const p: BendrPatch = { ...patch };
  delete p.snapSlots;
  delete p.midiMap;
  return p;
}

function overlayOf(info: ReturnInfo, patch: BendrPatch, mode: 'replace' | 'overlay', keys: string[]): PerformanceOverlay {
  return {
    id: newId(),
    name: info.name,
    start: info.start,
    end: info.end,
    ...(info.origin !== info.start ? { origin: info.origin } : {}),
    mode,
    keys: mode === 'replace' ? [] : keys,
    amount: 1,
    enabled: true,
    patch: keepPatch(patch),
    from: { returnedAt: new Date().toISOString(), sentAt: info.provenance?.sentAt, bendr: typeof patch.build === 'string' ? patch.build : undefined, base: info.provenance?.base },
  };
}

export interface ReturnResult {
  project: Project;
  /** what happened, line by line, for the user */
  report: string[];
  overlay: PerformanceOverlay | null;
}

/**
 * Apply a returned performance to the project (a new project: the caller commits it as one undo
 * step). `keepCutr`: where BENDR and CUTR both changed a control, CUTR's edit stays (the default,
 * and always so for MERGE).
 */
export function applyReturn(project: Project, analysis: SongAnalysis | null, patch: BendrPatch, info: ReturnInfo, choice: Exclude<ReturnChoice, 'fridge'>, opts: { keepCutr?: boolean } = {}): ReturnResult {
  const keepCutr = opts.keepCutr !== false;
  const conflicts = new Set(keepCutr ? info.conflicts : []);
  const perf = [...(project.performances ?? [])];
  const report: string[] = [];
  if (choice === 'replace') {
    for (const o of perf) if (o.enabled && o.end > info.start && o.start < info.end) {
      o.enabled = false;
      report.push(`Switched off "${o.name}" underneath (it is kept: switch it back on any time).`);
    }
    // a replace plays the whole take; keys CUTR changed since are the user's to decide on
    const ov = overlayOf(info, patch, 'replace', []);
    perf.push(ov);
    report.unshift(`The BENDR performance now plays ${info.start.toFixed(2)} to ${info.end.toFixed(2)} s in full. The shots underneath are unchanged: bypass it to compare.`);
    if (info.conflicts.length) report.push(`It replaces ${info.conflicts.length} control${info.conflicts.length === 1 ? '' : 's'} you also changed in CUTR since sending (you chose to).`);
    return { project: { ...project, performances: perf.map((o) => ({ ...o })) }, report, overlay: ov };
  }
  const keys = info.changed.filter((k) => !conflicts.has(k) && k !== 'src');
  if (choice === 'overlay') {
    const ov = overlayOf(info, patch, 'overlay', keys);
    perf.push(ov);
    report.push(`${keys.length} changed control${keys.length === 1 ? '' : 's'} from BENDR now play over ${info.start.toFixed(2)} to ${info.end.toFixed(2)} s; everything else is CUTR's own.`);
    if (conflicts.size) report.push(`Kept CUTR's own edit of ${conflicts.size} control${conflicts.size === 1 ? '' : 's'} changed on both sides: ${[...conflicts].slice(0, 6).join(', ')}${conflicts.size > 6 ? '…' : ''}.`);
    if (info.changed.includes('src')) report.push('Source changes made in BENDR are not part of an overlay: REPLACE or MERGE carries them.');
    return { project: { ...project, performances: perf }, report, overlay: ov };
  }
  return merge(project, analysis, patch, info, keys, conflicts, report);
}

/** MERGE: native where CUTR can hold the change, an overlay for the rest. */
function merge(project: Project, analysis: SongAnalysis | null, patch: BendrPatch, info: ReturnInfo, keys: string[], conflicts: Set<string>, report: string[]): ReturnResult {
  const p: Project = structuredClone(project);
  const tl = buildTimeline(p, analysis, { frame: true, performances: true });
  const take = BI.takeNormalize(patch.perfTake);
  const idx = BI.takeIndex(take);
  const orig: TakeIndex | null = Array.isArray(patch.perfOrig) ? BI.takeIndex(BI.takeNormalize(patch.perfOrig)) : null;
  const at = (ix: TakeIndex, t: number) => BI.takeSample(ix, Math.max(0, t - info.origin));
  const merged = new Set<string>();
  const shotsById = new Map(p.scenes.flatMap((s) => s.shots.map((x) => [x.id, x] as const)));
  const inside = tl.shots.filter((s) => s.shot.start >= info.start - 1e-6 && s.shot.end <= info.end + 1e-6 && s.baseId === s.shot.id);
  const partial = tl.shots.filter((s) => s.shot.end > info.start && s.shot.start < info.end).length - inside.length;
  let nCtl = 0;
  // 1. steady changes of a control inside a whole shot go into that shot's look
  if (orig) for (const ts of inside) {
    const shot = shotsById.get(ts.shot.id)!;
    const tt = times(Math.max(ts.shot.start, info.start), Math.min(ts.shot.end, info.end));
    for (const k of keys) {
      const pk = BI.parseKey(k);
      const isCh = pk.kind === 'channel' && pk.ch === ts.channel;
      const isM = pk.kind === 'master' && !pk.id.startsWith('grade') && !['abMix', 'cdMix', 'busMix'].includes(pk.id);
      if (!isCh && !isM) continue;
      const id = (pk as { id: string }).id;
      if (!PARAM[id]) continue;
      let delta: number | null = null;
      let steady = true;
      for (const t of tt) {
        const a = at(orig, t).v[k], b = at(idx, t).v[k];
        if (!num(a) || !num(b)) { steady = false; break; }
        const d = b - a;
        if (delta === null) delta = d;
        else if (Math.abs(d - delta) > 1e-6) { steady = false; break; }
      }
      if (!steady || delta === null || Math.abs(delta) < 1e-9) continue;
      editShot(shot, isCh ? 'ch' : 'm', id, delta, ts.channel);
      shot.edited = true;
      merged.add(`${k}@${shot.id}`);
      nCtl++;
    }
  }
  // a key is merged when every shot it changed in took it
  const fullyMerged = (k: string) => inside.length > 0 && partial === 0 && inside.every((ts) => {
    const pk = BI.parseKey(k);
    if (pk.kind === 'channel' && pk.ch !== ts.channel) return true;
    if (merged.has(`${k}@${ts.shot.id}`)) return true;
    // unchanged in this shot is fine too
    const tt = times(Math.max(ts.shot.start, info.start), Math.min(ts.shot.end, info.end));
    return !!orig && tt.every((t) => same(at(orig, t).v[k], at(idx, t).v[k]));
  });
  // 2. a steady grade change becomes a colour region over the span
  const gradeKeys = keys.filter((k) => k.startsWith('M:grade') || k === '#pal');
  let gradeMerged = false;
  if (gradeKeys.length && orig) {
    const tt = times(info.start, info.end);
    const steadyIn = (ix: TakeIndex) => tt.every((t) => gradeKeys.every((k) => same(at(ix, t).v[k], at(ix, tt[0]!).v[k])));
    if (steadyIn(idx) && steadyIn(orig)) {
      const toMap = (ix: TakeIndex) => {
        const s = at(ix, tt[0]!);
        const m: ParamMap = {};
        for (const id in BI.GRADE_NEUTRAL) m[id] = num(s.v['M:' + id]) ? (s.v['M:' + id] as number) : BI.GRADE_NEUTRAL[id]!;
        return { m, pal: BI.paletteFrom(s.v['#pal'] ?? '') };
      };
      const before = gradeToTreatment(toMap(orig).m, toMap(orig).pal);
      const after = gradeToTreatment(toMap(idx).m, toMap(idx).pal);
      const region = regionFor(before, after);
      if (region) {
        const c: ProjectControls = structuredClone(controlsOf(p));
        c.colour.regions.push({ id: 'from-bendr-' + Math.random().toString(36).slice(2, 8), start: info.start, end: info.end, treatment: region });
        p.controls = c;
        gradeMerged = true;
        report.push('The grade change is a colour region over the span (COLOUR LAB > REGIONS).');
      }
    }
  }
  // 3. a frame guard that holds still over a whole shot becomes its Frame Control
  let guardMerged = 0;
  const guardKeys = keys.filter((k) => k === '#fg' || k.startsWith('#fg:'));
  if (guardKeys.length) for (const ts of inside) {
    const tt = times(Math.max(ts.shot.start, info.start), Math.min(ts.shot.end, info.end));
    const key = (t: number) => { const s = at(idx, t).v; return String(s['#fg:' + ts.channel] || s['#fg'] || ''); };
    const g0 = key(tt[0]!);
    if (!g0 || !tt.every((t) => key(t) === g0)) continue;
    const g = BI.guardParse(g0);
    if (!g) continue;
    const c: ProjectControls = structuredClone(controlsOf(p));
    c.frameShots[ts.shot.id] = guardToFrame(g);
    p.controls = c;
    guardMerged++;
  }
  if (guardMerged) report.push(`Frame Control set on ${guardMerged} shot${guardMerged === 1 ? '' : 's'} from BENDR's FRAME GUARD.`);
  // 4. a source swapped at a cut becomes that shot's source
  let srcMerged = 0;
  if (info.changed.includes('src') && !conflicts.has('src') && orig) for (const ts of inside) {
    const t = Math.max(ts.onset, info.start) + 1e-3;
    const a = at(orig, t), b = at(idx, t);
    const ia = a.src[ts.channel], ib = b.src[ts.channel];
    if (ib === undefined || ia === ib) continue;
    const spec = BI.sourceNormalize((patch.perfSources as unknown[] | undefined)?.[ib]);
    const src = spec ? specToSource(p, spec) : null;
    if (!src || sourceSig(src) === sourceSig(ts.shot.source)) continue;
    shotsById.get(ts.shot.id)!.source = src;
    srcMerged++;
  }
  if (srcMerged) report.push(`${srcMerged} shot${srcMerged === 1 ? '' : 's'} now use${srcMerged === 1 ? 's' : ''} the source chosen in BENDR.`);
  if (nCtl) report.unshift(`${nCtl} steady control change${nCtl === 1 ? '' : 's'} written into the shots' looks.`);
  // 5. the rest (movement) plays as an overlay of just those controls
  const rest = keys.filter((k) => {
    if (k.startsWith('M:grade') || k === '#pal') return !gradeMerged;
    if (k === '#fg' || k.startsWith('#fg:')) return guardMerged === 0;
    return !fullyMerged(k);
  });
  let ov: PerformanceOverlay | null = null;
  if (rest.length) {
    ov = overlayOf(info, patch, 'overlay', rest);
    ov.name = info.name + ' (MERGE REST)';
    p.performances = [...(p.performances ?? []), ov];
    report.push(`${rest.length} control${rest.length === 1 ? '' : 's'} that move${rest.length === 1 ? 's' : ''} over time play${rest.length === 1 ? 's' : ''} as an overlay (switch it off to compare).`);
  }
  if (conflicts.size) report.push(`Kept CUTR's own edit of ${conflicts.size} control${conflicts.size === 1 ? '' : 's'} changed on both sides.`);
  if (partial) report.push(`${partial} shot${partial === 1 ? '' : 's'} reach${partial === 1 ? 'es' : ''} outside the span, so ${partial === 1 ? 'its' : 'their'} look${partial === 1 ? ' was' : 's were'} not changed (the rest of the project stays as it was).`);
  if (!report.length) report.push('BENDR changed nothing CUTR needs to keep.');
  return { project: p, report, overlay: ov };
}

function editShot(shot: Shot, where: 'ch' | 'm', id: string, delta: number, ch: Channel): void {
  if (where === 'ch') {
    const pc = shot.patch?.chan ? (shot.patch.chan[typeof shot.patch.cutrChannel === 'string' ? shot.patch.cutrChannel : 'A'] ?? null) : null;
    const target = pc ?? shot.look.params;
    target[id] = clampParam(id, (target[id] ?? defaultOf(id)) + delta);
    void ch;
  } else {
    const target = (shot.patch?.master as ParamMap | undefined) ?? shot.look.master;
    target[id] = clampParam(id, (target[id] ?? defaultOf(id)) + delta);
  }
}

/** The colour region that turns grade `a` into grade `b` when stacked on it, or null if none can. */
function regionFor(a: ColourTreatment | null, b: ColourTreatment | null): ColourTreatment | null {
  const A = a ?? { correct: {}, damage: {}, amount: 1 };
  const B = b ?? { correct: {}, damage: {}, amount: 1 };
  const out: ColourTreatment = { correct: {}, damage: {}, amount: 1 };
  const sa = A.amount, sb = B.amount;
  for (const id of Object.keys(CORRECT_BY_ID) as (keyof typeof CORRECT_BY_ID)[]) {
    const d = CORRECT_BY_ID[id];
    const va = d.neutral + ((A.correct[id] ?? d.neutral) - d.neutral) * sa;
    const vb = d.neutral + ((B.correct[id] ?? d.neutral) - d.neutral) * sb;
    if (Math.abs(va - vb) < 1e-9) continue;
    if (d.compose === 'add') out.correct[id] = vb - va;
    else if (Math.abs(va) > 1e-9) out.correct[id] = vb / va;
    else return null;
  }
  for (const k of new Set([...Object.keys(A.damage), ...Object.keys(B.damage)]) as Set<keyof ColourTreatment['damage']>) {
    const va = (A.damage[k] ?? 0) * sa, vb = (B.damage[k] ?? 0) * sb;
    if (Math.abs(va - vb) < 1e-9) continue;
    if (vb < va) return null; // damage stacks by the larger: a region cannot take it away
    out.damage[k] = vb;
  }
  if (JSON.stringify(A.palette ?? null) !== JSON.stringify(B.palette ?? null)) {
    if (!B.palette) return null;
    out.palette = { ...B.palette, strength: B.palette.strength * sb };
  }
  if (B.swap !== A.swap && B.swap !== undefined) out.swap = B.swap;
  if (B.isolate !== A.isolate && B.isolate !== undefined) out.isolate = B.isolate;
  if (B.spot !== A.spot && B.spot !== undefined) out.spot = B.spot;
  return out;
}

/** A returned performance as a Fridge item (a BENDR patch with its take). */
export function fridgeItemFor(project: Project, patch: BendrPatch, info: ReturnInfo): FridgeItem {
  const now = Date.now();
  return {
    id: 'fr-' + Math.random().toString(36).slice(2, 10),
    kind: 'patch',
    name: info.name || 'BENDR performance',
    tags: ['bendr', 'performance'],
    favourite: false,
    created: now,
    modified: now,
    notes: `Returned from BENDR: ${info.frames} keyframes over ${info.seconds.toFixed(2)} s.`,
    origin: { project: project.name, song: project.song?.name, start: info.start, end: info.end },
    duration: info.end - info.start,
    patch: keepPatch(patch),
    media: project.media.filter((m) => ((patch.media as { hash?: string }[] | undefined) ?? []).some((r) => r.hash === m.hash)),
    version: 1,
  };
}

/** Undo-free helpers for the performances panel. */
export function setOverlay(project: Project, id: string, change: Partial<Pick<PerformanceOverlay, 'enabled' | 'amount' | 'name' | 'mode'>>): Project {
  return { ...project, performances: (project.performances ?? []).map((o) => (o.id === id ? { ...o, ...change } : o)) };
}
export function removeOverlay(project: Project, id: string): Project {
  return { ...project, performances: (project.performances ?? []).filter((o) => o.id !== id) };
}

/** The timeline of a project with every performance bypassed (to compare). */
export function withoutPerformances(tl: Timeline): Timeline {
  return buildTimeline(tl.project, tl.analysis, { ...(tl.bypass ?? {}), performances: true });
}

export type { TakeFrame };
