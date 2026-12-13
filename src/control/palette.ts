/**
 * PALETTE FROM IMAGE: perceptual palette extraction, all on this machine.
 *
 * Pixels are converted to OKLab (a perceptual space where distance means visible difference),
 * filtered (transparent, near-black, near-white), weighted by the chosen character (dominant,
 * vibrant, muted, balanced), clustered with k-means++ (deterministic: seeded), and then merged
 * so no two colours are closer than a just-noticeable distance. Interface palettes (Core's
 * 1-bit themes) are a different thing and are never touched by this module.
 */
import { Rng } from '../util/rng';

export type Rgb = [number, number, number];
export type Lab = [number, number, number];

export const PALETTE_SIZES = [2, 3, 4, 5, 8, 16, 32] as const;
export type PaletteCharacter = 'dominant' | 'vibrant' | 'muted' | 'balanced';

export interface ExtractOptions {
  size: number;
  character: PaletteCharacter;
  includeBlack: boolean;
  includeWhite: boolean;
  ignoreTransparent: boolean;
  ignoreNearBlack: boolean;
  ignoreNearWhite: boolean;
  /** colours kept as they are (locked), the rest are extracted around them */
  locked?: string[];
  seed?: number;
}

export const DEFAULT_EXTRACT: ExtractOptions = { size: 5, character: 'balanced', includeBlack: false, includeWhite: false, ignoreTransparent: true, ignoreNearBlack: false, ignoreNearWhite: false };

const srgbToLin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055);

/** sRGB 0..1 -> OKLab */
export function rgbToOklab([r, g, b]: Rgb): Lab {
  const lr = srgbToLin(r), lg = srgbToLin(g), lb = srgbToLin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** OKLab -> sRGB 0..1 (clamped) */
export function oklabToRgb([L, a, b]: Lab): Rgb {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  const c = (v: number) => Math.max(0, Math.min(1, linToSrgb(v)));
  return [c(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), c(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), c(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

export function hexToRgb(h: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const x = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return '#' + x(r) + x(g) + x(b);
}

export const hexToLab = (h: string): Lab => rgbToOklab(hexToRgb(h));
export const labToHex = (l: Lab): string => rgbToHex(oklabToRgb(l));

export function labDist(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export const chroma = (l: Lab) => Math.hypot(l[1], l[2]);

/** Two colours closer than this (OKLab) read as the same colour. */
export const JND = 0.045;

/** Interpolate two hex colours in OKLab (hue-aware: lightness and chroma travel separately). */
export function mixHex(a: string, b: string, t: number): string {
  const A = hexToLab(a), B = hexToLab(b);
  const ca = chroma(A), cb = chroma(B);
  const ha = Math.atan2(A[2], A[1]), hb = Math.atan2(B[2], B[1]);
  let dh = hb - ha;
  if (dh > Math.PI) dh -= 2 * Math.PI;
  if (dh < -Math.PI) dh += 2 * Math.PI;
  // when one end is grey its hue means nothing: keep the other's
  const h = ca < 0.02 ? hb : cb < 0.02 ? ha : ha + dh * t;
  const L = A[0] + (B[0] - A[0]) * t;
  const C = ca + (cb - ca) * t;
  return labToHex([L, C * Math.cos(h), C * Math.sin(h)]);
}

/** Sample a palette as a gradient at n evenly spaced positions (OKLab). */
export function resamplePalette(cols: string[], n: number): string[] {
  if (!cols.length) return [];
  if (cols.length === n) return cols.slice();
  if (cols.length === 1) return Array(n).fill(cols[0]);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = n === 1 ? 0 : (i / (n - 1)) * (cols.length - 1);
    const k = Math.min(cols.length - 2, Math.floor(p));
    out.push(mixHex(cols[k]!, cols[k + 1]!, p - k));
  }
  return out;
}

export function blendPalettes(a: string[], b: string[], t: number): string[] {
  if (!a.length) return b.slice();
  if (!b.length) return a.slice();
  const n = Math.max(a.length, b.length);
  const A = resamplePalette(sortByLightness(a), n), B = resamplePalette(sortByLightness(b), n);
  return A.map((c, i) => mixHex(c, B[i]!, t));
}

export function sortByLightness(cols: string[]): string[] {
  return cols.slice().sort((x, y) => hexToLab(x)[0] - hexToLab(y)[0]);
}

/** Merge colours closer than `minDist`, keeping the heavier. */
function dedupe(cs: { lab: Lab; w: number; locked?: boolean }[], minDist: number) {
  const out: typeof cs = [];
  for (const c of cs.sort((a, b) => Number(!!b.locked) - Number(!!a.locked) || b.w - a.w)) {
    const near = out.find((o) => labDist(o.lab, c.lab) < minDist);
    if (near) near.w += c.w;
    else out.push({ ...c });
  }
  return out;
}

/**
 * Extract a palette from RGBA pixels (any size; sampled down to at most ~40k pixels).
 * Deterministic for the same pixels and options.
 */
export function extractPalette(px: Uint8ClampedArray | Uint8Array, opts: ExtractOptions): string[] {
  const size = Math.max(1, Math.min(32, Math.round(opts.size)));
  const total = px.length >> 2;
  const step = Math.max(1, Math.floor(total / 40000));
  const pts: Lab[] = [];
  const wts: number[] = [];
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    if (opts.ignoreTransparent && px[o + 3]! < 128) continue;
    const lab = rgbToOklab([px[o]! / 255, px[o + 1]! / 255, px[o + 2]! / 255]);
    if (opts.ignoreNearBlack && lab[0] < 0.18) continue;
    if (opts.ignoreNearWhite && lab[0] > 0.95 && chroma(lab) < 0.03) continue;
    const c = chroma(lab);
    let w = 1;
    if (opts.character === 'vibrant') w = 0.05 + c * c * 60;
    else if (opts.character === 'muted') w = 1 / (1 + c * 25);
    else if (opts.character === 'balanced') w = 0.5 + c * 6;
    pts.push(lab);
    wts.push(w);
  }
  const locked = (opts.locked ?? []).map(hexToLab);
  const fixed: Lab[] = [...locked];
  if (opts.includeBlack && !fixed.some((l) => l[0] < 0.1)) fixed.push([0, 0, 0]);
  if (opts.includeWhite && !fixed.some((l) => l[0] > 0.97)) fixed.push([1, 0, 0]);
  const k = Math.max(0, size - fixed.length);
  if (!pts.length || k === 0) return fixed.slice(0, size).map(labToHex);
  const r = Rng.from(opts.seed ?? 1, 'palette', size, opts.character);
  // k-means++ seeding, from the heaviest point, then weighted by distance to existing centres
  const centres: Lab[] = [];
  let best = 0;
  for (let i = 1; i < pts.length; i++) if (wts[i]! > wts[best]!) best = i;
  centres.push([...pts[best]!] as Lab);
  const d2 = new Float64Array(pts.length).fill(Infinity);
  while (centres.length < Math.min(k * 2, pts.length)) {
    const last = centres[centres.length - 1]!;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const d = labDist(pts[i]!, last) ** 2;
      if (d < d2[i]!) d2[i] = d;
      sum += d2[i]! * wts[i]!;
    }
    if (sum <= 1e-12) break;
    let x = r.next() * sum;
    let pick = 0;
    for (let i = 0; i < pts.length; i++) {
      x -= d2[i]! * wts[i]!;
      if (x <= 0) { pick = i; break; }
    }
    centres.push([...pts[pick]!] as Lab);
  }
  // Lloyd iterations (weighted)
  const assign = new Int32Array(pts.length);
  const cw = new Float64Array(centres.length);
  for (let it = 0; it < 14; it++) {
    for (let i = 0; i < pts.length; i++) {
      let bi = 0, bd = Infinity;
      for (let c = 0; c < centres.length; c++) {
        const d = labDist(pts[i]!, centres[c]!);
        if (d < bd) { bd = d; bi = c; }
      }
      assign[i] = bi;
    }
    const acc: [number, number, number][] = centres.map(() => [0, 0, 0]);
    cw.fill(0);
    for (let i = 0; i < pts.length; i++) {
      const c = assign[i]!, w = wts[i]!;
      const a = acc[c]!, q = pts[i]!;
      a[0] += q[0] * w;
      a[1] += q[1] * w;
      a[2] += q[2] * w;
      cw[c] = cw[c]! + w;
    }
    for (let c = 0; c < centres.length; c++) if (cw[c]! > 0) { const a = acc[c]!; centres[c] = [a[0] / cw[c]!, a[1] / cw[c]!, a[2] / cw[c]!]; }
  }
  let clusters = dedupe(
    [...fixed.map((lab) => ({ lab, w: Infinity, locked: true })), ...centres.map((lab, i) => ({ lab, w: cw[i]! }))],
    JND,
  );
  // vibrant/muted: prefer by chroma among clusters of real weight
  const score = (c: { lab: Lab; w: number; locked?: boolean }) =>
    c.locked ? Infinity : opts.character === 'vibrant' ? c.w * (0.2 + chroma(c.lab) * 10) : opts.character === 'muted' ? c.w / (1 + chroma(c.lab) * 10) : c.w;
  clusters = clusters.sort((a, b) => score(b) - score(a)).slice(0, size);
  return sortByLightness(clusters.map((c) => labToHex(c.lab)));
}

/** Nudge a palette's saturation (chroma scale) and brightness (lightness shift). */
export function adjustPalette(cols: string[], sat: number, bright: number): string[] {
  return cols.map((h) => {
    const [L, a, b] = hexToLab(h);
    return labToHex([Math.max(0, Math.min(1, L + bright)), a * sat, b * sat]);
  });
}

/** The nearest palette colour to a colour (OKLab), for tests and previews. */
export function nearest(cols: string[], hex: string): string {
  const l = hexToLab(hex);
  let best = cols[0] ?? hex, bd = Infinity;
  for (const c of cols) {
    const d = labDist(l, hexToLab(c));
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}
