/**
 * BREED: an offspring from two parent shots (or Fridge items). BALANCE leans towards parent A
 * (0) or B (1); MUTATION adds variation on top; the category boxes choose what is inherited from
 * both parents (unticked categories come from parent A alone).
 *
 *   SOURCE      what is on screen
 *   EFFECTS     the look's effect parameters and ingredients
 *   COLOUR      colour parameters and the parents' colour treatments
 *   MOTION      automation lanes and frame movement (rotation, position, zoom, shake)
 *   TRANSITION  how the shot arrives
 *
 * Deterministic: the same parents, settings and seed give the same child. Parents are copied,
 * never modified. Director Rules apply to the child (ruleLook); Frame Control applies when it
 * plays, like everything else.
 */
import type { ParamMap } from '../bendr/types';
import type { AutomationLane, Look, Shot } from '../project/schema';
import { isColourParam } from '../director/reroll';
import { Rng, clamp, hash32, lerp } from '../util/rng';
import { blendTreatments, cloneTreatment, mutateTreatment, neutralTreatment } from './colour';
import { ruleLook } from './rules';
import type { ColourTreatment, RuleSet } from './types';

export type BreedCategory = 'source' | 'fx' | 'colour' | 'motion' | 'transition';
export const BREED_CATEGORIES: { id: BreedCategory; label: string; tip: string }[] = [
  { id: 'source', label: 'SOURCE', tip: 'What is on screen: footage, generator or pattern.' },
  { id: 'fx', label: 'EFFECTS', tip: 'The look\'s effect parameters and ingredients.' },
  { id: 'colour', label: 'COLOUR', tip: 'Colour parameters and the parents\' colour treatments.' },
  { id: 'motion', label: 'MOTION', tip: 'Automation and frame movement (rotation, position, zoom, shake).' },
  { id: 'transition', label: 'TRANSITION', tip: 'How the shot arrives.' },
];

export interface BreedParent {
  name: string;
  shot: Shot;
  treatment: ColourTreatment | null;
}

export interface BreedSettings {
  balance: number;
  mutation: number;
  categories: Record<BreedCategory, boolean>;
  seed: number;
}

export interface Offspring {
  shot: Shot;
  treatment: ColourTreatment | null;
  /** which parent each category mostly came from (for the window's report) */
  report: Record<BreedCategory, string>;
}

const MOTION = ['srcRot', 'srcX', 'srcY', 'srcZoom', 'shake', 'genRot', 'genZoom', 'genRate'];
const isMotion = (k: string) => MOTION.includes(k);
const catOf = (k: string): BreedCategory => (isColourParam(k) ? 'colour' : isMotion(k) ? 'motion' : 'fx');

export const DEFAULT_BREED: BreedSettings = { balance: 0.5, mutation: 0.15, categories: { source: true, fx: true, colour: true, motion: true, transition: true }, seed: 1 };

function mix(r: Rng, a: number | undefined, b: number | undefined, k: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  // a parameter only one parent has: inherited from that parent with its weight
  if (a === undefined) return r.chance(k) ? b : undefined;
  if (b === undefined) return r.chance(1 - k) ? a : undefined;
  // whole genes most of the time, a blend now and then
  if (r.chance(0.35)) return Math.round(lerp(a, b, clamp(k + r.range(-0.15, 0.15))) * 1000) / 1000;
  return r.chance(k) ? b : a;
}

function mutate(r: Rng, k: string, v: number, amount: number): number {
  if (amount <= 0 || !r.chance(0.25 + amount * 0.5)) return v;
  if (Number.isInteger(v) && Math.abs(v) <= 16 && !/Hue$/.test(k)) return v; // modes and counts stay
  const span = Math.max(0.15, Math.abs(v));
  let out = v + r.range(-1, 1) * span * amount * 0.6;
  if (/Hue$/.test(k)) out = ((out % 1) + 1) % 1;
  else if (v >= 0) out = Math.max(0, out);
  return Math.round(out * 1000) / 1000;
}

function mixParams(r: Rng, a: ParamMap, b: ParamMap, k: number, s: BreedSettings, master: boolean): ParamMap {
  const out: ParamMap = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const cat = master ? 'fx' : catOf(key);
    const av = a[key], bv = b[key];
    let v: number | undefined;
    if (!s.categories[cat]) v = typeof av === 'number' ? av : undefined;
    else v = mix(r, typeof av === 'number' ? av : undefined, typeof bv === 'number' ? bv : undefined, k);
    if (v === undefined) continue;
    out[key] = s.categories[cat] ? mutate(r, key, v, s.mutation) : v;
  }
  return out;
}

function mixLook(r: Rng, a: Look, b: Look, s: BreedSettings): Look {
  const k = s.balance;
  const ingredients = s.categories.fx ? [...new Set([...a.ingredients.filter(() => r.chance(1 - k * 0.7)), ...b.ingredients.filter(() => r.chance(0.3 + k * 0.7))])] : a.ingredients.slice();
  return {
    ingredients: ingredients.length ? ingredients : a.ingredients.slice(),
    params: mixParams(r.fork('ch'), a.params, b.params, k, s, false),
    master: mixParams(r.fork('m'), a.master, b.master, k, s, true),
    globals: s.categories.fx && r.chance(k) ? structuredClone(b.globals) : structuredClone(a.globals),
  };
}

function mixLanes(r: Rng, a: AutomationLane[], b: AutomationLane[], s: BreedSettings): AutomationLane[] {
  if (!s.categories.motion) return structuredClone(a);
  const out: AutomationLane[] = [];
  for (const l of a) if (r.chance(1 - s.balance)) out.push(structuredClone(l));
  for (const l of b) if (r.chance(s.balance) && !out.some((x) => x.target === l.target)) out.push({ ...structuredClone(l), id: l.id + 'b' });
  for (const l of out) if (s.mutation > 0) l.amount = Math.round(l.amount * (1 + r.range(-0.5, 0.5) * s.mutation) * 1000) / 1000;
  return out;
}

export function breed(a: BreedParent, b: BreedParent, s: BreedSettings, rules?: RuleSet | null): Offspring {
  const r = Rng.from('breed', s.seed, hash32(JSON.stringify(a.shot.look)), hash32(JSON.stringify(b.shot.look)), Math.round(s.balance * 1000), Math.round(s.mutation * 1000), Object.values(s.categories).map((x) => (x ? 1 : 0)).join(''));
  const k = clamp(s.balance);
  const fromB = (cat: BreedCategory, rr: Rng) => s.categories[cat] && rr.chance(k);
  const srcB = fromB('source', r.fork('src'));
  const trB = fromB('transition', r.fork('tr'));
  let look = mixLook(r.fork('look'), a.shot.look, b.shot.look, s);
  if (rules) look = ruleLook(rules, look);
  const base = a.shot;
  const shot: Shot = {
    ...structuredClone(base),
    id: 'offspring',
    take: 0,
    locked: false,
    edited: true,
    patch: undefined,
    source: structuredClone(srcB ? b.shot.source : a.shot.source),
    look,
    automation: mixLanes(r.fork('auto'), a.shot.automation, b.shot.automation, s),
    transition: structuredClone(trB ? b.shot.transition : a.shot.transition),
    clock: srcB ? b.shot.clock : a.shot.clock,
  };
  let treatment: ColourTreatment | null = a.treatment ? cloneTreatment(a.treatment) : null;
  if (s.categories.colour && (a.treatment || b.treatment)) {
    treatment = blendTreatments(a.treatment ?? neutralTreatment(), b.treatment ?? neutralTreatment(), k);
    if (s.mutation > 0) treatment = mutateTreatment(treatment, r.fork('treat'), s.mutation * 0.6);
  }
  const side = (on: boolean, b2: boolean) => (!on ? 'A' : b2 ? 'B' : 'A');
  return {
    shot,
    treatment,
    report: {
      source: side(s.categories.source, srcB),
      fx: s.categories.fx ? (k < 0.35 ? 'MOSTLY A' : k > 0.65 ? 'MOSTLY B' : 'BOTH') : 'A',
      colour: s.categories.colour ? (k < 0.35 ? 'MOSTLY A' : k > 0.65 ? 'MOSTLY B' : 'BOTH') : 'A',
      motion: s.categories.motion ? (k < 0.35 ? 'MOSTLY A' : k > 0.65 ? 'MOSTLY B' : 'BOTH') : 'A',
      transition: side(s.categories.transition, trB),
    },
  };
}
