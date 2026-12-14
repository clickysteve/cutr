/**
 * Putting things in the Fridge (GRAB) and taking them out (APPLY). Thumbnails are frames BENDR
 * renders through the same evaluation path as the preview and the export.
 */
import type { App } from '../app/app';
import { frameFor, shotTreatment } from '../control/apply';
import { cloneTreatment } from '../control/colour';
import type { ColourTreatment } from '../control/types';
import { ASPECTS, outputSize, type MediaItem, type Project, type Shot } from '../project/schema';
import { renderStill } from '../render/exporter';
import { buildTimeline, type Timeline } from '../timeline/evaluate';
import { newId } from '../util/rng';
import type { Fridge, FridgeItem, FridgeKind } from './fridge';

export const THUMB_W = 160;
export const THUMB_H = 90;

/** A frame of a timeline at `t`, rendered by BENDR, as a small JPEG data URL. */
export async function renderThumb(app: App, tl: Timeline, t: number): Promise<string | undefined> {
  const driver = app.driver;
  if (!driver || !tl.shots.length) return undefined;
  await app.claimEngine();
  try {
    const a = ASPECTS[app.project.output.aspect];
    const png = await renderStill(driver, tl, Math.max(0, Math.min(tl.duration - 1e-3, t)), app.project.output.fps, a >= 1 ? Math.round(180 * a) : 180, a >= 1 ? 180 : Math.round(180 / a), 1);
    const bmp = await createImageBitmap(png);
    const c = document.createElement('canvas');
    c.width = THUMB_W;
    c.height = THUMB_H;
    const g = c.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, THUMB_W, THUMB_H);
    const k = Math.min(THUMB_W / bmp.width, THUMB_H / bmp.height);
    g.drawImage(bmp, (THUMB_W - bmp.width * k) / 2, (THUMB_H - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.82);
  } catch {
    return undefined;
  } finally {
    app.releaseEngine();
  }
}

/**
 * The project with `shots` played in place of the shot at `at` (the selected shot, or the one at
 * the playhead): what an offspring or a Fridge item would look like here. Never committed.
 */
export function trialProject(app: App, shots: Shot[], treatment: ColourTreatment | null | undefined, at?: string | null): { project: Project; t: number } | null {
  const id = at ?? [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
  const base = app.project;
  const host = base.scenes.flatMap((s) => s.shots).find((s) => s.id === id);
  const first = shots[0];
  if (!host || !first) return null;
  const project = structuredClone(base);
  for (const sc of project.scenes) {
    sc.shots = sc.shots.map((s) => (s.id === host.id ? { ...s, look: structuredClone(first.look), source: structuredClone(first.source), automation: structuredClone(first.automation), clock: first.clock, patch: first.patch ? structuredClone(first.patch) : undefined } : s));
  }
  if (project.controls) {
    if (treatment) project.controls.colour.shots[host.id] = cloneTreatment(treatment);
    else delete project.controls.colour.shots[host.id];
    project.controls.holds = project.controls.holds.filter((h) => h.shotId !== host.id);
  }
  return { project, t: (host.start + host.end) / 2 };
}

/** A real rendered frame of shots in place of the current shot. */
export async function trialThumb(app: App, shots: Shot[], treatment: ColourTreatment | null | undefined): Promise<string | undefined> {
  const tr = trialProject(app, shots, treatment);
  if (!tr) return undefined;
  return renderThumb(app, buildTimeline(tr.project, app.analysis), tr.t);
}

function mediaOf(p: Project, shots: Shot[]): MediaItem[] {
  const ids = new Set(shots.flatMap((s) => (s.source.kind === 'media' ? [s.source.mediaId] : [])));
  return p.media.filter((m) => ids.has(m.id)).map((m) => structuredClone(m));
}

function origin(app: App, start?: number, end?: number): FridgeItem['origin'] {
  const p = app.project;
  return { project: p.name, song: p.song?.name, start, end, personality: p.director.personality, seed: p.director.seed };
}

/** The shots under [a, b), clipped and moved to start at 0. */
function shotsIn(app: App, a: number, b: number): Shot[] {
  const tl = app.timeline;
  const out: Shot[] = [];
  for (const ts of tl.shots) {
    const s = ts.shot;
    if (s.end <= a || s.start >= b) continue;
    const start = Math.max(a, s.start), end = Math.min(b, s.end);
    let source = s.source;
    // footage clipped at the front: move its in point so the same frames play
    if (source.kind === 'media' && start > s.start) source = { ...source, in: Math.round((source.in + (start - s.start) * Math.abs(source.speed || 1)) * 1000) / 1000 };
    out.push({ ...structuredClone(s), id: newId('s'), source: structuredClone(source), start: start - a, end: end - a, locked: false });
  }
  return out;
}

function baseItem(kind: FridgeKind, name: string): FridgeItem {
  return { id: newId('f'), kind, name, tags: [], favourite: false, created: Date.now(), modified: Date.now(), origin: {}, media: [], version: 1 };
}

export interface GrabResult {
  item: FridgeItem;
  /** media files left as references (too big to copy, or not in the pool) */
  referenced: string[];
}

async function finish(app: App, fridge: Fridge, item: FridgeItem, thumbAt: number | null): Promise<GrabResult> {
  if (thumbAt !== null) item.thumb = await renderThumb(app, app.timeline, thumbAt);
  const referenced = await fridge.keepMedia(item.media, app.library.store);
  const saved = await fridge.put(item);
  return { item: saved, referenced };
}

function seen(app: App, shotId: string, t: number): { treatment: ColourTreatment | null; frame: FridgeItem['frame'] } {
  const ts = app.timeline.shots.find((x) => x.baseId === shotId && t >= x.shot.start && t < x.shot.end) ?? app.timeline.shots.find((x) => x.baseId === shotId) ?? null;
  if (!ts) return { treatment: null, frame: undefined };
  return { treatment: cloneTreatment(shotTreatment(app.timeline, ts, t)), frame: structuredClone(frameFor(app.controls, ts)) };
}

export async function grab(app: App, fridge: Fridge, what: 'shot' | 'region' | 'loop' | 'patch' | 'still' | 'look'): Promise<GrabResult | string> {
  const tl = app.timeline;
  const t = app.preview.time;
  const sid = [...app.selection.shots][0] ?? app.shotAt(t);
  const n = (id: string | null) => (id ? tl.shots.findIndex((s) => s.baseId === id) + 1 : 0);
  switch (what) {
    case 'shot':
    case 'look': {
      if (!sid) return 'Select a shot (or put the playhead on one) to grab it.';
      const sh = app.project.scenes.flatMap((s) => s.shots).find((s) => s.id === sid);
      if (!sh) return 'That shot is gone.';
      const mid = t >= sh.start && t < sh.end ? t : (sh.start + sh.end) / 2;
      const item = baseItem(what, `${what === 'look' ? 'LOOK' : 'SHOT'} ${n(sid)} ${sh.look.ingredients.slice(0, 2).join(' ').toUpperCase()}`.trim());
      item.origin = origin(app, sh.start, sh.end);
      item.duration = sh.end - sh.start;
      item.shots = [{ ...structuredClone(sh), id: newId('s'), start: 0, end: sh.end - sh.start, locked: false }];
      if (sh.patch) item.patch = structuredClone(sh.patch);
      Object.assign(item, seen(app, sid, mid));
      if (what === 'shot') item.media = mediaOf(app.project, item.shots);
      item.tags = [...new Set(sh.look.ingredients)];
      return finish(app, fridge, item, mid);
    }
    case 'region':
    case 'loop': {
      let r = app.selection.region;
      if (what === 'loop' && !r) {
        // one bar from the playhead (two seconds in free time)
        const tp = tl.tempo;
        const a = tp.free ? t : tp.barTime(Math.floor(tp.barAt(t)));
        r = { start: a, end: tp.free ? a + 2 : tp.barTime(Math.floor(tp.barAt(t)) + 1) };
      }
      if (!r) return 'Choose a region first: shift-drag on the timeline ruler.';
      const shots = shotsIn(app, r.start, r.end);
      if (!shots.length) return 'There are no shots in that region yet: press DIRECT first.';
      const item = baseItem(what, `${what === 'loop' ? 'LOOP' : 'REGION'} ${r.start.toFixed(1)}-${r.end.toFixed(1)}S`);
      item.origin = origin(app, r.start, r.end);
      item.duration = r.end - r.start;
      item.shots = shots;
      const mid = (r.start + r.end) / 2;
      const midShot = tl.shots.find((s) => mid >= s.shot.start && mid < s.shot.end);
      if (midShot) Object.assign(item, seen(app, midShot.baseId, mid));
      item.media = mediaOf(app.project, shots);
      item.tags = [...new Set(shots.flatMap((s) => s.look.ingredients))].slice(0, 8);
      return finish(app, fridge, item, mid);
    }
    case 'patch': {
      if (!app.engine) return 'BENDR is not running yet.';
      await app.claimEngine();
      let patch;
      try {
        // the engine state at the playhead, exactly as the preview has it
        patch = app.engine.bridge.capturePatch();
      } finally {
        app.releaseEngine();
      }
      const item = baseItem('patch', `PATCH ${t.toFixed(2)}S`);
      item.origin = origin(app, t, t);
      item.patch = patch;
      if (sid) Object.assign(item, seen(app, sid, t));
      return finish(app, fridge, item, t);
    }
    case 'still': {
      if (!app.driver) return 'BENDR is not running yet.';
      await app.claimEngine();
      let png: Blob;
      const o = app.project.output;
      try {
        const { w, h } = outputSize(o);
        png = await renderStill(app.driver, tl, t, o.fps, w, h);
      } finally {
        app.releaseEngine();
      }
      const item = baseItem('still', `STILL ${t.toFixed(2)}S`);
      item.origin = origin(app, t, t);
      item.still = await fridge.putStill(png, item.name);
      return finish(app, fridge, item, t);
    }
  }
}

/**
 * Apply an item to the project: one undo step. Shots and looks go on the selected shots (or the
 * shot at `at`/the playhead); a region or loop is laid over the shots from that shot on, each
 * taking the material at its place in the item. Applied shots count as hand edits (regeneration
 * keeps them). Missing media is copied back from the Fridge.
 */
export async function applyItem(app: App, fridge: Fridge, item: FridgeItem, at?: string | null): Promise<string> {
  const p = app.project;
  const all = p.scenes.flatMap((s) => s.shots);
  const ids = at ? [at] : app.selection.shots.size ? [...app.selection.shots] : [app.shotAt(app.preview.time)].filter((x): x is string => !!x);
  if (!ids.length) return 'Select the shot to apply it to (or put the playhead on one).';
  const missing = await fridge.restoreMedia(item, app.library.store);
  const media = [...p.media];
  for (const m of item.media) if (!media.some((x) => x.hash === m.hash)) media.push({ ...structuredClone(m), id: newId('m'), missing: missing.includes(m.name) || undefined });
  const mediaId = (old: string) => {
    const src = item.media.find((m) => m.id === old);
    return src ? (media.find((m) => m.hash === src.hash)?.id ?? old) : old;
  };
  const fromItem = (s: Shot): Partial<Shot> => ({
    look: structuredClone(s.look),
    source: s.source.kind === 'media' ? { ...structuredClone(s.source), mediaId: mediaId(s.source.mediaId) } : structuredClone(s.source),
    automation: structuredClone(s.automation),
    clock: s.clock,
    patch: s.patch ? structuredClone(s.patch) : undefined,
    edited: true,
  });
  const changes = new Map<string, Partial<Shot>>();
  if (item.kind === 'patch' && item.patch) {
    for (const id of ids) changes.set(id, { patch: structuredClone(item.patch), edited: true });
  } else if (item.kind === 'still') {
    return 'A still is a picture: use it from the media pool (EXPORT, then import it) or SEND TO BENDR.';
  } else if ((item.kind === 'region' || item.kind === 'loop') && item.shots?.length && item.duration) {
    const host = all.find((s) => s.id === ids[0])!;
    const t0 = host.start;
    for (const s of all) {
      if (s.start < t0 - 1e-6 || s.locked) continue;
      let rel = s.start - t0;
      if (item.kind === 'loop') rel %= item.duration;
      else if (rel >= item.duration) continue;
      const src = item.shots.find((x) => rel >= x.start - 1e-6 && rel < x.end) ?? item.shots.at(-1)!;
      changes.set(s.id, fromItem(src));
    }
  } else if (item.shots?.length) {
    for (const id of ids) {
      const ch = fromItem(item.shots[0]!);
      if (item.kind === 'look') delete ch.source;
      changes.set(id, ch);
    }
  } else return 'This item has nothing to apply.';
  const next: Project = {
    ...p,
    media,
    scenes: p.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((s) => (changes.has(s.id) ? { ...s, ...changes.get(s.id) } : s)) })),
  };
  if (next.controls) {
    const c = structuredClone(next.controls);
    if (item.treatment) for (const id of changes.keys()) c.colour.shots[id] = cloneTreatment(item.treatment);
    if (!c.fridgeRefs.includes(item.id)) c.fridgeRefs = [...c.fridgeRefs, item.id];
    next.controls = c;
  }
  app.commit(next, `apply ${item.name}`);
  return `${item.name} applied to ${changes.size} shot${changes.size === 1 ? '' : 's'}.${missing.length ? ` Missing media (relink in the pool): ${missing.join(', ')}.` : ''}`;
}
