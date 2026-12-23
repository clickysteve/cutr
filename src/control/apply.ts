/**
 * The non-destructive evaluation layer. evaluate() (src/timeline/evaluate.ts) works out what
 * the arrangement does at a time (generated looks, hand edits, holds, sources, patch params,
 * automation, events, transitions); this module then applies, in order:
 *
 *   1. hold EVOLVE drift
 *   2. COLOUR: damage on the shot channels; the grade for the finishing pass (master, scene,
 *      shot, region, COLOUR lane, blended through transitions and across scene boundaries)
 *   3. DIRECTOR RULES on the existing arrangement (when switched on)
 *   4. FRAME CONTROL (last, so nothing after it can bring outer geometry back)
 *
 * It is pure: the same project, analysis and time give the same result, which is what keeps the
 * preview, scrubbing, stills, thumbnails, The Fridge, region and full renders and BENDR exports
 * identical.
 */
import { PARAM } from '../bendr/params';
import type { ParamMap } from '../bendr/types';
import { ASPECTS, type Project } from '../project/schema';
import type { ChannelState, FrameState, Timeline, TimelineShot } from '../timeline/evaluate';
import { evaluateLane, withLane } from './choreo';
import { blendTreatments, compose, damageToChannel, toFinish, type Finish } from './colour';
import { controlsOf } from './defaults';
import { EDGE_MODE, protectChannel, protectMaster, resolveFrame } from './frame';
import { evolveOffset } from './hold';
import { FAMILY_BY_ID, isNeutral, levelOf, ruleParams } from './rules';
import type { ColourTreatment, FrameSettings, ProjectControls } from './types';

/** Transient compare / bypass switches (not saved, not undone). */
export interface ViewBypass {
  frame?: boolean;
  colour?: boolean;
  rules?: boolean;
  /** returned BENDR performances (project format 3) */
  performances?: boolean;
}

export function rulesActive(c: ProjectControls, v: ViewBypass | undefined): boolean {
  return c.rulesExisting && !v?.rules && !isNeutral(c.rules);
}

export function frameFor(c: ProjectControls, ts: TimelineShot | null, v?: ViewBypass): FrameSettings {
  if (c.frameBypass || v?.frame || !ts) return c.frameBypass || v?.frame ? { mode: 'free', allow: {}, edgeFill: 'black' } : c.frame;
  return resolveFrame(c.frame, c.frameScenes[ts.scene.id], c.frameShots[ts.baseId]);
}

/** Source aspect over raster aspect (1 for generated sources). */
function sourceAspect(p: Project, ch: ChannelState): number {
  if (ch.source.kind !== 'media') return 1;
  const src = ch.source;
  const m = p.media.find((x) => x.id === src.mediaId);
  if (!m?.width || !m.height) return 1;
  return m.width / m.height / ASPECTS[p.output.aspect];
}

/** The composed colour treatment of one shot at t (before the lane). */
export function shotTreatment(tl: Timeline, ts: TimelineShot, t: number): ColourTreatment {
  const c = controlsOf(tl.project).colour;
  const region = c.regions.filter((r) => t >= r.start && t < r.end).map((r) => r.treatment);
  let sceneT: ColourTreatment | null = c.scenes[ts.scene.id] ?? null;
  // scene boundaries: blend from the previous scene's treatment over `blend` seconds
  if (c.blend > 0 && t - ts.scene.start < c.blend) {
    const scenes = tl.project.scenes;
    const i = scenes.findIndex((s) => s.id === ts.scene.id);
    const prev = i > 0 ? scenes[i - 1]! : null;
    if (prev && Math.abs(prev.end - ts.scene.start) < 0.05) {
      const a = c.scenes[prev.id] ?? null, b = sceneT;
      if (a || b) {
        const k = Math.max(0, (t - ts.scene.start) / c.blend);
        sceneT = blendTreatments(a ?? { correct: {}, damage: {}, amount: 1 }, b ?? { correct: {}, damage: {}, amount: 1 }, k * k * (3 - 2 * k));
      }
    }
  }
  return compose([c.master, sceneT, c.shots[ts.baseId], ...region]);
}

function hueCycleOffset(tl: Timeline, t: number, amount: number): number {
  if (amount <= 0) return 0;
  const eights = tl.tempo.free ? t / 16 : tl.tempo.barAt(t) / 8;
  return eights * amount;
}

/** Apply every control to an evaluated frame (in place) and return the finishing uniforms. */
export function applyControls(tl: Timeline, f: FrameState, byKey: Map<string, TimelineShot>, abMix: number): Finish | null {
  const p = tl.project;
  const c = controlsOf(p);
  const v = tl.bypass;
  const shotChannels = f.live.filter((l) => !l.key.startsWith('title:'));
  const tsOf = (l: ChannelState) => byKey.get(l.key) ?? null;

  // 1. hold EVOLVE
  for (const l of shotChannels) {
    const ts = tsOf(l);
    if (ts?.hold?.behaviour !== 'evolve') continue;
    for (const k of Object.keys(l.params)) {
      const d = PARAM[k];
      if (!d || d.master || Number.isInteger(d.def) && Number.isInteger(d.min) && d.max - d.min >= 2 && Number.isInteger(l.params[k])) continue;
      if (/^(src|scan|kaleidoN|multiN|stepCount|contourBands|genFoldN|genBands|delayF)/.test(k)) continue;
      l.params[k] = Math.max(d.min, Math.min(d.max, l.params[k]! + evolveOffset(ts.hold, f.time, k, d.max - d.min)));
    }
  }

  // 2. COLOUR
  let finish: Finish | null = null;
  if (!c.colour.bypass && !v?.colour) {
    const per = new Map<string, ColourTreatment>();
    for (const l of shotChannels) {
      const ts = tsOf(l);
      if (!ts) continue;
      const tr = shotTreatment(tl, ts, f.time);
      per.set(l.key, tr);
      damageToChannel(tr, l.params);
    }
    const a = f.live[0] && per.get(f.live[0].key);
    const b = f.live[1] && per.get(f.live[1].key);
    let grade: ColourTreatment | null = a ?? null;
    if (a && b && abMix > 0) grade = blendTreatments(a, b, abMix);
    else if (!a && b) grade = b;
    const lane = c.colour.lane ? evaluateLane(c.colour.lane, f.time, { tempo: tl.tempo, analysis: tl.analysis, sections: p.sections, duration: tl.duration, reducedFlashing: p.director.reducedFlashing }) : null;
    if (lane && grade) grade = withLane(grade, lane);
    else if (lane) grade = withLane({ correct: {}, damage: {}, amount: 1 }, lane);
    if (lane?.treatment) for (const l of shotChannels) damageToChannel(lane.treatment, l.params);
    const hue = grade ? hueCycleOffset(tl, f.time, grade.damage.hueCycle ?? 0) : 0;
    if (grade) finish = toFinish(grade, hue);
    f.grade = { treatment: grade, hue };
  } else f.grade = { treatment: null, hue: 0 };

  // 3. DIRECTOR RULES on the existing arrangement
  if (rulesActive(c, v)) {
    const r = c.rules;
    for (const l of shotChannels) ruleParams(r, l.params, false);
    ruleParams(r, f.master, true);
    if (levelOf(r, 'freeze') === 'off') for (const l of shotChannels) l.still = false;
    if (levelOf(r, 'transitions') === 'off') f.master.abMix = 0;
    if (levelOf(r, 'mixing') === 'off') Object.assign(f.globals, { mixBlend: 0, mixKey: 0, meltMode: 0 });
    if (levelOf(r, 'text') === 'off') f.master.busMix = 0;
    void FAMILY_BY_ID;
  }

  // 4. FRAME CONTROL
  let showing: TimelineShot | null = f.shot;
  const perCh: Partial<Record<ChannelState['ch'], FrameSettings>> = {};
  for (const l of shotChannels) {
    const ts = tsOf(l);
    const fs = frameFor(c, ts, v);
    perCh[l.ch] = fs;
    protectChannel(l.params, fs, sourceAspect(p, l));
  }
  const showingCh = (f.master.abMix ?? 0) > 0.5 && f.live[1] && !f.live[1].key.startsWith('title:') ? f.live[1] : f.live[0];
  if (showingCh) showing = tsOf(showingCh) ?? showing;
  const fm = frameFor(c, showing, v);
  protectMaster(f.master, fm);
  f.globals.edgeMode = fm.mode === 'free' ? 0 : EDGE_MODE[fm.edgeFill];
  f.frame = { master: fm, ch: perCh };
  return finish;
}

/** Parameters a FrameState sends for one channel (for reports and tests). */
export function channelParams(f: FrameState, ch: string): ParamMap | null {
  return f.live.find((l) => l.ch === ch)?.params ?? null;
}
