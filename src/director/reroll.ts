/**
 * Independent regeneration: COLOUR, FX, CUT and SOURCE REROLL. Each re-rolls one domain of the
 * selected material and leaves the other three exactly as they were:
 *
 *   COLOUR  hue and saturation of the generated look and source, plus a generated colour
 *           treatment (marked `personality: 'reroll'`; a treatment you made is never replaced)
 *   FX      the look's effect parameters and its automation; colour, source, cuts and
 *           transitions stay
 *   CUT     the edit points of the scene; the shots' looks and sources are dealt out over the
 *           new edit in order, so the material stays and only the rhythm changes
 *   SOURCE  what is on screen (footage, generator, pattern); look, cuts and colour stay
 *
 * Every domain has its own counter in `controls.seeds`, so rerolls are deterministic: the same
 * project and the same number of rerolls give the same result. Locked scenes, locked and
 * hand-edited shots are never touched (held shots are locked for the call by App.command).
 */
import type { SongAnalysis } from '../analysis/model';
import { controlsOf, generationRules } from '../control/defaults';
import { cloneTreatment, randomTreatment } from '../control/colour';
import { familiesOfParam, ruleLook, targetBlocked } from '../control/rules';
import type { ProjectControls } from '../control/types';
import type { Project, Scene, Section, Shot } from '../project/schema';
import { GENERATOR_VERSION } from '../project/schema';
import type { ParamMap } from '../bendr/types';
import { Rng, clamp, lerp } from '../util/rng';
import type { Selection } from './commands';
import { keepLockedShots, makeAutomation, minShotLength, mutateLook, pickSource, placeCuts, sceneSetup, type DirectContext } from './director';
import type { Personality } from './personalities';

export type RerollDomain = 'colour' | 'fx' | 'cut' | 'source';

/** Look parameters that belong to COLOUR (kept by FX REROLL, changed by COLOUR REROLL). */
const HUE_PARAMS = ['monoHue', 'fbHue', 'lumaHue', 'silHue', 'scanHue', 'edgeHue', 'contourHue', 'genHue'];
const SAT_PARAMS = ['saturation', 'genSat'];
export function isColourParam(id: string): boolean {
  return HUE_PARAMS.includes(id) || SAT_PARAMS.includes(id) || id === 'monoCol' || id === 'genSpread' || familiesOfParam(id).includes('colourDamage');
}

const overlaps = (a: { start: number; end: number }, r: { start: number; end: number }) => a.end > r.start && a.start < r.end;

/** The shots a reroll works on: the selection, or everything. Locked and edited shots excluded. */
export function rerollTargets(p: Project, sel: Selection): Set<string> {
  const out = new Set<string>();
  const any = !!(sel.shots?.length || sel.scenes?.length || sel.region);
  for (const sc of p.scenes) {
    if (sc.locked) continue;
    for (const s of sc.shots) {
      if (s.locked || s.edited) continue;
      if (!any || sel.shots?.includes(s.id) || sel.scenes?.includes(sc.id) || (sel.region && overlaps(s, sel.region))) out.add(s.id);
    }
  }
  return out;
}

function sectionOf(p: Project, sc: Scene): Section {
  return p.sections.find((s) => s.id === sc.sectionId) ?? { id: sc.sectionId, start: sc.start, end: sc.end, label: '', kind: 'section', group: 'A', confidence: 0, energy: 0.5 };
}

function bump(p: Project, d: RerollDomain): { next: ProjectControls; n: number } {
  const c = structuredClone(controlsOf(p));
  c.seeds[d] = (c.seeds[d] ?? 0) + 1;
  return { next: c, n: c.seeds[d] };
}

export function reroll(domain: RerollDomain, project: Project, analysis: SongAnalysis | null, sel: Selection, custom: Personality[] = []): Project {
  const targets = rerollTargets(project, sel);
  const { next: controls, n } = bump(project, domain);
  const ctx: DirectContext = { project, analysis, custom };
  const seed = project.director.seed;
  const rules = generationRules(project);
  const rng = (id: string) => Rng.from(seed, GENERATOR_VERSION, 'reroll', domain, id, n);

  if (domain === 'cut') {
    // whole scenes: those holding a target shot
    let prevShot: Shot | null = null;
    const scenes = project.scenes.map((sc, si) => {
      let out = sc;
      if (!sc.locked && sc.shots.some((s) => targets.has(s.id))) {
        const su = sceneSetup(ctx, sectionOf(project, sc), si, sc.take, sc.adjust, sc.look, sc.master);
        const cuts = placeCuts(rng(sc.id).fork('cuts'), su.sctx, su.p, su.tempo, analysis, minShotLength(project));
        const old = sc.shots;
        const fresh: Shot[] = [];
        for (let i = 0; i < cuts.length; i++) {
          const start = cuts[i]!;
          const end = i + 1 < cuts.length ? cuts[i + 1]! : sc.end;
          // deal the old shots' material out over the new edit, in order
          const parent = old[Math.min(old.length - 1, Math.floor((i * old.length) / cuts.length))]!;
          const prev = fresh[i - 1] ?? prevShot;
          const maxDur = prev ? Math.min((prev.end - prev.start) * 0.6, (end - start) * 0.6) : 0;
          const tr = i === 0 ? old[0]!.transition : parent.transition;
          let source = parent.source;
          // the same parent twice in a row: carry on through its footage, not restart it
          if (fresh[i - 1] && fresh[i - 1]!.look === parent.look && source.kind === 'media') source = { ...source, in: Math.round((source.in + (start - fresh[i - 1]!.start) * Math.abs(source.speed || 1)) * 100) / 100 };
          fresh.push({
            ...parent,
            id: `s${Math.round(start * 1000)}`,
            start, end,
            source,
            transition: { ...tr, duration: Math.min(tr.duration, maxDur) },
            locked: false,
            edited: false,
          });
        }
        out = keepLockedShots({ ...sc, shots: fresh }, sc, null);
      }
      prevShot = out.shots.at(-1) ?? prevShot;
      return out;
    });
    return { ...project, scenes, controls };
  }

  const scenes = project.scenes.map((sc, si) => {
    if (!sc.shots.some((s) => targets.has(s.id))) return sc;
    const su = sceneSetup(ctx, sectionOf(project, sc), si, sc.take, sc.adjust, sc.look, sc.master);
    const shots = sc.shots.map((s, i): Shot => {
      if (!targets.has(s.id)) return s;
      const r = rng(s.id);
      if (domain === 'source') {
        const prev = i > 0 ? sc.shots[i - 1]! : (project.scenes[si - 1]?.shots.at(-1) ?? null);
        let src = s.source;
        for (let k = 0; k < 6 && JSON.stringify(src) === JSON.stringify(s.source); k++) src = pickSource(r.fork('src', k), su.p, su.c, su.pools, prev?.source ?? null, (su.sctx.hue + r.next()) % 1, s.end - s.start, !prev);
        return { ...s, source: src };
      }
      if (domain === 'fx') {
        const strength = su.sctx.strength;
        let look = mutateLook(su.look, r.fork('look'), su.p, su.c, su.sctx.heat, strength, su.sctx.hue, 0.5 + su.c.variation * 0.5);
        // colour stays exactly as it was
        const params: ParamMap = {};
        for (const [k, v] of Object.entries(look.params)) if (!isColourParam(k)) params[k] = v;
        for (const [k, v] of Object.entries(s.look.params)) if (isColourParam(k)) params[k] = v;
        look = ruleLook(rules, { ...look, params });
        const automation = makeAutomation(r.fork('auto'), su.p, su.c, look, strength, String(Math.round(s.start * 1000))).filter((l) => !targetBlocked(rules, l.target) && !isColourParam(l.target.replace(/^[A-Z]:/, '')));
        // keep any colour automation the shot had
        const keepAuto = s.automation.filter((l) => isColourParam(l.target.replace(/^[A-Z]:/, '')));
        return { ...s, look, automation: [...automation, ...keepAuto] };
      }
      // colour
      const shift = r.range(0.12, 0.88);
      const sat = Math.round(lerp(0.35, 1.7, r.next()) * 100) / 100;
      const params = { ...s.look.params };
      for (const k of HUE_PARAMS) if (typeof params[k] === 'number') params[k] = Math.round((((params[k] as number) + shift) % 1) * 1000) / 1000;
      if (typeof params.saturation === 'number' || s.source.kind !== 'synth') params.saturation = sat;
      let source = s.source;
      if (source.kind === 'synth' && source.gen) {
        const g = { ...source.gen };
        if (typeof g.genHue === 'number') g.genHue = Math.round((((g.genHue as number) + shift) % 1) * 1000) / 1000;
        if (typeof g.genSpread === 'number') g.genSpread = Math.round(clamp(r.range(0.2, 1.6), 0, 2) * 100) / 100;
        source = { ...source, gen: g };
      }
      return { ...s, look: ruleLook(rules, { ...s.look, params }), source };
    });
    return { ...sc, shots };
  });

  if (domain === 'colour') {
    // a generated treatment on each target shot, unless the shot has one of yours
    for (const id of targets) {
      const mine = controls.colour.shots[id];
      if (mine && mine.personality !== 'reroll') continue;
      const t = randomTreatment(rng(id).fork('treat'), { damage: 0.25 });
      controls.colour.shots[id] = { ...cloneTreatment(t), personality: 'reroll', amount: 0.75 };
    }
  }
  return { ...project, scenes, controls };
}
