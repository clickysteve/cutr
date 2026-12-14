/**
 * DIRECTOR RULES: which families of effect the director may use, and how hard.
 *
 * Each family is mapped to the real things that make it: the director's ingredients, BENDR
 * parameters (channel and master), events, output treatments, source kinds and transitions.
 * Rules act in two places:
 *
 *   FUTURE GENERATION   the director's weights (ingredients, treatments, events, transitions,
 *                       sources) are scaled by the level, OFF removes the candidate, and new
 *                       looks are limited to each family's ceiling. When nothing is left to
 *                       pick, the shot gets a clean look (no ingredients), never a forbidden one.
 *   EXISTING ARRANGEMENT (optional) a reversible evaluation step after automation, events and
 *                       transitions: the family's parameters are scaled to the level and held
 *                       under the ceiling, so automation, audio and transitions cannot bring a
 *                       switched-off family back. Turning it off gives back the arrangement.
 */
import { clampParam, defaultOf, PARAM } from '../bendr/params';
import type { ParamMap } from '../bendr/types';
import type { EventKind, Look, TransitionKind } from '../project/schema';
import type { FamilyId, RuleLevel, RuleSet } from './types';

export interface FamilyDef {
  id: FamilyId;
  label: string;
  tip: string;
  ingredients: string[];
  /** channel parameters that carry the family's intensity (neutral value, default 0) */
  ch: string[];
  m: string[];
  /** neutral values that are not 0 */
  neutral?: Record<string, number>;
  events?: EventKind[];
  treatments?: string[];
  transitions?: TransitionKind[];
  sources?: ('synth' | 'pattern' | 'text' | 'feed')[];
  /** a family that is on or off: LOW and HIGH do not scale it */
  discrete?: boolean;
}

export const FAMILIES: FamilyDef[] = [
  { id: 'feedback', label: 'FEEDBACK', tip: 'Feedback recursion: tunnels and trails (fbAmount, echo).', ingredients: ['tunnel', 'trails'], ch: ['fbAmount', 'echo', 'sharpEcho'], m: [] },
  { id: 'reentry', label: 'RE-ENTRY', tip: 'Keyed and post-colour re-entry into the feedback loop (keyFb, keyFx, fbPost).', ingredients: [], ch: ['keyFb', 'keyFx', 'fbPost'], m: [] },
  { id: 'synthesis', label: 'VIDEO SYNTHESIS', tip: 'Generated synth and pattern sources, FM and field modulation of the picture.', ingredients: [], ch: ['fmAmt', 'fieldMod', 'fmWarp'], m: [], sources: ['synth', 'pattern'] },
  { id: 'colourDamage', label: 'COLOUR DAMAGE', tip: 'Colourising, monochrome, luma-to-hue, colour pass, negative, solarise, contour colour, edge trace, silhouettes.', ingredients: ['wash', 'mono', 'contour', 'edges', 'negative', 'solar', 'silhouette'], ch: ['colorize', 'monoCol', 'lumaHue', 'colorPass', 'solarize', 'negative', 'contour', 'findEdge', 'silhouette', 'bandKey', 'ampAmt', 'flowHue', 'fbHue'], m: [] },
  { id: 'analogue', label: 'ANALOGUE DAMAGE', tip: 'Broadcast and sync trouble: wobble, tearing, rolling, jitter, hum bars, ringing.', ingredients: ['broadcast', 'sync'], ch: ['hWobble', 'tear', 'vRoll', 'jitter', 'humBar', 'ringing', 'dotCrawl', 'rainbow', 'ntscArt', 'ntscFringe'], m: [] },
  { id: 'digital', label: 'DIGITAL GLITCH', tip: 'Bit crushing, block shifting, jitter, interference.', ingredients: ['crush', 'moire'], ch: ['bitCrush', 'sparseJit', 'driftWarp', 'moire', 'blockShift'], m: [] },
  { id: 'vhs', label: 'VHS DAMAGE', tip: 'Worn tape: tracking, dropouts, creases, head clog, wow and flutter, chroma loss.', ingredients: ['vhs'], ch: ['tracking', 'dropout', 'crease', 'headClog', 'azimuth', 'tapeWow', 'flutter', 'tapeStretch', 'chromaLoss', 'printThru', 'headSwitch', 'genLoss', 'trackHunt', 'tapeSpeed', 'hiss'], m: [] },
  { id: 'crt', label: 'CRT SIMULATION', tip: 'The picture tube: scanlines, aperture mask, curvature, phosphor, halation, CRT and monitor treatments.', ingredients: [], ch: [], m: ['scanlines', 'aperture', 'curvature', 'cornerRound', 'phosphor', 'halation', 'hvSag'], treatments: ['crt', 'monitor'] },
  { id: 'geometry', label: 'FRAME GEOMETRY', tip: 'Camera drift, rotation, position, shake and punch-ins of the frame.', ingredients: ['drift'], ch: ['srcRot', 'srcX', 'srcY', 'shake'], m: [], events: ['shake', 'punch'] },
  { id: 'scan', label: 'SCAN PROCESSING', tip: 'The scan processor (Rutt-Etra style raster) and mountain lines.', ingredients: ['scan', 'mline'], ch: ['scanAmt', 'scanCollapse', 'mline'], m: [] },
  { id: 'kaleido', label: 'KALEIDOSCOPE', tip: 'Kaleidoscope segments.', ingredients: ['kaleido'], ch: ['kaleido'], m: [] },
  { id: 'mirror', label: 'MIRRORING', tip: 'Mirror, flip and multi-tile of the source.', ingredients: ['mirror'], ch: ['mirrorMode', 'flipMode', 'multiN'], m: [], neutral: { multiN: 1 }, discrete: true },
  { id: 'sort', label: 'PIXEL SORTING', tip: 'Pixel sorting.', ingredients: ['sort'], ch: ['pixelSort'], m: [] },
  { id: 'datamosh', label: 'DATAMOSHING', tip: 'Motion-vector smearing, melting and swirling, and the codec round trip.', ingredients: ['smear'], ch: ['mosh', 'melt', 'swirl', 'moshBlock'], m: ['moshAmt'] },
  { id: 'compression', label: 'COMPRESSION DAMAGE', tip: 'DCT block decay and PNG filter damage.', ingredients: ['blocks'], ch: ['dctAmt', 'pngAmt'], m: [] },
  { id: 'text', label: 'TEXT', tip: 'Typography over the picture and text sources.', ingredients: [], ch: [], m: [], sources: ['text'], discrete: true },
  { id: 'freeze', label: 'FREEZING AND TIME', tip: 'Freeze frames, time stutter, slit scan and time displacement.', ingredients: ['stutter', 'slitscan', 'timewarp'], ch: ['stutter', 'slitscan', 'tdAmt'], m: [], events: ['still', 'stutter'] },
  { id: 'strobe', label: 'STROBING', tip: 'Strobes, flashes and inverts.', ingredients: [], ch: ['strobe', 'invFlick'], m: [], events: ['strobe', 'flash', 'invert'] },
  { id: 'noise', label: 'NOISE', tip: 'Signal, chroma and feedback noise, snow.', ingredients: [], ch: ['signalNoise', 'chromaNoise', 'snow', 'fbNoise', 'flowNoise'], m: [] },
  { id: 'grain', label: 'GRAIN', tip: 'Film grain, dust and scratches.', ingredients: [], ch: [], m: ['grain', 'dust', 'scratches'] },
  { id: 'blur', label: 'BLUR', tip: 'Glow, feedback blur, luma bleed, defocus and bloom.', ingredients: ['glow'], ch: ['glow', 'fbBlur', 'fbBlur2', 'lumaBleed', 'vBleed'], m: ['defocus', 'bloom'] },
  { id: 'rgbSep', label: 'RGB SEPARATION', tip: 'RGB split, feedback chroma offset, chroma delay, lens fringing.', ingredients: ['rgb'], ch: ['rgbSep', 'fbChromOff', 'chromaDelay'], m: ['lensCA'] },
  { id: 'posterise', label: 'POSTERISATION', tip: 'Posterise, luma steps, dither, halftone dots.', ingredients: ['steps', 'dots'], ch: ['posterize', 'lumaSteps', 'dither', 'dotify'], m: [] },
  { id: 'signalLoss', label: 'SIGNAL LOSS', tip: 'Dropouts, still and shuttle noise.', ingredients: [], ch: ['dropout', 'stillNoise', 'shuttleNz'], m: [] },
  { id: 'mixing', label: 'MIXING', tip: 'Keyed, blended and melting transitions and mixer dirt. Off turns them into plain dissolves.', ingredients: [], ch: [], m: ['mixDirt'], transitions: ['key', 'blend', 'melt'], discrete: true },
  { id: 'transitions', label: 'TRANSITIONS', tip: 'Every transition that is not a cut. Off turns them into cuts.', ingredients: [], ch: [], m: [], transitions: ['mix', 'wipe', 'slide', 'stretch', 'key', 'melt', 'blend'], discrete: true },
];

export const FAMILY_BY_ID: Record<string, FamilyDef> = Object.fromEntries(FAMILIES.map((f) => [f.id, f]));

/** Generation weight multipliers and evaluation intensity scales per level. */
export const LEVEL_WEIGHT: Record<RuleLevel, number> = { off: 0, low: 0.4, normal: 1, high: 2.2 };
export const LEVEL_SCALE: Record<RuleLevel, number> = { off: 0, low: 0.5, normal: 1, high: 1.4 };
export const LEVELS: RuleLevel[] = ['off', 'low', 'normal', 'high'];

export function anythingGoes(): RuleSet {
  return { name: 'ANYTHING GOES', levels: {}, max: {}, ingredientsOff: [] };
}

export const levelOf = (r: RuleSet, f: FamilyId): RuleLevel => r.levels[f] ?? 'normal';
export const maxOf = (r: RuleSet, f: FamilyId): number => r.max[f] ?? 1;

/** True when the rules change nothing. */
export function isNeutral(r: RuleSet): boolean {
  return FAMILIES.every((f) => levelOf(r, f.id) === 'normal' && maxOf(r, f.id) >= 1) && !r.ingredientsOff.length;
}

const only = (name: string, keep: FamilyId[], extra: Partial<Record<FamilyId, RuleLevel>> = {}): RuleSet => ({
  name,
  levels: { ...Object.fromEntries(FAMILIES.map((f) => [f.id, keep.includes(f.id) ? 'normal' : 'off'])), ...extra },
  max: {},
  ingredientsOff: [],
});
const without = (name: string, off: FamilyId[], extra: Partial<Record<FamilyId, RuleLevel>> = {}): RuleSet => ({
  name,
  levels: { ...Object.fromEntries(off.map((f) => [f, 'off'])), ...extra },
  max: {},
  ingredientsOff: [],
});

export const RULE_PRESETS: RuleSet[] = [
  anythingGoes(),
  without('CLEAN FRAME', ['geometry', 'crt', 'scan', 'kaleido', 'mirror']),
  only('ANALOGUE ONLY', ['feedback', 'reentry', 'analogue', 'vhs', 'crt', 'noise', 'grain', 'blur', 'scan', 'signalLoss', 'mixing', 'transitions', 'text', 'colourDamage', 'synthesis']),
  only('DIGITAL ONLY', ['digital', 'sort', 'datamosh', 'compression', 'posterise', 'rgbSep', 'colourDamage', 'freeze', 'mixing', 'transitions', 'text', 'synthesis', 'kaleido', 'mirror']),
  only('COLOUR ONLY', ['colourDamage', 'posterise', 'blur', 'transitions', 'mixing', 'text']),
  only('FEEDBACK ONLY', ['feedback', 'reentry', 'blur', 'transitions', 'mixing', 'text']),
  without('NO CRT', ['crt']),
  without('NO GEOMETRY', ['geometry', 'kaleido', 'mirror', 'scan']),
  without('NO GLITCH', ['digital', 'sort', 'datamosh', 'compression', 'signalLoss', 'vhs', 'analogue']),
  { name: 'MINIMAL', levels: Object.fromEntries(FAMILIES.map((f) => [f.id, ['blur', 'grain', 'transitions', 'text'].includes(f.id) ? 'low' : 'off'])) as RuleSet['levels'], max: {}, ingredientsOff: [] },
  only('SYNTH ONLY', ['synthesis', 'feedback', 'reentry', 'kaleido', 'mirror', 'colourDamage', 'scan', 'transitions', 'mixing', 'blur']),
];

/* ------------------------------------------------------------ generation */

/** Which family an ingredient belongs to (an ingredient sits in exactly one). */
export const INGREDIENT_FAMILY: Record<string, FamilyId> = (() => {
  const o: Record<string, FamilyId> = {};
  for (const f of FAMILIES) for (const i of f.ingredients) o[i] = f.id;
  return o;
})();

/** Multiplier for an ingredient's weight under the rules (0 = never). */
export function ingredientFactor(r: RuleSet, id: string): number {
  if (r.ingredientsOff.includes(id)) return 0;
  const fam = INGREDIENT_FAMILY[id];
  return fam ? LEVEL_WEIGHT[levelOf(r, fam)] : 1;
}

export function eventFactor(r: RuleSet, kind: EventKind): number {
  let w = 1;
  for (const f of FAMILIES) if (f.events?.includes(kind)) w *= LEVEL_WEIGHT[levelOf(r, f.id)];
  return w;
}

export function treatmentFactor(r: RuleSet, id: string): number {
  let w = 1;
  for (const f of FAMILIES) if (f.treatments?.includes(id)) w *= LEVEL_WEIGHT[levelOf(r, f.id)];
  return w;
}

export function transitionFactor(r: RuleSet, kind: TransitionKind): number {
  if (kind === 'cut') return 1;
  let w = 1;
  for (const f of FAMILIES) if (f.transitions?.includes(kind)) w *= LEVEL_WEIGHT[levelOf(r, f.id)];
  return w;
}

export function sourceFactor(r: RuleSet, kind: string): number {
  let w = 1;
  for (const f of FAMILIES) if ((f.sources as string[] | undefined)?.includes(kind)) w *= LEVEL_WEIGHT[levelOf(r, f.id)];
  return w;
}

/** Ingredients still available under the rules. */
export function availableIngredients(r: RuleSet, all: string[]): string[] {
  return all.filter((id) => ingredientFactor(r, id) > 0);
}

/* ------------------------------------------------------------ parameters */

const PARAM_FAMILY: Record<string, FamilyDef[]> = (() => {
  const o: Record<string, FamilyDef[]> = {};
  for (const f of FAMILIES) for (const k of [...f.ch, ...f.m]) (o[k] ??= []).push(f);
  return o;
})();

/** The families a parameter belongs to (empty when no rule acts on it). */
export function familiesOfParam(id: string): FamilyId[] {
  return (PARAM_FAMILY[id] ?? []).map((f) => f.id);
}

function neutralOf(f: FamilyDef, id: string): number {
  return f.neutral?.[id] ?? 0;
}

/** Scale one value by the rules (level, then ceiling). */
function ruleValue(r: RuleSet, id: string, v: number): number {
  const fams = PARAM_FAMILY[id];
  if (!fams) return v;
  const def = PARAM[id];
  for (const f of fams) {
    const lvl = levelOf(r, f.id);
    const n = neutralOf(f, id);
    if (lvl === 'off') return n;
    if (!f.discrete) v = n + (v - n) * LEVEL_SCALE[lvl];
    const mx = maxOf(r, f.id);
    if (mx < 1 && def) {
      const span = Math.max(Math.abs(def.max - n), Math.abs(def.min - n));
      const lim = span * mx;
      v = Math.max(n - lim, Math.min(n + lim, v));
    }
  }
  return def ? clampParam(id, v) : v;
}

/** Apply the rules to a channel or master parameter map (in place). Unset family params are made explicit. */
export function ruleParams(r: RuleSet, p: ParamMap, master: boolean): void {
  for (const f of FAMILIES) {
    const ids = master ? f.m : f.ch;
    for (const id of ids) {
      if (!PARAM[id]) continue;
      const v = p[id] ?? defaultOf(id);
      const nv = ruleValue(r, id, v);
      if (nv !== v || p[id] !== undefined) p[id] = nv;
    }
  }
}

/** A newly generated look limited to the rules (used by the director). */
export function ruleLook(r: RuleSet, look: Look): Look {
  if (isNeutral(r)) return look;
  const params = { ...look.params };
  const master = { ...look.master };
  for (const k of Object.keys(params)) if (PARAM_FAMILY[k]) params[k] = ruleValue(r, k, params[k]!);
  for (const k of Object.keys(master)) if (PARAM_FAMILY[k]) master[k] = ruleValue(r, k, master[k]!);
  return { ...look, ingredients: look.ingredients.filter((i) => ingredientFactor(r, i) > 0), params, master };
}

/** Does a family switched off by the rules own this automation target ('ch.x' / 'M.x')? */
export function targetBlocked(r: RuleSet, target: string): boolean {
  const id = target.replace(/^(ch|M)\./, '');
  return (PARAM_FAMILY[id] ?? []).some((f) => levelOf(r, f.id) === 'off');
}

export function cloneRules(r: RuleSet): RuleSet {
  return { name: r.name, levels: { ...r.levels }, max: { ...r.max }, ingredientsOff: r.ingredientsOff.slice() };
}

export function parseRules(raw: unknown): RuleSet {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<RuleSet>;
  const levels: RuleSet['levels'] = {};
  const max: RuleSet['max'] = {};
  for (const f of FAMILIES) {
    const l = o.levels?.[f.id];
    if (l && LEVELS.includes(l)) levels[f.id] = l;
    const m = o.max?.[f.id];
    if (typeof m === 'number' && Number.isFinite(m)) max[f.id] = Math.max(0, Math.min(1, m));
  }
  return { name: typeof o.name === 'string' ? o.name.slice(0, 40) : 'RULES', levels, max, ingredientsOff: Array.isArray(o.ingredientsOff) ? o.ingredientsOff.filter((x): x is string => typeof x === 'string') : [] };
}

/** Limit a master parameter map (an output treatment) to the rules, returning a copy. */
export function ruleMaster(r: RuleSet, m: ParamMap): ParamMap {
  if (isNeutral(r)) return m;
  const out = { ...m };
  for (const k of Object.keys(out)) if (PARAM_FAMILY[k]) out[k] = ruleValue(r, k, out[k]!);
  return out;
}
