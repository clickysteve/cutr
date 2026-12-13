/**
 * COLOUR LAB: colour treatments, colour personalities, and how they reach the picture.
 *
 * A treatment has two halves:
 *   CORRECTION   exposure, levels, gains, contrast, gamma, saturation (0 = monochrome, up to
 *                2.5), hue, warmth, tint, vibrance. Applied by CUTR's finishing pass, a GPU
 *                shader stage after BENDR's mixer and display (bridge.js), so one grade lands on
 *                the whole picture, the same through every transition.
 *   DAMAGE       colour damage. Where BENDR has the effect it is BENDR's own (colourise, luma to
 *                hue, RGB split, chroma bleed, row smear, bit crush, posterise, solarise,
 *                negative, contour, feedback hue) on the channels of the shots; the rest
 *                (channel swap and isolation, false colour, threshold, palette restriction,
 *                ordered dithering, gradient mapping, hue cycling) are in the finishing pass.
 *
 * Treatments stack from the outside in: MASTER, then SCENE, then SHOT, then REGION, then the
 * COLOUR lane. Each is first scaled toward neutral by its AMOUNT, then composed (gains and
 * saturation multiply, offsets add, damage takes the larger). Neutral values change nothing.
 */
import { clampParam, defaultOf } from '../bendr/params';
import type { ParamMap } from '../bendr/types';
import { clamp, lerp, Rng } from '../util/rng';
import { blendPalettes, hexToRgb, rgbToHex, oklabToRgb } from './palette';
import type { ColourTreatment, CorrectId, DamageId, DitherKind, PaletteApply, PaletteMethod } from './types';

export interface CorrectDef { id: CorrectId; label: string; min: number; max: number; neutral: number; tip: string; compose: 'mul' | 'add' }
export interface DamageDef { id: DamageId; label: string; group: string; tip: string; bendr?: string }

export const CORRECTIONS: CorrectDef[] = [
  { id: 'saturation', label: 'SATURATION', min: 0, max: 2.5, neutral: 1, compose: 'mul', tip: 'Colourfulness. 0 is monochrome, 1 unchanged, 2.5 far beyond.' },
  { id: 'hue', label: 'HUE ROTATE', min: -0.5, max: 0.5, neutral: 0, compose: 'add', tip: 'Turns every hue round the colour wheel (in turns: 0.5 is the opposite colour).' },
  { id: 'contrast', label: 'CONTRAST', min: 0, max: 3, neutral: 1, compose: 'mul', tip: 'Spread of tones round mid grey.' },
  { id: 'brightness', label: 'BRIGHTNESS', min: -1, max: 1, neutral: 0, compose: 'add', tip: 'Lifts or lowers every tone by the same amount.' },
  { id: 'gamma', label: 'GAMMA', min: 0.2, max: 4, neutral: 1, compose: 'mul', tip: 'Mid tones: above 1 opens the shadows, below 1 sinks them.' },
  { id: 'exposure', label: 'EXPOSURE', min: -4, max: 4, neutral: 0, compose: 'add', tip: 'Light in stops: +1 doubles it.' },
  { id: 'black', label: 'BLACK LEVEL', min: -0.5, max: 0.5, neutral: 0, compose: 'add', tip: 'Where black sits: up crushes the shadows, down lifts them to grey.' },
  { id: 'white', label: 'WHITE LEVEL', min: 0.25, max: 2, neutral: 1, compose: 'mul', tip: 'Where white sits: lower blows the highlights out sooner.' },
  { id: 'rGain', label: 'RED GAIN', min: 0, max: 3, neutral: 1, compose: 'mul', tip: 'Red channel gain.' },
  { id: 'gGain', label: 'GREEN GAIN', min: 0, max: 3, neutral: 1, compose: 'mul', tip: 'Green channel gain.' },
  { id: 'bGain', label: 'BLUE GAIN', min: 0, max: 3, neutral: 1, compose: 'mul', tip: 'Blue channel gain.' },
  { id: 'warmth', label: 'WARMTH', min: -1, max: 1, neutral: 0, compose: 'add', tip: 'Towards orange (plus) or blue (minus).' },
  { id: 'tint', label: 'TINT', min: -1, max: 1, neutral: 0, compose: 'add', tip: 'Towards magenta (plus) or green (minus).' },
  { id: 'vibrance', label: 'VIBRANCE', min: -1, max: 2, neutral: 0, compose: 'add', tip: 'Saturation that favours the dull colours and spares skin and the already vivid.' },
];
export const CORRECT_BY_ID = Object.fromEntries(CORRECTIONS.map((c) => [c.id, c])) as Record<CorrectId, CorrectDef>;

export const DAMAGES: DamageDef[] = [
  { id: 'rainbow', label: 'RAINBOW MAP', group: 'MAPPING', bendr: 'colorize', tip: 'BENDR colouriser: luminance mapped through a rainbow.' },
  { id: 'lumaHue', label: 'LUMA TO HUE', group: 'MAPPING', bendr: 'lumaHue', tip: 'BENDR enhancer: brightness drives hue.' },
  { id: 'falseColour', label: 'FALSE COLOUR', group: 'MAPPING', tip: 'Thermal-camera style heat ramp from luminance.' },
  { id: 'gradientMap', label: 'GRADIENT MAP', group: 'MAPPING', tip: 'Luminance mapped onto the palette (or a duotone from the spot colour).' },
  { id: 'contourColour', label: 'CONTOUR COLOUR', group: 'MAPPING', bendr: 'contour', tip: 'BENDR contour map: tone bands drawn as coloured lines.' },
  { id: 'rgbSplit', label: 'RGB SEPARATION', group: 'SIGNAL', bendr: 'rgbSep', tip: 'BENDR RGB split.' },
  { id: 'chromaBleed', label: 'CHROMA BLEED', group: 'SIGNAL', bendr: 'chromaBleed', tip: 'BENDR chroma bleed: colour smeared sideways off its edges.' },
  { id: 'smear', label: 'SMEARING', group: 'SIGNAL', bendr: 'rowSmear', tip: 'BENDR row smear.' },
  { id: 'colourFeedback', label: 'COLOUR FEEDBACK', group: 'SIGNAL', bendr: 'fbHue', tip: 'Hue turning inside the feedback loop (adds a little feedback so there is something to turn).' },
  { id: 'quantise', label: 'QUANTISATION', group: 'TONE', bendr: 'bitCrush', tip: 'BENDR bit crush.' },
  { id: 'posterise', label: 'POSTERISE', group: 'TONE', bendr: 'posterize', tip: 'BENDR posterise.' },
  { id: 'solarise', label: 'SOLARISE', group: 'TONE', bendr: 'solarize', tip: 'BENDR solarise.' },
  { id: 'negative', label: 'NEGATIVE', group: 'TONE', bendr: 'negative', tip: 'BENDR negative.' },
  { id: 'threshold', label: 'THRESHOLD', group: 'TONE', tip: 'Hard black and spot colour.' },
  { id: 'channelSwap', label: 'CHANNEL SWAP', group: 'CHANNELS', tip: 'Red, green and blue trade places (choose the order).' },
  { id: 'channelIsolate', label: 'CHANNEL ISOLATION', group: 'CHANNELS', tip: 'Keep one channel only.' },
  { id: 'hueCycle', label: 'HUE CYCLING', group: 'CHANNELS', tip: 'Hue turning slowly with the music (turns per 8 bars, or per 16 seconds in free time).' },
  { id: 'paletteRestrict', label: 'PALETTE RESTRICTION', group: 'PALETTE', tip: 'Every pixel snapped to the nearest palette colour (an 8-colour computer palette when there is none).' },
  { id: 'dither', label: 'DITHERING', group: 'PALETTE', tip: 'Ordered dithering between palette colours or tone levels.' },
];
export const DAMAGE_BY_ID = Object.fromEntries(DAMAGES.map((d) => [d.id, d])) as Record<DamageId, DamageDef>;

export const SWAPS = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
export const ISOLATES = ['RED', 'GREEN', 'BLUE'];
/** A fallback palette for restriction when a treatment has none. */
export const DEFAULT_RESTRICT = ['#000000', '#ffffff', '#ff0055', '#00e0ff', '#ffe600', '#2b00ff', '#00c853', '#ff7a00'];

export function neutralTreatment(): ColourTreatment {
  return { correct: {}, damage: {}, amount: 1, palette: null };
}

export function cloneTreatment(t: ColourTreatment): ColourTreatment {
  return { ...t, correct: { ...t.correct }, damage: { ...t.damage }, palette: t.palette ? { ...t.palette, colours: t.palette.colours.slice() } : null };
}

export const corr = (t: ColourTreatment | null | undefined, id: CorrectId): number => t?.correct[id] ?? CORRECT_BY_ID[id].neutral;
export const dmg = (t: ColourTreatment | null | undefined, id: DamageId): number => t?.damage[id] ?? 0;

export function isNeutralTreatment(t: ColourTreatment | null | undefined): boolean {
  if (!t || t.amount <= 0) return true;
  for (const c of CORRECTIONS) if (Math.abs(corr(t, c.id) - c.neutral) > 1e-6) return false;
  for (const d of DAMAGES) if (dmg(t, d.id) > 1e-6) return false;
  return !(t.palette && t.palette.strength > 0 && t.palette.colours.length);
}

/** A treatment scaled toward neutral by its amount (the result has amount 1). */
export function scaled(t: ColourTreatment): ColourTreatment {
  const a = clamp(t.amount);
  const out: ColourTreatment = { correct: {}, damage: {}, amount: 1, swap: t.swap, isolate: t.isolate, spot: t.spot, personality: t.personality, palette: t.palette ? { ...t.palette, strength: t.palette.strength * a } : null };
  for (const c of CORRECTIONS) {
    const v = corr(t, c.id);
    if (v !== c.neutral) out.correct[c.id] = c.neutral + (v - c.neutral) * a;
  }
  for (const d of DAMAGES) {
    const v = dmg(t, d.id);
    if (v > 0) out.damage[d.id] = v * a;
  }
  return out;
}

/** Stack treatments outside-in (later ones are more specific). */
export function compose(list: (ColourTreatment | null | undefined)[]): ColourTreatment {
  const out = neutralTreatment();
  for (const raw of list) {
    if (!raw || raw.amount <= 0) continue;
    const t = scaled(raw);
    for (const c of CORRECTIONS) {
      const v = t.correct[c.id];
      if (v === undefined) continue;
      const cur = corr(out, c.id);
      out.correct[c.id] = c.compose === 'mul' ? cur * v : cur + v;
    }
    for (const d of DAMAGES) {
      const v = t.damage[d.id];
      if (v !== undefined) out.damage[d.id] = Math.max(dmg(out, d.id), v);
    }
    if (t.swap !== undefined) out.swap = t.swap;
    if (t.isolate !== undefined) out.isolate = t.isolate;
    if (t.spot !== undefined) out.spot = t.spot;
    if (t.palette && t.palette.colours.length && t.palette.strength > 0) out.palette = t.palette;
    if (t.personality) out.personality = t.personality;
  }
  for (const c of CORRECTIONS) {
    const v = out.correct[c.id];
    if (v !== undefined) out.correct[c.id] = Math.max(c.min, Math.min(c.max, v));
  }
  return out;
}

/**
 * Blend two treatments (k = 0 is a, 1 is b): numbers interpolate, hue the short way round,
 * palettes in OKLab; a palette method that changes fades out and the new one fades in.
 */
export function blendTreatments(a: ColourTreatment, b: ColourTreatment, k: number): ColourTreatment {
  k = clamp(k);
  if (k <= 0) return scaled(a);
  if (k >= 1) return scaled(b);
  const A = scaled(a), B = scaled(b);
  const out = neutralTreatment();
  for (const c of CORRECTIONS) {
    let va = corr(A, c.id), vb = corr(B, c.id);
    if (c.id === 'hue') {
      let d = vb - va;
      d -= Math.round(d);
      vb = va + d;
    }
    const v = va + (vb - va) * k;
    if (Math.abs(v - c.neutral) > 1e-9) out.correct[c.id] = v;
  }
  for (const d of DAMAGES) {
    const v = dmg(A, d.id) + (dmg(B, d.id) - dmg(A, d.id)) * k;
    if (v > 1e-9) out.damage[d.id] = v;
  }
  // discrete choices switch half way, their amounts are already blending
  out.swap = k < 0.5 ? A.swap : B.swap;
  out.isolate = k < 0.5 ? A.isolate : B.isolate;
  const sa = A.spot ?? 0, sb = B.spot ?? 0;
  let ds = sb - sa;
  ds -= Math.round(ds);
  out.spot = (((sa + ds * k) % 1) + 1) % 1;
  const pa = A.palette && A.palette.colours.length ? A.palette : null;
  const pb = B.palette && B.palette.colours.length ? B.palette : null;
  if (pa && pb && pa.method === pb.method) {
    out.palette = { ...pb, colours: blendPalettes(pa.colours, pb.colours, k), strength: lerp(pa.strength, pb.strength, k), smooth: lerp(pa.smooth, pb.smooth, k) };
  } else if (pa && (!pb || k < 0.5)) {
    out.palette = { ...pa, strength: pa.strength * (pb ? 1 - 2 * k : 1 - k) };
  } else if (pb) {
    out.palette = { ...pb, strength: pb.strength * (pa ? 2 * k - 1 : k) };
  }
  return out;
}

/* ------------------------------------------------------------- personalities */

export interface ColourPersonality {
  id: string;
  name: string;
  blurb: string;
  treatment: ColourTreatment;
  builtIn?: boolean;
}

const T = (correct: ColourTreatment['correct'], damage: ColourTreatment['damage'] = {}, extra: Partial<ColourTreatment> = {}): ColourTreatment => ({ correct, damage, amount: 1, palette: null, ...extra });
const pal = (colours: string[], method: PaletteMethod, strength: number, dither: DitherKind = 'bayer4', smooth = 1): PaletteApply => ({ colours, method, strength, dither, smooth });

export const COLOUR_PERSONALITIES: ColourPersonality[] = [
  { id: 'acid-bath', name: 'ACID BATH', blurb: 'Saturation past the stops, hues spun, the rainbow mapper eating the midtones.', treatment: T({ saturation: 2.3, contrast: 1.25, vibrance: 0.8, hue: 0.12 }, { rainbow: 0.45, lumaHue: 0.25, hueCycle: 0.35 }) },
  { id: 'photocopier', name: 'PHOTOCOPIER', blurb: 'Black toner on grey paper: no colour, hard contrast, a dither in the greys.', treatment: T({ saturation: 0, contrast: 2.1, black: 0.12, white: 0.85, gamma: 0.9 }, { dither: 0.55, threshold: 0.25 }) },
  { id: 'dead-vhs', name: 'DEAD VHS', blurb: 'Washed chroma that bleeds to the right, lifted blacks, a tired magenta tint.', treatment: T({ saturation: 0.55, black: -0.08, white: 0.92, tint: 0.18, warmth: 0.12, contrast: 0.85 }, { chromaBleed: 0.8, smear: 0.35, rgbSplit: 0.15 }) },
  { id: 'infrared', name: 'INFRARED', blurb: 'Aerochrome: red and green swapped, foliage turning pink, skies deep.', treatment: T({ saturation: 1.35, contrast: 1.15, rGain: 1.15 }, { channelSwap: 1 }, { swap: 2 }) },
  { id: 'technicolor', name: 'TECHNICOLOR', blurb: 'Three-strip richness: deep saturated primaries, warm skin, dense blacks.', treatment: T({ saturation: 1.6, contrast: 1.3, warmth: 0.18, gamma: 0.9, vibrance: 0.35, black: 0.03 }) },
  { id: 'cheap-film', name: 'CHEAP FILM', blurb: 'Drugstore print: green shadows, warm highlights, milky blacks.', treatment: T({ saturation: 0.85, black: -0.07, tint: -0.14, warmth: 0.2, contrast: 0.9, gGain: 1.05 }) },
  { id: 'negative', name: 'NEGATIVE', blurb: 'An inverted picture with its colour turned back the right way round.', treatment: T({ saturation: 1.2, contrast: 1.1 }, { negative: 1 }) },
  { id: 'phosphor', name: 'PHOSPHOR', blurb: 'P1 green monitor: everything in one phosphor colour.', treatment: T({ saturation: 1, contrast: 1.4 }, { gradientMap: 1 }, { palette: pal(['#001200', '#0a5a14', '#36ff6a', '#d8ffd8'], 'map', 1) }) },
  { id: 'ultraviolet', name: 'ULTRAVIOLET', blurb: 'Blacklight: violets and hot magentas, whites glowing blue.', treatment: T({ saturation: 1.7, bGain: 1.35, rGain: 1.1, gGain: 0.55, contrast: 1.25, hue: -0.05 }, { lumaHue: 0.15 }) },
  { id: 'bubblegum', name: 'BUBBLEGUM', blurb: 'Pastel pinks and minty blues, lifted and soft.', treatment: T({ saturation: 0.9, black: -0.15, contrast: 0.8, exposure: 0.25 }, {}, { palette: pal(['#ff8fc8', '#ffd1e8', '#9be8ff', '#c9b6ff', '#fff4fb'], 'guide', 0.65) }) },
  { id: 'toxic', name: 'TOXIC', blurb: 'Radioactive green and sick yellow over black.', treatment: T({ saturation: 1.8, contrast: 1.5, gGain: 1.3, bGain: 0.6, black: 0.05 }, { posterise: 0.25 }, { palette: pal(['#050a00', '#2bff00', '#d4ff00', '#003b12'], 'guide', 0.55) }) },
  { id: '8-bit', name: '8 BIT', blurb: 'An 8-colour computer palette with ordered dithering.', treatment: T({ contrast: 1.15 }, { paletteRestrict: 1, dither: 0.6 }, { palette: pal(['#000000', '#ffffff', '#ff3355', '#33ddff', '#ffee33', '#3322cc', '#22cc55', '#ff8822'], 'dither', 1, 'bayer4') }) },
  { id: 'xerox-punk', name: 'XEROX PUNK', blurb: 'Photocopied black and one spot colour (choose it).', treatment: T({ saturation: 0, contrast: 2.4 }, { threshold: 1 }, { spot: 0.96 }) },
  { id: 'petrol', name: 'PETROL', blurb: 'Oil on water: teal and copper, iridescent turning.', treatment: T({ saturation: 1.3, contrast: 1.2, warmth: -0.1 }, { hueCycle: 0.2, lumaHue: 0.1 }, { palette: pal(['#03141a', '#0f5c63', '#2fb8a6', '#c46a2b', '#f0c58a'], 'map', 0.6) }) },
  { id: 'brutalist', name: 'BRUTALIST', blurb: 'Concrete: cold grey, crushed, nearly no colour at all.', treatment: T({ saturation: 0.12, contrast: 1.55, warmth: -0.15, black: 0.06, gamma: 0.85 }, { posterise: 0.15 }) },
];
export const COLOUR_PERSONALITY_BY_ID: Record<string, ColourPersonality> = Object.fromEntries(COLOUR_PERSONALITIES.map((p) => [p.id, p]));

/** Utility looks for templates (not listed as personalities). */
export const UTILITY_LOOKS: Record<string, ColourTreatment> = {
  neutral: neutralTreatment(),
  muted: T({ saturation: 0.45, contrast: 0.95 }),
  vivid: T({ saturation: 1.7, vibrance: 0.4, contrast: 1.1 }),
  mono: T({ saturation: 0, contrast: 1.1 }),
  desat: T({ saturation: 0.2 }),
};

export function personalityTreatment(id: string, custom: ColourPersonality[] = []): ColourTreatment | null {
  const p = custom.find((x) => x.id === id) ?? COLOUR_PERSONALITY_BY_ID[id];
  if (p) return { ...cloneTreatment(p.treatment), personality: p.id };
  const u = UTILITY_LOOKS[id];
  return u ? cloneTreatment(u) : null;
}

/* ------------------------------------------------------------ randomise / mutate */

/** A new random treatment (COLOUR REROLL, RANDOMISE). */
export function randomTreatment(r: Rng, opts: { palette?: string[] | null; damage?: number } = {}): ColourTreatment {
  if (r.chance(0.45)) {
    const base = personalityTreatment(r.pick(COLOUR_PERSONALITIES).id)!;
    return mutateTreatment(base, r, 0.3, opts.palette);
  }
  const t = neutralTreatment();
  t.correct.saturation = Math.round(r.range(0.1, 2.1) * 100) / 100;
  t.correct.hue = Math.round(r.range(-0.5, 0.5) * 100) / 100;
  t.correct.contrast = Math.round(r.range(0.8, 1.6) * 100) / 100;
  t.correct.warmth = Math.round(r.range(-0.4, 0.4) * 100) / 100;
  t.correct.tint = Math.round(r.range(-0.25, 0.25) * 100) / 100;
  if (r.chance(0.3)) t.correct.gamma = Math.round(r.range(0.75, 1.3) * 100) / 100;
  const dmgAmt = opts.damage ?? 0.5;
  const n = r.int(0, Math.round(2 * dmgAmt + 0.4));
  for (let i = 0; i < n; i++) {
    const d = r.pick(DAMAGES.filter((x) => x.id !== 'paletteRestrict' && x.id !== 'dither'));
    t.damage[d.id] = Math.round(r.range(0.2, 0.8) * dmgAmt * 2 * 100) / 100;
    if (d.id === 'channelSwap') t.swap = r.int(1, 5);
    if (d.id === 'channelIsolate') t.isolate = r.int(0, 2);
    if (d.id === 'threshold') t.spot = r.next();
  }
  if (opts.palette?.length) t.palette = pal(opts.palette, r.pick(['guide', 'map', 'tint'] as PaletteMethod[]), Math.round(r.range(0.4, 0.9) * 100) / 100);
  return t;
}

/** Nudge every number of a treatment by up to `amount` of its range. */
export function mutateTreatment(t: ColourTreatment, r: Rng, amount: number, palette?: string[] | null): ColourTreatment {
  const out = cloneTreatment(t);
  for (const c of CORRECTIONS) {
    const v = out.correct[c.id];
    if (v === undefined && !r.chance(amount * 0.3)) continue;
    const base = v ?? c.neutral;
    const span = (c.max - c.min) * 0.25 * amount;
    out.correct[c.id] = Math.round(clamp(base + r.range(-span, span), c.min, c.max) * 1000) / 1000;
  }
  for (const d of DAMAGES) {
    const v = out.damage[d.id];
    if (v === undefined) continue;
    out.damage[d.id] = Math.round(clamp(v + r.range(-0.3, 0.3) * amount) * 1000) / 1000;
  }
  if (out.spot !== undefined) out.spot = (((out.spot + r.range(-0.1, 0.1) * amount) % 1) + 1) % 1;
  if (palette?.length && out.palette) out.palette = { ...out.palette, colours: palette.slice() };
  return out;
}

/* ------------------------------------------------------------ to the engine */

/** The BENDR channel parameters a treatment's damage sets on a shot channel (in place). */
export function damageToChannel(t: ColourTreatment, p: ParamMap): void {
  const up = (id: string, v: number) => {
    if (v <= 0) return;
    p[id] = clampParam(id, Math.max(p[id] ?? defaultOf(id), v));
  };
  up('colorize', dmg(t, 'rainbow'));
  up('lumaHue', dmg(t, 'lumaHue'));
  up('rgbSep', dmg(t, 'rgbSplit') * 0.8);
  up('chromaBleed', dmg(t, 'chromaBleed'));
  up('rowSmear', dmg(t, 'smear') * 0.7);
  up('bitCrush', dmg(t, 'quantise'));
  up('posterize', dmg(t, 'posterise'));
  up('solarize', dmg(t, 'solarise'));
  if (dmg(t, 'negative') >= 0.5) p.negative = 1;
  const cc = dmg(t, 'contourColour');
  if (cc > 0) {
    up('contour', cc);
    up('contourFill', 0.35 * cc);
  }
  const cf = dmg(t, 'colourFeedback');
  if (cf > 0) {
    up('fbHue', 0.25 * cf);
    up('fbAmount', 0.35 * cf);
  }
}

/** Uniforms for the finishing pass (src/bendr/engine/bridge.js). */
export interface Finish {
  exposure: number;
  gain: [number, number, number];
  black: number;
  white: number;
  contrast: number;
  bright: number;
  gamma: number;
  sat: number;
  vib: number;
  hue: number;
  swap: number;
  swapAmt: number;
  iso: number;
  isoAmt: number;
  falseCol: number;
  thresh: number;
  spot: [number, number, number];
  gradMap: number;
  /** 0 none, 1 guide, 2 map, 3 restrict, 4 dither, 5 tint */
  palMethod: number;
  palAmt: number;
  palSmooth: number;
  /** 0 bayer2, 1 bayer4, 2 bayer8, 3 noise */
  ditherKind: number;
  ditherAmt: number;
  /** flat RGB, up to 32 colours, sorted by lightness */
  pal: number[];
  palN: number;
}

const METHOD_CODE: Record<PaletteMethod, number> = { guide: 1, map: 2, restrict: 3, dither: 4, tint: 5 };
const DITHER_CODE: Record<DitherKind, number> = { bayer2: 0, bayer4: 1, bayer8: 2, noise: 3 };

export function spotRgb(h: number): [number, number, number] {
  // a strong colour at hue h (OKLCh, L 0.72, C 0.2)
  const a = h * 2 * Math.PI;
  return oklabToRgb([0.72, 0.2 * Math.cos(a), 0.2 * Math.sin(a)]);
}

/** The finishing uniforms for a composed treatment, or null when it would change nothing. */
export function toFinish(t: ColourTreatment, hueOffset = 0): Finish | null {
  const s = scaled(t);
  const warm = corr(s, 'warmth'), tint = corr(s, 'tint');
  const g: [number, number, number] = [
    corr(s, 'rGain') * (1 + 0.22 * warm) * (1 + 0.1 * tint),
    corr(s, 'gGain') * (1 - 0.2 * tint),
    corr(s, 'bGain') * (1 - 0.22 * warm) * (1 + 0.1 * tint),
  ];
  const pl = s.palette && s.palette.colours.length && s.palette.strength > 0 ? s.palette : null;
  let palMethod = pl ? METHOD_CODE[pl.method] : 0;
  let palAmt = pl ? clamp(pl.strength) : 0;
  let cols = pl ? pl.colours : [];
  const restrict = dmg(s, 'paletteRestrict');
  if (restrict > 0 && palMethod !== 3 && palMethod !== 4) {
    palMethod = dmg(s, 'dither') > 0 ? 4 : 3;
    palAmt = restrict;
    if (!cols.length) cols = DEFAULT_RESTRICT;
  }
  const sorted = cols.slice(0, 32).map(hexToRgb).sort((a, b) => a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11 - (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11));
  const f: Finish = {
    exposure: corr(s, 'exposure'),
    gain: g,
    black: corr(s, 'black'),
    white: corr(s, 'white'),
    contrast: corr(s, 'contrast'),
    bright: corr(s, 'brightness'),
    gamma: corr(s, 'gamma'),
    sat: corr(s, 'saturation'),
    vib: corr(s, 'vibrance'),
    hue: corr(s, 'hue') + hueOffset,
    swap: s.swap ?? 0,
    swapAmt: s.swap ? dmg(s, 'channelSwap') : 0,
    iso: s.isolate ?? 0,
    isoAmt: dmg(s, 'channelIsolate'),
    falseCol: dmg(s, 'falseColour'),
    thresh: dmg(s, 'threshold'),
    spot: spotRgb(s.spot ?? 0),
    gradMap: dmg(s, 'gradientMap'),
    palMethod,
    palAmt,
    palSmooth: pl ? pl.smooth : 1,
    ditherKind: pl ? DITHER_CODE[pl.dither] : 1,
    ditherAmt: Math.max(dmg(s, 'dither'), palMethod === 4 ? 1 : 0),
    pal: sorted.flat(),
    palN: sorted.length,
  };
  return finishIsNeutral(f) ? null : f;
}

export function finishIsNeutral(f: Finish): boolean {
  const e = 1e-5;
  return Math.abs(f.exposure) < e && Math.abs(f.gain[0] - 1) < e && Math.abs(f.gain[1] - 1) < e && Math.abs(f.gain[2] - 1) < e &&
    Math.abs(f.black) < e && Math.abs(f.white - 1) < e && Math.abs(f.contrast - 1) < e && Math.abs(f.bright) < e &&
    Math.abs(f.gamma - 1) < e && Math.abs(f.sat - 1) < e && Math.abs(f.vib) < e && Math.abs(f.hue - Math.round(f.hue)) < e &&
    f.swapAmt < e && f.isoAmt < e && f.falseCol < e && f.thresh < e && f.gradMap < e && (f.palMethod === 0 || f.palAmt < e) && f.ditherAmt < e;
}

/**
 * The same colour maths as the finishing shader, on one RGB colour (0..1), for tests,
 * swatches and previews. Spatial parts (dither patterns) are left out.
 */
export function finishColour(f: Finish, rgb: [number, number, number]): [number, number, number] {
  let c = rgb.map((v, i) => v * Math.pow(2, f.exposure) * f.gain[i]!) as number[];
  c = c.map((v) => (v - f.black) / Math.max(1e-3, f.white - f.black));
  c = c.map((v) => (v - 0.5) * f.contrast + 0.5 + f.bright);
  c = c.map((v) => Math.pow(Math.max(0, v), 1 / Math.max(0.05, f.gamma)));
  // YIQ: hue rotation, saturation, vibrance
  let y = 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
  let i = 0.596 * c[0]! - 0.274 * c[1]! - 0.322 * c[2]!;
  let q = 0.211 * c[0]! - 0.523 * c[1]! + 0.312 * c[2]!;
  const a = f.hue * 2 * Math.PI;
  [i, q] = [i * Math.cos(a) - q * Math.sin(a), i * Math.sin(a) + q * Math.cos(a)];
  const chromaN = Math.min(1, Math.hypot(i, q) / 0.5);
  const k = f.sat * (1 + f.vib * (1 - chromaN));
  i *= k;
  q *= k;
  c = [y + 0.956 * i + 0.621 * q, y - 0.272 * i - 0.647 * q, y - 1.106 * i + 1.703 * q];
  c = c.map((v) => Math.max(0, Math.min(1, v)));
  y = 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
  if (f.thresh > 0) {
    const t = y > 0.5 ? f.spot : [0, 0, 0];
    c = c.map((v, j) => v + (t[j]! - v) * f.thresh);
  }
  if (f.palN && (f.palMethod === 3 || f.palMethod === 4) && f.palAmt > 0) {
    let best = 0, bd = Infinity;
    for (let n = 0; n < f.palN; n++) {
      const d = (c[0]! - f.pal[n * 3]!) ** 2 + (c[1]! - f.pal[n * 3 + 1]!) ** 2 + (c[2]! - f.pal[n * 3 + 2]!) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    c = c.map((v, j) => v + (f.pal[best * 3 + j]! - v) * f.palAmt);
  } else if (f.palN && f.palMethod === 2 && f.palAmt > 0) {
    const p = y * (f.palN - 1);
    const n0 = Math.min(f.palN - 1, Math.floor(p)), n1 = Math.min(f.palN - 1, n0 + 1);
    const fr = f.palSmooth > 0.5 ? p - n0 : 0;
    c = c.map((v, j) => v + (f.pal[n0 * 3 + j]! + (f.pal[n1 * 3 + j]! - f.pal[n0 * 3 + j]!) * fr - v) * f.palAmt);
  }
  return c.map((v) => Math.max(0, Math.min(1, v))) as [number, number, number];
}

/** A tiny swatch strip for a treatment (hex colours of a grey ramp and a hue ring), for previews. */
export function swatch(t: ColourTreatment, n = 8): string[] {
  const f = toFinish(t);
  const out: string[] = [];
  for (let k = 0; k < n; k++) {
    const h = k / n;
    const base = oklabToRgb([0.45 + 0.35 * ((k % 2) ? 1 : 0.4), 0.12 * Math.cos(h * 6.283), 0.12 * Math.sin(h * 6.283)]);
    out.push(rgbToHex(f ? finishColour(f, base) : base));
  }
  return out;
}
