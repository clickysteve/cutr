/**
 * The director: turns a song (analysis, tempo map, sections), a media pool, a personality and
 * the fourteen controls into scenes, shots, transitions, automation, events and titles.
 *
 * It works at three levels:
 *   arrangement  one scene per section; looks recur with the section's repetition group; the
 *                energy arc and RESTRAINT decide where the big looks go
 *   editing      cut placement on the tempo grid (or onsets in free time), shot lengths that
 *                speed up through builds and land on drops, transitions and their lengths
 *   performance  automation lanes that tie BENDR parameters to the music, and events (bends,
 *                stutters, punches, flashes) on the moments that earn them
 *
 * Every random choice comes from an Rng keyed by the project seed, the generator version and
 * the thing being decided (the section's start, the shot's start, its take number), so the
 * same inputs always give the same video and re-rolling one shot changes only that shot.
 */
import type { SongAnalysis } from '../analysis/model';
import { featureMean } from '../analysis/model';
import type { EngineGlobals, ParamMap } from '../bendr/types';
import type {
  AutomationLane, AutomationSource, Controls, EventKind, Look, MediaItem, Project, Scene, Section,
  Shot, ShotEvent, ShotSource, Title, Transition, TransitionKind,
} from '../project/schema';
import { GENERATOR_VERSION } from '../project/schema';
import { Tempo } from '../timing/tempo';
import { Rng, clamp, lerp } from '../util/rng';
import { INGREDIENTS, INGREDIENT_BY_ID, TREATMENTS, TREATMENT_BY_ID, type Ingredient } from './ingredients';
import { generationRules } from '../control/defaults';
import { eventFactor, ingredientFactor, isNeutral, ruleLook, ruleMaster, sourceFactor, targetBlocked, transitionFactor, treatmentFactor, LEVEL_WEIGHT, levelOf } from '../control/rules';
import type { RuleSet } from '../control/types';
import { findPersonality, type Personality, type SourceKind } from './personalities';

export interface DirectContext {
  project: Project;
  analysis: SongAnalysis | null;
  /** user-made personalities (built-ins are always available) */
  custom?: Personality[];
}

export const PATTERNS = ['bars', 'testcard', 'osc', 'grid', 'ramp', 'static', 'hramp', 'vramp', 'radial', 'oscbars', 'plasma', 'lissa', 'checker'];

/** Under reduced flashing: at most this many hard cuts, flashes, strobes or inversions a second. */
export const MAX_FLASHES_PER_SECOND = 3;

const BEAT_LENGTHS = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

export interface SceneCtx {
  section: Section;
  index: number;
  key: string;
  controls: Controls;
  /** 0..1 how much this section deserves: energy, kind, dynamics */
  heat: number;
  strength: number;
  hue: number;
}

const sceneKey = (s: { start: number }) => String(Math.round(s.start * 100));
const shotKey = (s: { start: number }) => String(Math.round(s.start * 1000));

/** Controls with a scene's MORE/LESS bias applied. */
export function adjustedControls(c: Controls, adjust: number): Controls {
  if (!adjust) return c;
  const a = clamp(adjust, -1, 1) * 0.35;
  return {
    ...c,
    intensity: clamp(c.intensity + a),
    cutRate: clamp(c.cutRate + a * 0.8),
    chaos: clamp(c.chaos + a * 0.5),
    surprise: clamp(c.surprise + a * 0.4),
    restraint: clamp(c.restraint - a * 0.6),
    motion: clamp(c.motion + a * 0.4),
  };
}

const KIND_HEAT: Record<string, number> = { intro: 0.25, outro: 0.25, verse: 0.5, chorus: 0.85, drop: 1, build: 0.65, breakdown: 0.3, bridge: 0.5, instrumental: 0.6, section: 0.5 };

function sectionHeat(s: Section, c: Controls): number {
  const kind = s.confidence >= 0.45 ? KIND_HEAT[s.kind] ?? 0.5 : 0.5;
  const raw = 0.55 * s.energy + 0.45 * kind;
  return clamp(lerp(0.55, raw, 0.3 + 0.7 * c.dynamics));
}

/* ------------------------------------------------------------------ looks */

function ingredientWeight(ing: Ingredient, p: Personality, c: Controls, heat: number): number {
  let w = p.ingredients[ing.id] ?? p.otherWeight;
  if (w <= 0) return 0;
  // match tags against the controls
  const digital = c.digital * 2 - 1;
  w *= 1 + 1.2 * digital * ing.digital;
  w *= 1 + 2 * (c.feedback - 0.5) * ing.feedback * 2;
  w *= 1 + 1.5 * (c.motion - 0.5) * ing.motion;
  w *= 1 + 1.5 * (c.colour - 0.5) * ing.colour * 2;
  // restraint keeps heavy ingredients for hot sections
  w *= 1 - c.restraint * ing.weight * (1 - heat) * 0.9;
  return Math.max(0, w);
}

/**
 * The personality as the DIRECTOR RULES allow it: weights scaled by each family's level, and
 * switched-off ingredients, treatments, transitions, events and sources removed.
 */
export function rulePersonality(p: Personality, r: RuleSet): Personality {
  if (isNeutral(r)) return p;
  const ingredients: Record<string, number> = {};
  const banned: string[] = [];
  for (const ing of INGREDIENTS) {
    const f = ingredientFactor(r, ing.id);
    if (f <= 0) banned.push(ing.id);
    ingredients[ing.id] = (p.ingredients[ing.id] ?? p.otherWeight) * f;
  }
  const treatments: Record<string, number> = {};
  for (const t of TREATMENTS) treatments[t.id] = (p.treatments[t.id] ?? 0) * treatmentFactor(r, t.id);
  if (!Object.values(treatments).some((w) => w > 0)) treatments.clean = 1;
  const transitions: Personality['transitions'] = {};
  for (const [k, w] of Object.entries(p.transitions) as [TransitionKind, number][]) transitions[k] = w * transitionFactor(r, k);
  if (!Object.values(transitions).some((w) => (w ?? 0) > 0)) transitions.cut = 1;
  const events: Personality['events'] = {};
  for (const [k, w] of Object.entries(p.events) as [EventKind, number][]) events[k] = w * eventFactor(r, k);
  const sources = { ...p.sources };
  for (const k of Object.keys(sources) as (keyof typeof sources)[]) if (k !== 'media') sources[k] = sources[k] * sourceFactor(r, k);
  if (!Object.values(sources).some((w) => w > 0)) sources.synth = 1;
  return { ...p, ingredients, banned, treatments, transitions, events, sources, textChance: p.textChance * LEVEL_WEIGHT[levelOf(r, 'text')] };
}

export function makeLook(r: Rng, p: Personality, c: Controls, heat: number, strength: number, hue: number, surprise = false): Look {
  const count = clamp(Math.round(lerp(1, p.maxIngredients, clamp(strength * 0.7 + heat * 0.3 + (r.next() - 0.5) * c.chaos))), 1, p.maxIngredients);
  const chosen: Ingredient[] = [];
  const pool = INGREDIENTS.filter((x) => !p.banned?.includes(x.id));
  // DIRECTOR RULES left nothing to pick: a clean look, never a forbidden one
  if (!pool.length) return buildLook([], r, c, strength, hue);
  for (let i = 0; i < count; i++) {
    const wild = surprise && i === 0;
    const pick = r.weighted(pool, (ing) => {
      if (chosen.some((x) => x.id === ing.id || x.clashes?.includes(ing.id) || ing.clashes?.includes(x.id))) return 0;
      return wild ? (p.ingredients[ing.id] ? 0.2 : 1) : ingredientWeight(ing, p, c, heat);
    });
    if (chosen.some((x) => x.id === pick.id)) break;
    chosen.push(pick);
  }
  return buildLook(chosen.map((x) => x.id), r, c, strength, hue);
}

/** Run each ingredient's recipe and merge (later ingredients win on shared parameters). */
export function buildLook(ids: string[], r: Rng, c: Controls, strength: number, hue: number): Look {
  const params: ParamMap = {};
  const master: ParamMap = {};
  const globals: EngineGlobals = {};
  ids.forEach((id, i) => {
    const ing = INGREDIENT_BY_ID[id];
    if (!ing) return;
    const res = ing.make({ strength: clamp(strength * (i === 0 ? 1 : 0.8)), motion: c.motion, colour: c.colour, decay: c.decay, hue }, r.fork('ing', id));
    Object.assign(params, res.params);
    if (res.master) Object.assign(master, res.master);
    if (res.globals) Object.assign(globals, res.globals);
  });
  // colour control on every look: saturation from grey to vivid
  if (params.saturation === undefined) params.saturation = Math.round(lerp(0.25, 1.6, c.colour) * 100) / 100;
  return { ingredients: ids, params, master, globals };
}

/** Change a look a little: swap one ingredient (sometimes) and jitter its numbers. */
export function mutateLook(look: Look, r: Rng, p: Personality, c: Controls, heat: number, strength: number, hue: number, amount: number): Look {
  let ids = look.ingredients.slice();
  if (ids.length && r.chance(amount)) {
    const i = r.int(0, ids.length - 1);
    const pool = INGREDIENTS.filter((x) => !p.banned?.includes(x.id) && !ids.includes(x.id));
    if (pool.length) ids[i] = r.weighted(pool, (ing) => ingredientWeight(ing, p, c, heat)).id;
  }
  if (p.banned?.length) ids = ids.filter((id) => !p.banned!.includes(id));
  ids = ids.filter((id, i) => ids.indexOf(id) === i);
  const fresh = buildLook(ids, r, c, strength, hue);
  // keep the original numbers where the ingredient survived, nudged by `amount`
  const params: ParamMap = { ...fresh.params };
  for (const [k, v] of Object.entries(look.params)) {
    if (params[k] === undefined) continue;
    params[k] = Number.isInteger(v) ? v : Math.round(lerp(v, params[k]!, clamp(amount)) * 1000) / 1000;
  }
  return { ...fresh, params };
}

/* --------------------------------------------------------------- sources */

interface Pools {
  media: MediaItem[];
  texts: string[];
}

function pools(project: Project): Pools {
  const media = project.director.useMedia ? project.media.filter((m) => !m.excluded && !m.missing && (m.kind === 'video' || m.kind === 'image')) : [];
  const texts: string[] = [];
  for (const m of project.media) if (m.kind === 'text' && m.text && !m.excluded) texts.push(...m.text.split(/\n+/).map((l) => l.trim()).filter(Boolean));
  return { media, texts };
}

export function pickSource(r: Rng, p: Personality, c: Controls, pl: Pools, prev: ShotSource | null, hue: number, shotLen: number, first: boolean): ShotSource {
  // continuity: keep the previous source (a new moment in the same footage or generator)
  if (prev && prev.kind !== 'feed' && r.chance(c.continuity * 0.6)) {
    if (prev.kind === 'media') {
      const m = pl.media.find((x) => x.id === prev.mediaId);
      if (m) return mediaSource(r, m, c, shotLen);
    } else if (prev.kind === 'synth') {
      return { ...prev, gen: synthGen(r, c, hue) };
    } else return prev;
  }
  const kinds: SourceKind[] = ['media', 'synth', 'pattern', 'text', 'feed'];
  const kind = r.weighted(kinds, (k) => {
    if (k === 'media' && !pl.media.length) return 0;
    if (k === 'text') return 0; // words go on the title layer, not as whole shots
    if (k === 'feed' && (first || !prev)) return 0;
    let w = p.sources[k] ?? 0;
    if (k === 'media') w *= 1.5;
    return w;
  });
  switch (kind) {
    case 'media': {
      const m = r.weighted(pl.media, (x) => (x.weight ?? 1) * (x.favourite ? 2 : 1) * (prev?.kind === 'media' && prev.mediaId === x.id ? 0.15 : 1));
      return mediaSource(r, m, c, shotLen);
    }
    case 'pattern':
      return { kind: 'pattern', pattern: r.weighted(PATTERNS, (x) => p.patterns[x] ?? 0.05) };
    case 'feed':
      return { kind: 'feed', feed: 'PGM' };
    default: {
      const idx = (w: number[]) => r.weighted(w.map((_, i) => i), (i) => w[i]!);
      return { kind: 'synth', shape: idx(p.shapes), wave: idx(p.waves), col: idx(p.cols), gen: synthGen(r, c, hue) };
    }
  }
}

function synthGen(r: Rng, c: Controls, hue: number): ParamMap {
  const q = (v: number) => Math.round(v * 1000) / 1000;
  return {
    genFreqX: q(r.range(0.05, 0.5)),
    genFreqY: q(r.range(0.05, 0.4)),
    genRate: q((r.chance(0.5) ? 1 : -1) * lerp(0.02, 0.35, c.motion) * r.range(0.5, 1)),
    genFM: q(r.chance(0.4) ? r.range(0, 0.5) * (0.5 + c.chaos) : 0),
    genFold: q(r.chance(0.3) ? r.range(0, 0.6) : 0),
    genWarp: q(r.range(0, 0.4) * c.chaos),
    genHue: q(((hue + r.range(-0.08, 0.08)) % 1 + 1) % 1),
    genSpread: q(lerp(0.2, 1.6, c.colour)),
    genSat: q(lerp(0, 1, Math.min(1, c.colour * 1.4))),
    genZoom: q(r.range(-0.3, 0.3) * c.motion),
    genRot: q(r.range(-0.3, 0.3) * c.motion),
  };
}

function mediaSource(r: Rng, m: MediaItem, c: Controls, shotLen: number): ShotSource {
  const out = m.out ?? m.duration ?? 0;
  const span = Math.max(0, out - m.in - shotLen * Math.abs(m.speed || 1));
  const inPoint = m.kind === 'video' && span > 0 ? Math.round((m.in + r.next() * span) * 100) / 100 : m.in;
  let speed = m.speed || 1;
  if (m.kind === 'video' && r.chance(c.chaos * 0.3)) speed *= r.pick([0.5, 0.75, 1.5, 2]);
  const reverse = m.kind === 'video' && (m.reverse || r.chance(c.chaos * 0.1));
  return { kind: 'media', mediaId: m.id, in: inPoint, speed, reverse, freeze: m.freeze };
}

/* ----------------------------------------------------------- transitions */

const BLENDS = [1, 3, 5, 7, 17, 18, 9];

export function cutTransition(): Transition {
  return { kind: 'cut', duration: 0, mixMode: 0, mixBlend: 0, mixKey: 0, wipeInv: false, meltMode: 0, params: {}, curve: 0 };
}

function pickTransition(r: Rng, p: Personality, c: Controls, period: number, maxDur: number, sectionStart: boolean, isDrop: boolean, frame: number): Transition {
  if (isDrop) return cutTransition();
  const weights = { ...p.transitions } as Record<TransitionKind, number>;
  if (sectionStart) for (const k of Object.keys(weights) as TransitionKind[]) if (k !== 'cut') weights[k] = (weights[k] ?? 0) * 1.6;
  // high cut rates and sync favour hard cuts
  weights.cut = (weights.cut ?? 0) * (0.6 + c.cutRate + c.sync * 0.5);
  const kinds = Object.keys(weights) as TransitionKind[];
  if (!kinds.length) return cutTransition();
  const kind = r.weighted(kinds, (k) => weights[k] ?? 0);
  if (kind === 'cut') return cutTransition();
  const [lo, hi] = p.transitionBeats;
  const beats = lerp(lo, hi, Math.pow(r.next(), 1 + c.cutRate));
  const duration = Math.min(maxDur, beats * period);
  if (duration < frame * 2) return cutTransition();
  const t: Transition = { kind, duration: Math.round(duration * 1000) / 1000, mixMode: 0, mixBlend: 0, mixKey: 0, wipeInv: r.chance(0.5), meltMode: 0, params: {}, curve: Math.round(r.range(-0.6, 0.6) * 100) / 100 };
  const modes = p.wipeModes.length ? p.wipeModes : [1];
  switch (kind) {
    case 'wipe':
      t.mixMode = r.pick(modes.filter((m) => m >= 1 && m <= 12).length ? modes.filter((m) => m >= 1 && m <= 12) : [1, 2]);
      t.params = { wipeSoft: Math.round(lerp(0.01, 0.25, 1 - c.sync) * 100) / 100, wipeBord: r.chance(0.25) ? 0.4 : 0, wipeBordCol: Math.round(r.next() * 100) / 100 };
      break;
    case 'slide':
      t.mixMode = r.int(13, 16);
      break;
    case 'stretch':
      t.mixMode = r.int(17, 20);
      break;
    case 'key':
      t.mixKey = r.pick([1, 2]);
      t.params = { mixKeyThresh: Math.round(r.range(0.3, 0.7) * 100) / 100, mixKeySoft: 0.2 };
      break;
    case 'melt':
      t.meltMode = r.int(0, 5);
      t.params = { edgeAmt: Math.round(lerp(0.6, 1.6, c.intensity) * 100) / 100, edgeHold: 0.7 };
      break;
    case 'blend':
      t.mixBlend = r.pick(BLENDS);
      break;
  }
  return t;
}

/* ------------------------------------------------------------ automation */

/** The parameter each ingredient is "about" (automation targets it first). */
const MAIN_PARAM: Record<string, [string, number]> = {
  tunnel: ['fbZoom', 0.25], trails: ['echo', 0.3], smear: ['melt', 0.35], vhs: ['tracking', 0.4], broadcast: ['snow', 0.4],
  sync: ['tear', 0.4], blocks: ['dctAmt', 0.35], sort: ['pixelSort', 0.35], crush: ['bitCrush', 0.3], kaleido: ['kaleidoRot', 0.3],
  contour: ['contourHue', 0.3], scan: ['scanGain', 0.6], rgb: ['rgbSep', 0.4], wash: ['colorSweep', 0.3], solar: ['solarize', 0.3],
  edges: ['findEdge', 0.3], slitscan: ['slitscan', 0.3], moire: ['moire', 0.3], silhouette: ['silThresh', 0.2], dots: ['dotSize', 0.25],
  drift: ['srcZoom', 0.25], stutter: ['stutter', 0.4], steps: ['stepCount', 3], timewarp: ['tdAmt', 0.3], glow: ['glow', 0.3],
  mline: ['mlineGain', 0.8], mono: ['contrast', 0.3], negative: ['brightness', 0.15], mirror: ['srcZoom', 0.2],
};

const GENERIC_TARGETS: Record<string, [string, number][]> = {
  bass: [['srcZoom', 0.12], ['glow', 0.3], ['fbZoom', 0.15]],
  kick: [['srcZoom', 0.15], ['brightness', 0.12], ['rgbSep', 0.3]],
  hat: [['signalNoise', 0.3], ['jitter', 0.3], ['snow', 0.25]],
  onset: [['rgbSep', 0.35], ['jitter', 0.3], ['blockShift', 0.3]],
  high: [['signalNoise', 0.25], ['ringing', 0.3]],
  mid: [['saturation', 0.4], ['glow', 0.25]],
  beat: [['brightness', 0.1], ['srcZoom', 0.08]],
  bar: [['hue', 0.08], ['srcRot', 0.06]],
  lfo: [['hue', 0.15], ['srcRot', 0.08], ['srcX', 0.1]],
  ramp: [['srcZoom', 0.25], ['srcRot', 0.1]],
  loudness: [['saturation', 0.5], ['contrast', 0.3]],
  centroid: [['hue', 0.2], ['contourHue', 0.3]],
};

export function makeAutomation(r: Rng, p: Personality, c: Controls, look: Look, strength: number, shotIdx: string): AutomationLane[] {
  const lanes: AutomationLane[] = [];
  const reacts = Object.entries(p.react).filter(([, w]) => (w ?? 0) > 0) as [AutomationSource, number][];
  if (!reacts.length) return lanes;
  const n = clamp(Math.round(lerp(1, 3.4, c.intensity * 0.6 + c.sync * 0.4) - c.restraint), 1, 3);
  const used = new Set<string>();
  for (let i = 0; i < n; i++) {
    const [src] = r.weighted(reacts, ([s, w]) => (lanes.some((l) => l.source === s) ? 0.1 : w) * (s === 'beat' || s === 'kick' || s === 'onset' || s === 'hat' ? 0.4 + c.sync : 1));
    // target: the main parameter of one of the look's ingredients, or a generic one
    let target: [string, number] | undefined;
    if (i === 0 && look.ingredients.length && r.chance(0.7)) target = MAIN_PARAM[r.pick(look.ingredients)];
    if (!target || used.has(target[0])) {
      const opts = (GENERIC_TARGETS[src] ?? GENERIC_TARGETS.lfo!).filter(([id]) => !used.has(id) && (id !== 'fbZoom' || (look.params.fbAmount ?? 0) > 0.2));
      if (!opts.length) continue;
      target = r.pick(opts);
    }
    used.add(target[0]);
    const sign = target[0] === 'srcZoom' || target[0] === 'fbZoom' ? (r.chance(0.5) ? 1 : -1) : 1;
    const decay = c.decay;
    lanes.push({
      id: `${shotIdx}.${i}`,
      target: 'ch.' + target[0],
      source: src,
      amount: Math.round(sign * target[1] * lerp(0.4, 1.3, strength) * lerp(0.6, 1.2, c.sync) * 1000) / 1000,
      attack: Math.round(lerp(0.005, 0.08, 1 - c.sync) * 1000) / 1000,
      release: Math.round(lerp(0.06, 0.9, decay) * 1000) / 1000,
      rate: r.pick([1, 2, 4, 8, 16]),
      curve: Math.round(lerp(0.7, 2, r.next()) * 100) / 100,
      enabled: true,
    });
  }
  return lanes;
}

/* ------------------------------------------------------------ cut points */

function nearest<T>(xs: readonly T[], v: number, key: (x: T) => number): T | undefined {
  let best: T | undefined, d = Infinity;
  for (const x of xs) {
    const e = Math.abs(key(x) - v);
    if (e < d) { d = e; best = x; }
  }
  return best;
}

/** Shot boundaries inside [start, end): returns start times (first = start). */
export function placeCuts(r: Rng, ctx: SceneCtx, p: Personality, tempo: Tempo, an: SongAnalysis | null, minShot: number): number[] {
  const { section, controls: c, heat } = ctx;
  const start = section.start, end = section.end;
  const period = tempo.period;
  const cuts = [start];
  // base length in beats from the personality, scaled by CUT RATE and heat
  // the personality lists its favourite lengths first
  const base = r.weighted(p.shotBeats, (b) => 1 / (1 + p.shotBeats.indexOf(b)));
  const rateFactor = Math.pow(2, (0.5 - c.cutRate) * 3.2);
  const heatFactor = lerp(1.25, 0.65, heat * (0.4 + 0.6 * c.dynamics));
  const target = Math.max(0.5, base * rateFactor * heatFactor);
  const builds = (an?.builds ?? []).filter((b) => b.end > start && b.start < end);
  const drops = (an?.drops ?? []).filter((d) => d.time > start + minShot && d.time < end - minShot);
  const onsets = an?.onsets ?? [];
  let t = start;
  for (let guard = 0; guard < 2000; guard++) {
    // shot length in beats, varied by CHAOS and VARIATION
    let beats = target * Math.pow(2, r.normal() * (0.15 + c.chaos * 0.6));
    const build = builds.find((b) => t >= b.start && t < b.end);
    if (build && c.cutRate > 0.15) {
      // accelerate through builds: halve towards the end
      const prog = (t - build.start) / Math.max(1e-6, build.end - build.start);
      beats *= Math.pow(0.5, Math.floor(prog * 3));
    }
    let next: number;
    if (tempo.free) {
      next = t + beats * period;
      // in free time, land on the strongest nearby onset
      const win = onsets.filter((o) => Math.abs(o.time - next) < period * Math.max(0.5, beats * 0.25));
      const best = win.length ? win.reduce((a, b) => (b.strength > a.strength ? b : a)) : null;
      if (best) next = best.time;
    } else {
      // quantise to musical lengths; SYNC prefers powers of two and bar lines
      const allowed = BEAT_LENGTHS.filter((b) => (c.sync > 0.6 ? Number.isInteger(Math.log2(b)) || (b >= 4 && b % 4 === 0) : true) && (c.chaos > 0.5 || b >= 1));
      beats = nearest(allowed, beats, (b) => b) ?? beats;
      const b0 = tempo.beatAt(t);
      let b1 = b0 + beats;
      if (c.sync > 0.3) {
        const grid = beats >= 4 && c.sync > 0.6 ? tempo.beatsPerBar : beats >= 1 ? 1 : 0.5;
        b1 = Math.round(b1 / grid) * grid;
        if (b1 <= b0 + 1e-6) b1 += grid;
      }
      next = tempo.beatTime(b1);
      if (c.sync <= 0.3) {
        // loose sync: drift towards onsets, or nowhere in particular
        const o = nearest(onsets, next, (x) => x.time);
        if (o && Math.abs(o.time - next) < period * 0.5 && r.chance(0.6)) next = o.time;
        else next += r.range(-0.3, 0.3) * period * (0.3 - c.sync) * 3;
      }
    }
    // a drop inside this stretch: cut exactly on it
    const drop = drops.find((d) => d.time > t + minShot * 0.5 && d.time < next);
    if (drop) next = drop.time;
    if (next < t + minShot) next = t + minShot;
    if (next >= end - minShot * 0.75) break;
    cuts.push(next);
    t = next;
  }
  return cuts;
}

/* ---------------------------------------------------------------- events */

function makeEvents(r: Rng, ctx: SceneCtx, p: Personality, tempo: Tempo, an: SongAnalysis | null, reduced: boolean): ShotEvent[] {
  const { section, controls: c, heat } = ctx;
  const events: ShotEvent[] = [];
  const bars = Math.max(1, (section.end - section.start) / (tempo.period * tempo.beatsPerBar));
  const scale = lerp(0.3, 1.6, c.intensity) * lerp(0.4, 1.2, heat) * (1 - c.restraint * (1 - heat) * 0.8) * lerp(0.5, 1.5, c.surprise);
  const onsets = (an?.onsets ?? []).filter((o) => o.time >= section.start && o.time < section.end - 0.1);
  const strong = onsets.filter((o) => o.strength > 0.5);
  const kicks = onsets.filter((o) => o.low > 0.5);
  const kinds = Object.entries(p.events) as [EventKind, number][];
  let n = 0;
  for (const [kind, rate] of kinds) {
    if (reduced && kind === 'strobe') continue;
    const count = Math.round(rate * bars * scale + r.next() - 0.5);
    for (let i = 0; i < count; i++) {
      const pool = kind === 'punch' ? (kicks.length ? kicks : strong) : strong.length ? strong : onsets;
      let time: number;
      if (pool.length) time = r.pick(pool).time;
      else time = tempo.snap(r.range(section.start, section.end - tempo.period), 1);
      if (c.sync > 0.5 && !tempo.free) time = tempo.snap(time, 0.5);
      if (time < section.start || time >= section.end - 0.05) continue;
      const beats = kind === 'bend' ? r.pick([1, 2, 4]) : kind === 'still' ? r.pick([1, 2]) : kind === 'strobe' ? r.pick([1, 2]) : kind === 'punch' ? 0.5 : r.pick([0.25, 0.5, 1]);
      const duration = Math.min(section.end - time, beats * tempo.period);
      events.push({
        id: `${ctx.key}.e${n++}`,
        time: Math.round(time * 1000) / 1000,
        duration: Math.round(duration * 1000) / 1000,
        kind,
        amount: Math.round(lerp(0.4, 1, c.intensity * 0.6 + heat * 0.4) * 100) / 100,
        bend: kind === 'bend' && p.bends.length ? r.pick(p.bends) : undefined,
      });
    }
  }
  // drops get a flash or a punch (when the personality flashes at all)
  for (const d of an?.drops ?? []) {
    if (d.time < section.start - 0.05 || d.time >= section.end) continue;
    if ((p.events.flash ?? 0) > 0 && d.size > 0.08) events.push({ id: `${ctx.key}.d${n++}`, time: d.time, duration: Math.min(0.25, tempo.period / 2), kind: 'flash', amount: clamp(0.5 + d.size), bend: undefined });
    else if ((p.events.punch ?? 0) > 0) events.push({ id: `${ctx.key}.d${n++}`, time: d.time, duration: tempo.period, kind: 'punch', amount: clamp(0.5 + d.size) });
  }
  events.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return reduced ? limitFlashes(events) : events;
}

const FLASHY: EventKind[] = ['flash', 'strobe', 'invert'];

/** Reduced flashing: no more than MAX_FLASHES_PER_SECOND flash-type events in any second. */
export function limitFlashes(events: ShotEvent[]): ShotEvent[] {
  const kept: ShotEvent[] = [];
  const times: number[] = [];
  for (const e of events) {
    if (!FLASHY.includes(e.kind)) { kept.push(e); continue; }
    if (e.kind === 'strobe') continue;
    const recent = times.filter((t) => e.time - t < 1);
    if (recent.length >= MAX_FLASHES_PER_SECOND - 1) continue; // each flash is on and off: count conservatively
    times.push(e.time);
    kept.push(e);
  }
  return kept;
}

/* ---------------------------------------------------------------- titles */

export function makeTitles(project: Project, r: Rng, p: Personality, c: Controls): Title[] {
  const out: Title[] = [];
  const style = (rr: Rng, big: boolean) => ({
    font: rr.pick(['Silkscreen', 'Tiny5', 'monospace', 'serif', 'sans-serif']),
    size: big ? rr.int(90, 160) : rr.int(48, 90),
    track: rr.range(0, 0.2),
    x: 0, y: big ? 0 : rr.pick([-0.55, 0.55, 0]),
    ink: '#ffffff', bg: '#000000',
    outline: rr.chance(0.3) ? 2 : 0,
  });
  const lines = project.lyrics.filter((l) => l.time !== null && l.text.trim());
  if (lines.length) {
    lines.forEach((l, i) => {
      const next = lines[i + 1];
      const start = l.time!;
      const end = Math.min(l.end ?? Infinity, next?.time ?? start + 4, start + 6);
      const rr = r.fork('lyric', i);
      out.push(title(`lyric${i}`, start, Math.max(start + 0.5, end), l.text.trim().toUpperCase(), style(rr, false), rr, c, 'lyric'));
    });
    return out;
  }
  // otherwise: the song name over the first section, words from text items on chosen sections
  const pl = pools(project);
  const words = pl.texts;
  project.sections.forEach((s, i) => {
    const rr = r.fork('title', sceneKey(s));
    if (!rr.chance(p.textChance * lerp(0.6, 1.2, 1 - c.restraint))) return;
    let text: string | null = null;
    if (i === 0 && project.song) text = project.song.name.replace(/\.[a-z0-9]+$/i, '').toUpperCase();
    else if (words.length) text = rr.pick(words).toUpperCase();
    if (!text) return;
    const len = Math.min(s.end - s.start, rr.range(3, 8));
    const at = s.start + rr.range(0, Math.max(0, s.end - s.start - len)) * 0.5;
    out.push(title(`title${i}`, at, at + len, text, style(rr, i === 0), rr, c, i === 0 ? 'title' : 'media'));
  });
  return out;
}

function title(id: string, start: number, end: number, body: string, st: Record<string, unknown>, r: Rng, c: Controls, origin: Title['origin']): Title {
  // a light treatment on the type itself, more likely at higher intensity
  const looks: ParamMap[] = [{ glow: 0.5 }, { rgbSep: 0.35 }, { jitter: 0.4, hWobble: 0.3 }, { echo: 0.5, delayF: 4 }, { chromaBleed: 0.6, rainbow: 0.4 }];
  const params: ParamMap = r.chance(0.3 + c.intensity * 0.5) ? { ...r.pick(looks) } : {};
  return {
    id, start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000,
    text: { body, ...(st as object) },
    params,
    mixModeM: 0, mixBlendM: 0, mixKeyM: 2, level: 1,
    fade: Math.round(r.range(0.05, 0.5) * 100) / 100,
    locked: false, origin,
  };
}

/* ------------------------------------------------------------------ main */

export interface GenerateOptions {
  /** only regenerate scenes/shots overlapping this region (others kept as they are) */
  region?: { start: number; end: number } | null;
  /** fps used for minimum lengths (defaults to the project's output fps) */
  fps?: number;
}

export function minShotLength(project: Project): number {
  const fps = project.output.fps;
  const flashSafe = project.director.reducedFlashing ? 1 / MAX_FLASHES_PER_SECOND + 1e-3 : 0;
  return Math.max(4 / fps, flashSafe, 0.12);
}

export interface SceneSetup {
  ctx: DirectContext;
  p: Personality;
  c: Controls;
  seed: number;
  tempo: Tempo;
  sctx: SceneCtx;
  look: Look;
  master: ParamMap;
  sceneRng: Rng;
  pools: Pools;
  take: number;
  adjust: number;
}

/** Everything a scene's shots share: controls, heat, hue, look family, output treatment. */
export function sceneSetup(ctx: DirectContext, section: Section, index: number, take: number, adjust: number, keepLook?: Look, keepMaster?: ParamMap): SceneSetup {
  const { project } = ctx;
  const rules = generationRules(project);
  const p = rulePersonality(findPersonality(project.director.personality, ctx.custom), rules);
  const seed = project.director.seed;
  const c = adjustedControls(project.director.controls, adjust);
  const key = sceneKey(section);
  const tempo = new Tempo(project.tempo);
  const heat = sectionHeat(section, c);
  const strength = clamp(c.intensity * (1 - c.restraint * (1 - heat) * 0.85) * lerp(0.75, 1.25, heat));
  const groupRng = Rng.from(seed, GENERATOR_VERSION, 'group', section.group);
  const sceneRng = Rng.from(seed, GENERATOR_VERSION, 'scene', key, take);
  const hue = (((p.hue[0] + groupRng.range(-0.5, 0.5) * p.hue[1] * 2 + sceneRng.range(-0.1, 0.1) * c.variation) % 1) + 1) % 1;
  const sctx: SceneCtx = { section, index, key, controls: c, heat, strength, hue };
  // the look family: shared by sections in the same group, varied by VARIATION
  let look: Look;
  if (keepLook) look = keepLook;
  else {
    const surprise = sceneRng.fork('surprise').chance(c.surprise * 0.25);
    look = makeLook(groupRng.fork('look'), p, c, heat, strength, hue, surprise);
    if (index > 0 || take > 0) look = mutateLook(look, sceneRng.fork('vary'), p, c, heat, strength, hue, c.variation * (take > 0 ? 1 : 0.8));
    // looks from the Fridge given to the director as ingredients (copied into the project)
    const extra = project.controls?.ingredients ?? [];
    if (extra.length) {
      const ir = sceneRng.fork('fridge');
      const share = Math.min(0.8, extra.reduce((s2, x) => s2 + x.weight, 0) * 0.3);
      if (ir.chance(share)) look = mutateLook(structuredClone(ir.weighted(extra, (x) => x.weight).look), ir.fork('vary'), p, c, heat, strength, hue, 0.15 + c.variation * 0.35);
    }
  }
  // output treatment: one for the song, sometimes a different one for a scene (SURPRISE)
  let master = keepMaster;
  if (!master) {
    const songRng = Rng.from(seed, GENERATOR_VERSION, 'song');
    let treatment = songRng.weighted(TREATMENTS, (t) => p.treatments[t.id] ?? 0);
    const tr = sceneRng.fork('treatment');
    if (tr.chance(c.surprise * 0.2)) treatment = tr.weighted(TREATMENTS, (t) => (t.id === treatment.id ? 0 : (p.treatments[t.id] ?? 0) + 0.3));
    master = (TREATMENT_BY_ID[treatment.id] ?? TREATMENTS[0]!).make(lerp(0.3, 1, c.intensity), songRng.fork('treat'));
    master = ruleMaster(rules, master);
  }
  if (!keepLook) look = ruleLook(rules, look);
  return { ctx, p, c, seed, tempo, sctx, look, master, sceneRng, pools: pools(project), take, adjust };
}

/** One shot: source, look, transition in, automation. Keyed by its start time and take. */
export function buildShot(su: SceneSetup, start: number, end: number, prev: Shot | null, take: number, firstInScene: boolean): Shot {
  const { ctx, p, c, seed, tempo, sctx } = su;
  const { analysis, project } = ctx;
  const sk = shotKey({ start });
  const r = Rng.from(seed, GENERATOR_VERSION, 'shot', sk, take);
  const len = end - start;
  const isDrop = (analysis?.drops ?? []).some((d) => Math.abs(d.time - start) < 0.08);
  const source = pickSource(r.fork('src'), p, c, su.pools, prev?.source ?? null, sctx.hue, len, !prev);
  const local = analysis ? featureMean(analysis.features, 'loudness', start, end) : sctx.section.energy;
  const shotStrength = clamp(sctx.strength * lerp(1, lerp(0.7, 1.2, local), c.dynamics));
  // CONTINUITY: stay close to the scene look, or move away from it
  let shotLook = r.chance(c.continuity)
    ? mutateLook(su.look, r.fork('look'), p, c, sctx.heat, shotStrength, sctx.hue, c.chaos * 0.4)
    : mutateLook(su.look, r.fork('look'), p, c, sctx.heat, shotStrength, sctx.hue, 0.5 + c.variation * 0.5);
  // SURPRISE: a wildcard shot that ignores the personality's habits
  if (r.chance(c.surprise * 0.12)) shotLook = makeLook(r.fork('wild'), p, c, 1, shotStrength, sctx.hue, true);
  const rules = generationRules(project);
  shotLook = ruleLook(rules, shotLook);
  const prevLen = prev ? prev.end - prev.start : 0;
  const maxDur = Math.min(prevLen * 0.6, len * 0.6);
  const transition = prev ? pickTransition(r.fork('tr'), p, c, tempo.period, maxDur, firstInScene, isDrop, 1 / project.output.fps) : cutTransition();
  return {
    id: `s${sk}`,
    start, end,
    take,
    locked: false,
    source,
    look: shotLook,
    transition,
    automation: makeAutomation(r.fork('auto'), p, c, shotLook, shotStrength, sk).filter((l) => !targetBlocked(rules, l.target)),
    clock: Math.round(r.range(0, 60) * 100) / 100,
  };
}

export interface SceneOptions {
  /** REMIX / EVOLVE: keep (or impose) the scene's look family */
  keepLook?: Look;
  keepMaster?: ParamMap;
  /** salt for the cut placement (REMIX re-cuts without changing the look) */
  cutSalt?: number;
}

/** Build the scene for one section (shots, looks, transitions, automation, events). */
export function directScene(ctx: DirectContext, section: Section, index: number, prevShot: Shot | null, old?: Scene, opts: SceneOptions = {}): Scene {
  const take = old?.take ?? 0;
  const adjust = old?.adjust ?? 0;
  const su = sceneSetup(ctx, section, index, take, adjust, opts.keepLook, opts.keepMaster);
  const minShot = minShotLength(ctx.project);
  const cutRng = opts.cutSalt ? su.sceneRng.fork('cuts', opts.cutSalt) : su.sceneRng.fork('cuts');
  const cuts = placeCuts(cutRng, su.sctx, su.p, su.tempo, ctx.analysis, minShot);
  const shots: Shot[] = [];
  let prev = prevShot;
  for (let i = 0; i < cuts.length; i++) {
    const start = cuts[i]!;
    const end = i + 1 < cuts.length ? cuts[i + 1]! : section.end;
    const oldShot = old?.shots.find((s) => shotKey(s) === shotKey({ start }));
    const shot = buildShot(su, start, end, prev, oldShot?.take ?? 0, i === 0);
    shots.push(shot);
    prev = shot;
  }
  const events = makeEvents(su.sceneRng.fork('events'), su.sctx, su.p, su.tempo, ctx.analysis, ctx.project.director.reducedFlashing);
  return { id: `c${su.sctx.key}`, sectionId: section.id, start: section.start, end: section.end, take, locked: false, adjust, look: su.look, master: su.master, shots, events };
}

/**
 * Generate the whole video (DIRECT). Locked scenes and locked or hand-edited shots are kept.
 * With a region, only scenes overlapping it are rebuilt.
 */
export function direct(ctx: DirectContext, opts: GenerateOptions = {}): Project {
  const { project } = ctx;
  const scenes: Scene[] = [];
  let prevShot: Shot | null = null;
  project.sections.forEach((section, index) => {
    const old = project.scenes.find((s) => s.sectionId === section.id) ?? project.scenes.find((s) => Math.abs(s.start - section.start) < 0.01 && Math.abs(s.end - section.end) < 0.01);
    const inRegion = !opts.region || (section.end > opts.region.start && section.start < opts.region.end);
    let scene: Scene;
    if (old && (old.locked || !inRegion) && Math.abs(old.start - section.start) < 0.01 && Math.abs(old.end - section.end) < 0.01) {
      scene = old;
    } else {
      scene = directScene(ctx, section, index, prevShot, old);
      if (old) scene = keepLockedShots(scene, old, opts.region ?? null);
    }
    scenes.push(scene);
    prevShot = scene.shots[scene.shots.length - 1] ?? prevShot;
  });
  const p = rulePersonality(findPersonality(project.director.personality, ctx.custom), generationRules(project));
  const titleRng = Rng.from(project.director.seed, GENERATOR_VERSION, 'titles');
  const lockedTitles = project.titles.filter((t) => t.locked || t.origin === 'user' || (opts.region && !(t.end > opts.region.start && t.start < opts.region.end)));
  const fresh = makeTitles(project, titleRng, p, project.director.controls).filter((t) => !lockedTitles.some((l) => l.end > t.start && l.start < t.end) && (!opts.region || (t.end > opts.region.start && t.start < opts.region.end)));
  const titles = [...lockedTitles, ...fresh].sort((a, b) => a.start - b.start);
  return { ...project, scenes, titles, generator: GENERATOR_VERSION };
}

/**
 * Put locked and hand-edited shots from the old scene back into a regenerated one, trimming
 * the new shots around them. Shots outside the region are kept too.
 */
export function keepLockedShots(fresh: Scene, old: Scene, region: { start: number; end: number } | null): Scene {
  const keep = old.shots.filter((s) => s.locked || s.edited || (region && !(s.end > region.start && s.start < region.end)));
  if (!keep.length) return fresh;
  let shots: Shot[] = [];
  for (const s of fresh.shots) {
    // cut fresh shots around kept ones
    let pieces: { start: number; end: number }[] = [{ start: s.start, end: s.end }];
    for (const k of keep) {
      pieces = pieces.flatMap((pc) => {
        if (k.end <= pc.start || k.start >= pc.end) return [pc];
        const out: { start: number; end: number }[] = [];
        if (k.start > pc.start) out.push({ start: pc.start, end: k.start });
        if (k.end < pc.end) out.push({ start: k.end, end: pc.end });
        return out;
      });
    }
    for (const pc of pieces) if (pc.end - pc.start > 0.05) shots.push({ ...s, id: `${s.id}_${Math.round(pc.start * 1000)}`, start: pc.start, end: pc.end, transition: pc.start === s.start ? s.transition : cutTransition() });
  }
  shots = [...shots, ...keep].sort((a, b) => a.start - b.start);
  // fill tiny gaps by extending the previous shot
  for (let i = 1; i < shots.length; i++) if (shots[i]!.start > shots[i - 1]!.end && !shots[i - 1]!.locked) shots[i - 1] = { ...shots[i - 1]!, end: shots[i]!.start };
  const events = [...fresh.events.filter((e) => !keep.some((k) => e.time >= k.start && e.time < k.end)), ...old.events.filter((e) => keep.some((k) => e.time >= k.start && e.time < k.end))].sort((a, b) => a.time - b.time);
  return { ...fresh, shots, events };
}

/** Every shot in time order with its scene. */
export function allShots(project: Project): { shot: Shot; scene: Scene; index: number }[] {
  const out: { shot: Shot; scene: Scene; index: number }[] = [];
  for (const scene of project.scenes) for (const shot of scene.shots) out.push({ shot, scene, index: out.length });
  return out;
}
