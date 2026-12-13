/**
 * HOLD: carry one shot's visual idea across a span of the song.
 *
 * A hold never edits the arrangement. The timeline builder (buildTimeline) asks applyHolds for
 * the shot list to play: the held shot is extended to the hold's end and the shots it covers
 * are left out of playback, but they stay in the project, so RELEASE gives back exactly what was
 * there. Song duration, locks and every other shot are untouched.
 *
 *   CONTINUE    the shot runs on: its source keeps playing and its automation keeps moving
 *   LOOP        the shot's own length repeats, restarting cleanly each time (a visual loop)
 *   EVOLVE      as CONTINUE, with the look drifting slowly over the hold
 *   FIXED LOOK  the source runs on but the look is frozen (no automation)
 *
 * When footage runs out: LOOP it, PING-PONG it, HOLD THE LAST FRAME, or (when permitted) cut to
 * ANOTHER compatible clip from the media library with the same look.
 */
import type { MediaItem, Project, Scene, Shot } from '../project/schema';
import type { Hold, HoldBehaviour, HoldRunout } from './types';

export interface HeldEntry {
  shot: Shot;
  scene: Scene;
  /** the hold this entry plays for, if any */
  hold?: Hold;
  /** the project shot it came from (virtual segments get their own ids) */
  baseId: string;
}

export const HOLD_BEHAVIOURS: { id: HoldBehaviour; label: string; tip: string }[] = [
  { id: 'continue', label: 'CONTINUE', tip: 'The shot runs on: source and automation keep moving.' },
  { id: 'loop', label: 'LOOP', tip: 'The shot repeats its own length, restarting cleanly each time.' },
  { id: 'evolve', label: 'EVOLVE', tip: 'The shot runs on and its look drifts slowly over the hold.' },
  { id: 'fixed', label: 'FIXED LOOK', tip: 'The source runs on; the look stays exactly as it is (no automation).' },
];

export const HOLD_RUNOUTS: { id: HoldRunout; label: string; tip: string }[] = [
  { id: 'loop', label: 'LOOP', tip: 'Footage that runs out starts again from its in point.' },
  { id: 'pingpong', label: 'PING-PONG', tip: 'Footage that runs out plays backwards, then forwards again.' },
  { id: 'last', label: 'HOLD LAST FRAME', tip: 'Footage that runs out stops on its last frame.' },
  { id: 'other', label: 'ANOTHER CLIP', tip: 'Footage that runs out cuts to another clip from the media library, with the same look.' },
];

function mediaLen(m: MediaItem | undefined): number {
  if (!m || m.kind !== 'video') return Infinity;
  const hi = m.out ?? m.duration ?? Infinity;
  return Math.max(0.1, hi - m.in);
}

/** Holds sorted, trimmed so none overlap (the earlier one wins). */
export function normaliseHolds(holds: Hold[]): Hold[] {
  const out: Hold[] = [];
  for (const h of holds.slice().sort((a, b) => a.start - b.start)) {
    if (h.end - h.start < 0.05) continue;
    const last = out[out.length - 1];
    if (last && h.start < last.end) {
      if (h.end <= last.end) continue;
      out.push({ ...h, start: last.end });
    } else out.push(h);
  }
  return out;
}

/** The playback shot list with holds applied. */
export function applyHolds(project: Project, flat: { shot: Shot; scene: Scene }[], holds: Hold[]): HeldEntry[] {
  if (!holds.length) return flat.map((e) => ({ ...e, baseId: e.shot.id }));
  const hs = normaliseHolds(holds).filter((h) => flat.some((e) => e.shot.id === h.shotId));
  if (!hs.length) return flat.map((e) => ({ ...e, baseId: e.shot.id }));
  const out: HeldEntry[] = [];
  const spans = hs.map((h) => {
    const held = flat.find((f) => f.shot.id === h.shotId)!;
    return { start: Math.min(h.start, held.shot.start), end: h.end };
  });
  for (const e of flat) {
    const h = hs.find((x) => x.shotId === e.shot.id);
    if (h) {
      out.push(...holdEntries(project, e, h));
      continue;
    }
    // what of the shot shows outside every hold
    let pieces = [{ start: e.shot.start, end: e.shot.end }];
    for (const sp of spans) {
      pieces = pieces.flatMap((pc) => {
        if (sp.end <= pc.start || sp.start >= pc.end) return [pc];
        const r: { start: number; end: number }[] = [];
        if (sp.start > pc.start) r.push({ start: pc.start, end: sp.start });
        if (sp.end < pc.end) r.push({ start: sp.end, end: pc.end });
        return r;
      });
    }
    pieces.filter((pc) => pc.end - pc.start > 1e-3).forEach((pc, n) => {
      if (pc.start === e.shot.start && pc.end === e.shot.end) out.push({ ...e, baseId: e.shot.id });
      else {
        const cut = pc.start !== e.shot.start;
        out.push({ ...e, shot: { ...e.shot, id: n ? `${e.shot.id}~p${n}` : e.shot.id, start: pc.start, end: pc.end, transition: cut ? { ...e.shot.transition, duration: 0, kind: 'cut' } : e.shot.transition }, baseId: e.shot.id });
      }
    });
  }
  return out.sort((a, b) => a.shot.start - b.shot.start);
}

function holdEntries(project: Project, e: { shot: Shot; scene: Scene }, h: Hold): HeldEntry[] {
  const base = e.shot;
  const start = Math.min(base.start, h.start);
  const end = Math.max(h.end, start + 0.05);
  const automation = h.behaviour === 'fixed' ? [] : base.automation;
  const src = base.source;
  const media = src.kind === 'media' ? project.media.find((m) => m.id === src.mediaId) : undefined;
  if (h.behaviour === 'loop') {
    const len = Math.max(0.1, base.end - base.start);
    const out: HeldEntry[] = [];
    let t = start, n = 0;
    while (t < end - 1e-3) {
      const seg = Math.min(len, end - t);
      out.push({ shot: { ...base, id: n ? `${base.id}~${n}` : base.id, start: t, end: t + seg, automation, transition: n ? { ...base.transition, kind: 'cut', duration: 0 } : base.transition }, scene: e.scene, hold: h, baseId: base.id });
      t += seg;
      n++;
    }
    return out;
  }
  if (src.kind === 'media' && h.runout === 'other' && media?.kind === 'video') {
    // cut to other compatible clips (same kind, not excluded) when the footage runs out
    const pool = project.media.filter((m) => m.kind === 'video' && !m.excluded && !m.missing);
    const order = [media, ...pool.filter((m) => m.id !== media.id)];
    const out: HeldEntry[] = [];
    let t = start, n = 0;
    while (t < end - 1e-3) {
      const m = order[n % order.length]!;
      const avail = n === 0 ? Math.max(0.1, (mediaLen(m) - (src.in - m.in)) / Math.max(0.0625, Math.abs(src.speed || 1))) : mediaLen(m) / Math.max(0.0625, Math.abs(src.speed || 1));
      const seg = Math.min(avail, end - t);
      out.push({
        shot: { ...base, id: n ? `${base.id}~${n}` : base.id, start: t, end: t + seg, automation, transition: n ? { ...base.transition, kind: 'cut', duration: 0 } : base.transition, source: n ? { ...src, mediaId: m.id, in: m.in } : src },
        scene: e.scene, hold: h, baseId: base.id,
      });
      t += seg;
      n++;
    }
    return out;
  }
  const source = src.kind === 'media' ? { ...src, runout: h.runout === 'other' ? 'loop' as const : h.runout } : src;
  return [{ shot: { ...base, start, end, automation, source }, scene: e.scene, hold: h, baseId: base.id }];
}

/** EVOLVE: a slow, deterministic drift of a look parameter over the hold (0 at its start). */
export function evolveOffset(h: Hold, t: number, param: string, span: number): number {
  const p = Math.max(0, Math.min(1, (t - h.start) / Math.max(0.1, h.end - h.start)));
  let x = 0;
  for (let i = 0; i < param.length; i++) x = (x * 31 + param.charCodeAt(i)) >>> 0;
  const phase = (x % 1000) / 1000;
  return span * 0.15 * Math.sin((p * 1.5 + phase) * Math.PI * 2) * p;
}

/** The hold end for HOLD N BARS from a time (seconds in free time: 2 s a bar). */
export function holdEnd(project: Project, tempoBarAt: (t: number) => number, tempoBarTime: (b: number) => number, free: boolean, from: number, what: number | 'section' | 'song', duration: number): number {
  if (what === 'song') return duration;
  if (what === 'section') {
    const sec = project.sections.find((s) => from >= s.start && from < s.end);
    return sec ? sec.end : duration;
  }
  if (free) return Math.min(duration, from + what * 2);
  const b = Math.round(tempoBarAt(from) * 4) / 4;
  return Math.min(duration, tempoBarTime(b + what));
}
