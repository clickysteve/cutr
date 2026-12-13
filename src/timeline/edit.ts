/**
 * Hand edits on the timeline. Each returns a new project; edited shots are marked so that
 * regeneration keeps them (like a lock, but without blocking RETAKE on them).
 */
import type { Project, Scene, Shot, ShotSource, Transition } from '../project/schema';
import { cutTransition } from '../director/director';

const MIN = 0.05;

function mapShots(p: Project, fn: (shots: Shot[], scene: Scene) => Shot[]): Project {
  return { ...p, scenes: p.scenes.map((sc) => ({ ...sc, shots: fn(sc.shots, sc) })) };
}

function sceneOfShot(p: Project, id: string): Scene | undefined {
  return p.scenes.find((sc) => sc.shots.some((s) => s.id === id));
}

/** Split a shot in two at t (both halves keep the source; the second continues its clock). */
export function splitShot(p: Project, id: string, t: number): Project {
  return mapShots(p, (shots) =>
    shots.flatMap((s) => {
      if (s.id !== id || s.locked || t <= s.start + MIN || t >= s.end - MIN) return [s];
      const a: Shot = { ...s, end: t, edited: true };
      const b: Shot = { ...s, id: `${s.id}b${Math.round(t * 1000)}`, start: t, clock: s.clock + (t - s.start), transition: cutTransition(), edited: true };
      if (b.source.kind === 'media') b.source = { ...b.source, in: b.source.in + (t - s.start) * (b.source.speed || 1) };
      return [a, b];
    }),
  );
}

/**
 * Move the cut at the start of shot `id` to time t (resizes it and the shot before it, which
 * may be in the previous scene only if t stays inside this scene).
 */
export function moveCut(p: Project, id: string, t: number): Project {
  const sc = sceneOfShot(p, id);
  if (!sc) return p;
  const i = sc.shots.findIndex((s) => s.id === id);
  if (i <= 0) return p; // scene boundaries move with sections, not here
  const prev = sc.shots[i - 1]!, cur = sc.shots[i]!;
  if (prev.locked || cur.locked) return p;
  const tt = Math.min(cur.end - MIN, Math.max(prev.start + MIN, t));
  const maxTr = Math.min(tt - prev.start, cur.end - tt) * 0.9;
  return mapShots(p, (shots) =>
    shots.map((s) => {
      if (s.id === prev.id) return { ...s, end: tt, edited: true };
      if (s.id === cur.id) return { ...s, start: tt, edited: true, transition: { ...s.transition, duration: Math.min(s.transition.duration, maxTr) } };
      return s;
    }),
  );
}

/** Delete a shot: the previous shot (or the next, for the first) takes its time. */
export function deleteShot(p: Project, id: string): Project {
  const sc = sceneOfShot(p, id);
  if (!sc || sc.shots.length < 2) return p;
  const i = sc.shots.findIndex((s) => s.id === id);
  const s = sc.shots[i]!;
  if (s.locked) return p;
  const shots = sc.shots.slice();
  if (i > 0) shots[i - 1] = { ...shots[i - 1]!, end: s.end, edited: true };
  else shots[1] = { ...shots[1]!, start: s.start, transition: s.transition, edited: true };
  shots.splice(i, 1);
  return { ...p, scenes: p.scenes.map((x) => (x.id === sc.id ? { ...x, shots } : x)) };
}

/** Duplicate a shot over the one after it (the copy replaces the next shot's content). */
export function duplicateShot(p: Project, id: string): Project {
  const sc = sceneOfShot(p, id);
  if (!sc) return p;
  const i = sc.shots.findIndex((s) => s.id === id);
  const next = sc.shots[i + 1];
  if (!next || next.locked) return p;
  const src = sc.shots[i]!;
  const copy: Shot = { ...structuredClone(src), id: next.id, start: next.start, end: next.end, transition: next.transition, locked: false, edited: true, clock: src.clock + (src.end - src.start) };
  return mapShots(p, (shots) => shots.map((s) => (s.id === next.id ? copy : s)));
}

export function replaceSource(p: Project, id: string, source: ShotSource): Project {
  return mapShots(p, (shots) => shots.map((s) => (s.id === id ? { ...s, source, edited: true } : s)));
}

export function setTransition(p: Project, id: string, tr: Transition): Project {
  return mapShots(p, (shots) => {
    const i = shots.findIndex((s) => s.id === id);
    if (i < 0) return shots;
    const prevLen = i > 0 ? shots[i - 1]!.end - shots[i - 1]!.start : 0;
    const max = Math.min(prevLen || 1e9, shots[i]!.end - shots[i]!.start) * 0.9;
    return shots.map((s) => (s.id === id ? { ...s, transition: { ...tr, duration: Math.min(tr.duration, max) }, edited: true } : s));
  });
}

export function updateShot(p: Project, id: string, patch: Partial<Shot>): Project {
  return mapShots(p, (shots) => shots.map((s) => (s.id === id ? { ...s, ...patch, edited: true } : s)));
}

export function findShot(p: Project, id: string): { shot: Shot; scene: Scene } | null {
  for (const scene of p.scenes) for (const shot of scene.shots) if (shot.id === id) return { shot, scene };
  return null;
}

/** Sections edits: move the boundary between section i and i+1. Scenes are rebuilt later. */
export function moveSectionBoundary(p: Project, index: number, t: number): Project {
  const a = p.sections[index], b = p.sections[index + 1];
  if (!a || !b) return p;
  const tt = Math.min(b.end - 0.5, Math.max(a.start + 0.5, t));
  const sections = p.sections.map((s, i) => (i === index ? { ...s, end: tt } : i === index + 1 ? { ...s, start: tt } : s));
  return { ...p, sections, scenes: p.scenes.filter((sc) => sc.sectionId !== a.id && sc.sectionId !== b.id) };
}

export function splitSection(p: Project, t: number): Project {
  const i = p.sections.findIndex((s) => t > s.start + 0.5 && t < s.end - 0.5);
  if (i < 0) return p;
  const s = p.sections[i]!;
  const a = { ...s, end: t };
  const b = { ...s, id: `${s.id}_${Math.round(t * 100)}`, start: t };
  const sections = [...p.sections.slice(0, i), a, b, ...p.sections.slice(i + 1)];
  return { ...p, sections, scenes: p.scenes.filter((sc) => sc.sectionId !== s.id) };
}

export function mergeSectionWithNext(p: Project, index: number): Project {
  const a = p.sections[index], b = p.sections[index + 1];
  if (!a || !b) return p;
  const sections = [...p.sections.slice(0, index), { ...a, end: b.end }, ...p.sections.slice(index + 2)];
  return { ...p, sections, scenes: p.scenes.filter((sc) => sc.sectionId !== a.id && sc.sectionId !== b.id) };
}
