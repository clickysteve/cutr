/**
 * Regeneration commands. Each takes a project and returns a new one (the caller pushes the
 * old one on the undo stack). Locked scenes, locked shots and hand-edited shots survive all
 * of them except an explicit RETAKE/RESHOOT of that item.
 *
 *   DIRECT      generate from the current settings and seed
 *   REDIRECT    a new seed: a different video with the same settings
 *   MUTATE      same edit, looks nudged (selection or everything)
 *   REMIX       same looks, re-cut and re-sourced
 *   RETAKE      re-roll the selected shots only
 *   RESHOOT     re-roll the selected scenes (cuts, looks, sources)
 *   LOCK        protect the selection from regeneration
 *   MORE / LESS push the selected scenes harder or calmer, then rebuild them
 *   EVOLVE      each scene's look grows out of the previous scene's
 *   SURPRISE ME another personality, seed and control mix
 */
import type { SongAnalysis } from '../analysis/model';
import type { Project, Scene, Shot } from '../project/schema';
import { GENERATOR_VERSION } from '../project/schema';
import { Rng, clamp, hash32 } from '../util/rng';
import { CONTROL_IDS } from './controls';
import { buildShot, direct, directScene, keepLockedShots, mutateLook, sceneSetup, type DirectContext } from './director';
import { BUILT_IN, findPersonality, type Personality } from './personalities';
import { reroll } from './reroll';

export interface Selection {
  shots?: string[];
  scenes?: string[];
  region?: { start: number; end: number } | null;
}

export type CommandId = 'direct' | 'redirect' | 'mutate' | 'remix' | 'retake' | 'reshoot' | 'lock' | 'more' | 'less' | 'evolve' | 'surprise' | 'reroll-colour' | 'reroll-fx' | 'reroll-cut' | 'reroll-source';

export const COMMANDS: { id: CommandId; name: string; key?: string; tip: string }[] = [
  { id: 'direct', name: 'DIRECT', key: 'D', tip: 'Generate the whole video from the song, the media and the director settings.' },
  { id: 'redirect', name: 'REDIRECT', tip: 'Same settings, new seed: a different video.' },
  { id: 'mutate', name: 'MUTATE', key: 'M', tip: 'Keep the edit; nudge the looks of the selection (or everything).' },
  { id: 'remix', name: 'REMIX', tip: 'Keep the looks; re-cut and re-source the selection (or everything).' },
  { id: 'retake', name: 'RETAKE', key: 'R', tip: 'Re-roll the selected shots only. Nothing else changes.' },
  { id: 'reshoot', name: 'RESHOOT', key: 'S', tip: 'Re-roll the selected scenes: new cuts, looks and sources.' },
  { id: 'lock', name: 'LOCK', key: 'K', tip: 'Protect the selection from every regeneration. Press again to unlock.' },
  { id: 'more', name: 'MORE', tip: 'Push the selected scenes harder: more intensity, cuts and events.' },
  { id: 'less', name: 'LESS', tip: 'Calm the selected scenes down.' },
  { id: 'evolve', name: 'EVOLVE', tip: 'Rebuild so each scene grows out of the one before it.' },
  { id: 'surprise', name: 'SURPRISE ME', tip: 'A different personality, seed and control mix. Undo if you hate it.' },
  { id: 'reroll-colour', name: 'COLOUR REROLL', tip: 'New colour for the selection (or everything). Cuts, sources and effects stay exactly as they are.' },
  { id: 'reroll-fx', name: 'FX REROLL', tip: 'New effects for the selection. Colour, sources, cuts and transitions stay.' },
  { id: 'reroll-cut', name: 'CUT REROLL', tip: 'New edit points for the selected scenes. The looks and sources stay, dealt out over the new edit.' },
  { id: 'reroll-source', name: 'SOURCE REROLL', tip: 'New footage, generators or patterns for the selection. Looks, colour and cuts stay.' },
];

function ctxOf(project: Project, analysis: SongAnalysis | null, custom: Personality[]): DirectContext {
  return { project, analysis, custom };
}

const inRegion = (x: { start: number; end: number }, r?: { start: number; end: number } | null) => !r || (x.end > r.start && x.start < r.end);

function selectedScenes(p: Project, sel: Selection): Set<string> {
  const ids = new Set<string>(sel.scenes ?? []);
  if (sel.shots?.length) for (const sc of p.scenes) if (sc.shots.some((s) => sel.shots!.includes(s.id))) ids.add(sc.id);
  if (sel.region) for (const sc of p.scenes) if (inRegion(sc, sel.region)) ids.add(sc.id);
  if (!ids.size && !sel.shots?.length && !sel.region) for (const sc of p.scenes) ids.add(sc.id);
  return ids;
}

function rebuildScenes(project: Project, ids: Set<string>, mk: (sc: Scene, index: number, prevShot: Shot | null) => Scene): Project {
  let prevShot: Shot | null = null;
  const scenes = project.scenes.map((sc, i) => {
    let out = sc;
    if (ids.has(sc.id) && !sc.locked) {
      const fresh = mk(sc, i, prevShot);
      out = keepLockedShots(fresh, sc, null);
    }
    prevShot = out.shots[out.shots.length - 1] ?? prevShot;
    return out;
  });
  return { ...project, scenes };
}

export function runCommand(id: CommandId, project: Project, analysis: SongAnalysis | null, sel: Selection = {}, custom: Personality[] = []): Project {
  const ctx = ctxOf(project, analysis, custom);
  const sectionOf = (sc: Scene) => project.sections.find((s) => s.id === sc.sectionId) ?? { id: sc.sectionId, start: sc.start, end: sc.end, label: '', kind: 'section' as const, group: 'A', confidence: 0, energy: 0.5 };
  const gen = project.director.generation ?? 0;
  switch (id) {
    case 'reroll-colour':
    case 'reroll-fx':
    case 'reroll-cut':
    case 'reroll-source':
      return reroll(id.slice(7) as 'colour', project, analysis, sel, custom);
    case 'direct':
      return direct(ctx, { region: sel.region ?? null });
    case 'redirect': {
      const seed = (hash32(project.director.seed, 'redirect') % 999_999) + 1;
      const p2 = { ...project, director: { ...project.director, seed } };
      // a new seed means new scenes: forget takes and adjustments of unlocked scenes
      p2.scenes = project.scenes.filter((s) => s.locked || s.shots.some((x) => x.locked || x.edited));
      return direct(ctxOf(p2, analysis, custom), { region: sel.region ?? null });
    }
    case 'mutate': {
      const ids = selectedScenes(project, sel);
      const next: Project = { ...project, director: { ...project.director, generation: gen + 1 } };
      const p = findPersonality(project.director.personality, custom);
      const c = project.director.controls;
      next.scenes = project.scenes.map((sc) => {
        if (!ids.has(sc.id) || sc.locked) return sc;
        const shots = sc.shots.map((s) => {
          if (s.locked || s.edited) return s;
          if (sel.shots?.length && !sel.shots.includes(s.id) && !sel.scenes?.includes(sc.id)) return s;
          const r = Rng.from(project.director.seed, GENERATOR_VERSION, 'mutate', s.id, gen);
          const strength = clamp(c.intensity * 0.8 + 0.1);
          const hue = r.next();
          return { ...s, look: mutateLook(s.look, r, p, c, 0.6, strength, (hue + (s.look.params.genHue ?? 0)) % 1, 0.35 + c.variation * 0.3) };
        });
        return { ...sc, shots };
      });
      return next;
    }
    case 'remix': {
      const ids = selectedScenes(project, sel);
      return rebuildScenes(project, ids, (sc, i, prev) =>
        directScene(ctx, sectionOf(sc), i, prev, { ...sc, take: sc.take, shots: [] }, { keepLook: sc.look, keepMaster: sc.master, cutSalt: gen + 1 }),
      );
    }
    case 'retake': {
      const ids = new Set(sel.shots ?? []);
      const scenes = project.scenes.map((sc, si) => {
        if (!sc.shots.some((s) => ids.has(s.id))) return sc;
        const su = sceneSetup(ctx, sectionOf(sc), si, sc.take, sc.adjust, sc.look, sc.master);
        const shots = sc.shots.map((s, i) => {
          if (!ids.has(s.id)) return s;
          const prev = i > 0 ? sc.shots[i - 1]! : (project.scenes[si - 1]?.shots.at(-1) ?? null);
          const fresh = buildShot(su, s.start, s.end, prev, s.take + 1, i === 0);
          return { ...fresh, id: s.id, locked: false };
        });
        return { ...sc, shots };
      });
      return { ...project, scenes };
    }
    case 'reshoot': {
      const ids = selectedScenes(project, sel);
      return rebuildScenes(project, ids, (sc, i, prev) => directScene(ctx, sectionOf(sc), i, prev, { ...sc, take: sc.take + 1, shots: [] }));
    }
    case 'lock': {
      const shotIds = new Set(sel.shots ?? []);
      const sceneIds = new Set(sel.scenes ?? []);
      if (!shotIds.size && !sceneIds.size && sel.region) for (const sc of project.scenes) if (inRegion(sc, sel.region)) sceneIds.add(sc.id);
      // one press toggles: if everything selected is locked, unlock; else lock all
      const items = [...project.scenes.filter((s) => sceneIds.has(s.id)), ...project.scenes.flatMap((s) => s.shots).filter((s) => shotIds.has(s.id))];
      const lock = !items.length || !items.every((x) => x.locked);
      return {
        ...project,
        scenes: project.scenes.map((sc) => ({
          ...sc,
          locked: sceneIds.has(sc.id) ? lock : sc.locked,
          shots: sc.shots.map((s) => (shotIds.has(s.id) ? { ...s, locked: lock } : s)),
        })),
      };
    }
    case 'more':
    case 'less': {
      const ids = selectedScenes(project, sel);
      const d = id === 'more' ? 1 / 3 : -1 / 3;
      return rebuildScenes(project, ids, (sc, i, prev) => {
        const adj = clamp(sc.adjust + d, -1, 1);
        return directScene(ctx, sectionOf(sc), i, prev, { ...sc, adjust: adj, shots: sc.shots });
      });
    }
    case 'evolve': {
      const next: Project = { ...project, director: { ...project.director, generation: gen + 1 } };
      const p = findPersonality(project.director.personality, custom);
      const c = project.director.controls;
      let prevLook = project.scenes[0]?.look;
      let prevShot: Shot | null = null;
      next.scenes = project.scenes.map((sc, i) => {
        let out = sc;
        if (!sc.locked) {
          const r = Rng.from(project.director.seed, GENERATOR_VERSION, 'evolve', sc.id, gen);
          const look = i === 0 || !prevLook ? sc.look : mutateLook(prevLook, r, p, c, sc.shots.length ? 0.6 : 0.5, clamp(c.intensity), r.next(), 0.3 + c.variation * 0.4);
          out = keepLockedShots(directScene(ctxOf(next, analysis, custom), sectionOf(sc), i, prevShot, { ...sc, shots: [] }, { keepLook: look, keepMaster: sc.master }), sc, null);
        }
        prevLook = out.look;
        prevShot = out.shots.at(-1) ?? prevShot;
        return out;
      });
      return next;
    }
    case 'surprise': {
      const r = Rng.from(project.director.seed, 'surprise', gen);
      const others = [...BUILT_IN, ...custom].filter((p) => p.id !== project.director.personality);
      const p = r.pick(others);
      const controls = { ...p.controls };
      for (const k of CONTROL_IDS) controls[k] = clamp(controls[k] + r.range(-0.2, 0.2));
      const seed = r.int(1, 999_999);
      const p2: Project = { ...project, director: { ...project.director, personality: p.id, controls, seed, generation: gen + 1 } };
      p2.scenes = project.scenes.filter((s) => s.locked || s.shots.some((x) => x.locked || x.edited));
      return direct(ctxOf(p2, analysis, custom));
    }
  }
}
