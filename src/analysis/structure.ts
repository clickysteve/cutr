/**
 * Song structure: boundaries, repetition groups and (tentative) section kinds.
 *
 * Bars (or fixed two-second blocks when there is no reliable beat) are described by chroma,
 * timbre and loudness. A self-similarity matrix of those bar vectors is scanned with a Gaussian
 * checkerboard kernel (Foote 2000) to find novelty peaks; boundaries prefer 4- and 8-bar phrase
 * positions and sections are at least a phrase long. Sections that sound alike share a letter.
 * Kinds (intro, chorus, breakdown ...) come from position, energy, repetition and the energy
 * events around each section, each with a confidence. Anything unsure is a neutral 'section'.
 */
import type { DetectedSection, SectionKind } from './model';
import { TIMBRE_BANDS } from './features';

export interface StructureInput {
  duration: number;
  rate: number;
  chroma: Float32Array;
  timbre: Float32Array;
  /** 0..1 smoothed loudness per frame */
  loudness: Float32Array;
  /** bar start times (first bar at the first downbeat); empty for free time */
  bars: number[];
  drops: { time: number; size: number }[];
  dips: { time: number; size: number }[];
}

export interface Block {
  start: number;
  end: number;
  vec: Float64Array;
  energy: number;
  slope: number;
  /** bar number (0 = first downbeat), -1 for a pickup block before it */
  bar: number;
}

const DIM = 12 + TIMBRE_BANDS + 1;

/** Bar blocks with a feature vector each. */
export function makeBlocks(inp: StructureInput): Block[] {
  let edges = inp.bars.filter((t) => t >= 0 && t < inp.duration);
  if (edges.length < 4) {
    edges = [];
    for (let t = 0; t < inp.duration; t += 2) edges.push(t);
  }
  let firstBar = 0;
  if (edges[0]! > 0.5) { edges.unshift(0); firstBar = -1; }
  else edges[0] = 0;
  const n = inp.loudness.length;
  // timbre z-scores across the song
  const tMean = new Float64Array(TIMBRE_BANDS), tStd = new Float64Array(TIMBRE_BANDS);
  for (let f = 0; f < n; f++) for (let b = 0; b < TIMBRE_BANDS; b++) tMean[b] = tMean[b]! + inp.timbre[f * TIMBRE_BANDS + b]! / n;
  for (let f = 0; f < n; f++) for (let b = 0; b < TIMBRE_BANDS; b++) tStd[b] = tStd[b]! + Math.pow(inp.timbre[f * TIMBRE_BANDS + b]! - tMean[b]!, 2) / n;
  for (let b = 0; b < TIMBRE_BANDS; b++) tStd[b] = Math.sqrt(tStd[b]!) || 1;
  const blocks: Block[] = [];
  for (let i = 0; i < edges.length; i++) {
    const start = edges[i]!;
    const end = i + 1 < edges.length ? edges[i + 1]! : inp.duration;
    if (end - start < 0.05) continue;
    const f0 = Math.max(0, Math.floor(start * inp.rate));
    const f1 = Math.min(n, Math.max(f0 + 1, Math.floor(end * inp.rate)));
    const vec = new Float64Array(DIM);
    let e = 0;
    for (let f = f0; f < f1; f++) {
      for (let c = 0; c < 12; c++) vec[c] = vec[c]! + inp.chroma[f * 12 + c]!;
      for (let b = 0; b < TIMBRE_BANDS; b++) vec[12 + b] = vec[12 + b]! + (inp.timbre[f * TIMBRE_BANDS + b]! - tMean[b]!) / tStd[b]!;
      e += inp.loudness[f]!;
    }
    const cnt = f1 - f0;
    // chroma: unit length, weight 1; timbre: mean z, weight 0.35 per band; loudness weight 1.5
    let cn = 0;
    for (let c = 0; c < 12; c++) cn += vec[c]! * vec[c]!;
    cn = Math.sqrt(cn) || 1;
    for (let c = 0; c < 12; c++) vec[c] = vec[c]! / cn;
    for (let b = 0; b < TIMBRE_BANDS; b++) vec[12 + b] = (vec[12 + b]! / cnt) * 0.35;
    const energy = e / cnt;
    vec[DIM - 1] = energy * 1.5;
    const half = Math.floor((f0 + f1) / 2);
    let a = 0, z = 0;
    for (let f = f0; f < half; f++) a += inp.loudness[f]!;
    for (let f = half; f < f1; f++) z += inp.loudness[f]!;
    const slope = z / Math.max(1, f1 - half) - a / Math.max(1, half - f0);
    blocks.push({ start, end, vec, energy, slope, bar: i + firstBar });
  }
  return blocks;
}

function dist(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.pow(a[i]! - b[i]!, 2);
  return Math.sqrt(s);
}

/** Similarity matrix (exp(-d / median d)). */
export function similarity(blocks: Block[]): Float64Array[] {
  const n = blocks.length;
  const d: Float64Array[] = [];
  const all: number[] = [];
  for (let i = 0; i < n; i++) {
    d.push(new Float64Array(n));
    for (let j = 0; j < n; j++) {
      const v = i === j ? 0 : dist(blocks[i]!.vec, blocks[j]!.vec);
      d[i]![j] = v;
      if (j > i) all.push(v);
    }
  }
  all.sort((a, b) => a - b);
  const med = all[Math.floor(all.length / 2)] || 1;
  return d.map((row) => row.map((v) => Math.exp(-v / med)));
}

/**
 * Novelty at each block: checkerboard kernel on the similarity matrix (Foote) plus the distance
 * between the mean vectors of the k blocks before and after. The second term sees changes
 * between loops whose bars differ among themselves (a chord sequence) but not as a whole.
 */
export function novelty(S: Float64Array[], k: number, blocks?: Block[]): Float64Array {
  const n = S.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // shrink the kernel at the ends so both sides are always balanced
    const kk = Math.min(k, i, n - i);
    if (kk < 1) continue;
    let s = 0, w = 0;
    for (let a = -kk; a < kk; a++) {
      for (let b = -kk; b < kk; b++) {
        const x = i + a, y = i + b;
        const sign = (a < 0) === (b < 0) ? 1 : -1;
        const g = Math.exp(-((a + 0.5) ** 2 + (b + 0.5) ** 2) / (2 * (k / 2) ** 2));
        s += sign * g * S[x]![y]!;
        w += g;
      }
    }
    out[i] = w > 0 ? Math.max(0, s / w) : 0;
  }
  if (blocks && blocks.length === n) {
    const dim = blocks[0]!.vec.length;
    const md = new Float64Array(n);
    for (let i = 1; i < n; i++) {
      const a = new Float64Array(dim), b = new Float64Array(dim);
      const ka = Math.min(k, i), kb = Math.min(k, n - i);
      for (let j = i - ka; j < i; j++) for (let d = 0; d < dim; d++) a[d] = a[d]! + blocks[j]!.vec[d]! / ka;
      for (let j = i; j < i + kb; j++) for (let d = 0; d < dim; d++) b[d] = b[d]! + blocks[j]!.vec[d]! / kb;
      md[i] = dist(a, b) * Math.sqrt(Math.min(ka, kb) / k);
    }
    const sorted = Array.from(md).sort((x, y) => x - y);
    const ref = sorted[Math.floor(n * 0.9)] || 1;
    const sortedC = Array.from(out).sort((x, y) => x - y);
    const refC = sortedC[Math.floor(n * 0.9)] || 1;
    for (let i = 0; i < n; i++) out[i] = out[i]! / refC + md[i]! / ref;
  }
  return out;
}

/** Boundary block indices (always includes 0). */
export function boundaries(blocks: Block[], S: Float64Array[], phrased: boolean): number[] {
  const n = blocks.length;
  if (n < 6) return [0];
  const k = Math.min(4, Math.max(2, Math.floor(n / 8)));
  const nov = novelty(S, k, blocks);
  // energy-change novelty helps where harmony stays the same but the arrangement changes
  for (let i = 1; i < n; i++) {
    const before = blocks.slice(Math.max(0, i - 2), i).reduce((a, b) => a + b.energy, 0) / Math.min(2, i);
    const after = blocks.slice(i, Math.min(n, i + 2)).reduce((a, b) => a + b.energy, 0) / Math.min(2, n - i);
    nov[i] = nov[i]! + Math.abs(after - before) * 0.8;
  }
  // Score peaks by prominence (height above the lowest point within k blocks on either side)
  // relative to the median novelty, with a bonus at phrase starts.
  const med = [...nov].sort((x, y) => x - y)[Math.floor(n / 2)]! || 1;
  const minLen = phrased ? (n >= 24 ? 4 : 2) : Math.max(2, Math.round(n / 12));
  const cands: { i: number; s: number }[] = [];
  for (let i = 1; i < n; i++) {
    const v = nov[i]!;
    if (v < (nov[i - 1] ?? 0) || v < (nov[i + 1] ?? 0)) continue;
    let lo = v;
    for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++) lo = Math.min(lo, nov[j]!);
    let s = (v - lo) / med;
    if (phrased) {
      const b = blocks[i]!.bar;
      if (b % 8 === 0) s += 0.5;
      else if (b % 4 === 0) s += 0.35;
      else if (b % 2 === 0) s += 0.05;
      else s -= 0.3;
    }
    if (s > 0.6) cands.push({ i, s });
  }
  cands.sort((a, b) => b.s - a.s);
  const chosen = [0];
  for (const c of cands) {
    if (chosen.every((b) => Math.abs(b - c.i) >= minLen) && n - c.i >= Math.min(minLen, 2)) chosen.push(c.i);
  }
  return chosen.sort((a, b) => a - b);
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Mean similarity between two block ranges, comparing aligned bars (allows different lengths). */
function rangeSimilarity(S: Float64Array[], a0: number, a1: number, b0: number, b1: number): number {
  const la = a1 - a0, lb = b1 - b0;
  const len = Math.min(la, lb);
  let best = 0;
  // try aligning the shorter one at the start of the longer, and at the end
  for (const shift of [0, Math.max(la, lb) - len]) {
    let s = 0;
    for (let i = 0; i < len; i++) {
      const x = la <= lb ? a0 + i : a0 + shift + i;
      const y = la <= lb ? b0 + shift + i : b0 + i;
      s += S[x]![y]!;
    }
    best = Math.max(best, s / Math.max(1, len));
  }
  return best * Math.min(1, (len / Math.max(la, lb)) * 1.6);
}

export function analyseStructure(inp: StructureInput): DetectedSection[] {
  const blocks = makeBlocks(inp);
  if (!blocks.length) return [{ start: 0, end: inp.duration, group: 'A', kind: 'section', confidence: 0, energy: 0 }];
  const S = similarity(blocks);
  const phrased = inp.bars.length >= 4;
  const bounds = boundaries(blocks, S, phrased);
  const ranges = bounds.map((b, i) => [b, i + 1 < bounds.length ? bounds[i + 1]! : blocks.length] as const);
  // repetition groups
  let allSim: number[] = [];
  for (let i = 0; i < ranges.length; i++) for (let j = i + 1; j < ranges.length; j++) allSim.push(rangeSimilarity(S, ranges[i]![0], ranges[i]![1], ranges[j]![0], ranges[j]![1]));
  allSim = allSim.sort((a, b) => a - b);
  // Join a group when clearly similar: above an absolute floor and close to the best match in
  // the song (so a song with exact repeats does not lump near-misses in with them).
  const maxSim = allSim.length ? allSim[allSim.length - 1]! : 1;
  const thresh = Math.max(0.55, Math.min(0.8, 0.75 * maxSim));
  const groupOf: number[] = [];
  let nextGroup = 0;
  for (let i = 0; i < ranges.length; i++) {
    let g = -1, best = thresh;
    for (let j = 0; j < i; j++) {
      const s = rangeSimilarity(S, ranges[i]![0], ranges[i]![1], ranges[j]![0], ranges[j]![1]);
      if (s >= best) { best = s; g = groupOf[j]!; }
    }
    groupOf.push(g >= 0 ? g : nextGroup++);
  }
  const energies = ranges.map(([a, b]) => blocks.slice(a, b).reduce((s, x) => s + x.energy, 0) / (b - a));
  const maxE = Math.max(1e-6, ...energies);
  const sections: DetectedSection[] = ranges.map(([a, b], i) => ({
    start: blocks[a]!.start,
    end: b < blocks.length ? blocks[b]!.start : inp.duration,
    group: LETTERS[groupOf[i]! % 26]! + (groupOf[i]! >= 26 ? String(Math.floor(groupOf[i]! / 26)) : ''),
    kind: 'section' as SectionKind,
    confidence: 0,
    energy: energies[i]! / maxE,
  }));
  labelKinds(sections, ranges.map(([a, b]) => blocks.slice(a, b)), inp);
  return sections;
}

/** Heuristic section kinds. Mutates `sections`. */
export function labelKinds(sections: DetectedSection[], blocksOf: Block[][], inp: Pick<StructureInput, 'drops' | 'dips' | 'duration'>): void {
  const n = sections.length;
  if (n === 0) return;
  const sorted = sections.map((s) => s.energy).sort((a, b) => a - b);
  const median = sorted[Math.floor(n / 2)]!;
  const counts = new Map<string, number>();
  for (const s of sections) counts.set(s.group, (counts.get(s.group) ?? 0) + 1);
  const set = (i: number, kind: SectionKind, conf: number) => {
    const s = sections[i]!;
    if (conf > s.confidence) { s.kind = kind; s.confidence = Math.min(0.95, conf); }
  };
  const dropAt = (t: number, win = 1.5) => inp.drops.find((d) => Math.abs(d.time - t) < win);
  const dipAt = (t: number, win = 1.5) => inp.dips.find((d) => Math.abs(d.time - t) < win);
  // chorus: the most energetic repeated group
  let chorusGroup = '';
  let bestE = -1;
  for (const [g, c] of counts) {
    if (c < 2) continue;
    const e = sections.filter((s) => s.group === g).reduce((a, s) => a + s.energy, 0) / c;
    if (e > bestE) { bestE = e; chorusGroup = g; }
  }
  sections.forEach((s, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const blocks = blocksOf[i]!;
    const slope = blocks.length ? blocks.reduce((a, b) => a + b.slope, 0) / blocks.length : 0;
    const rise = blocks.length > 1 ? blocks[blocks.length - 1]!.energy - blocks[0]!.energy : slope;
    const len = s.end - s.start;
    if (i === 0 && n > 2 && s.energy < median && len < inp.duration * 0.25) set(i, 'intro', 0.55 + (median - s.energy));
    if (i === n - 1 && n > 2 && s.energy < median && len < inp.duration * 0.25) set(i, 'outro', 0.55 + (median - s.energy));
    if (s.group === chorusGroup && s.energy >= median) set(i, 'chorus', 0.5 + 0.3 * s.energy);
    const drop = dropAt(s.start);
    if (drop && s.energy > 0.75 && prev && (prev.energy < s.energy - 0.2)) {
      // an energy arrival after a quieter passage: in dance music the 'drop'
      set(i, s.group === chorusGroup ? 'chorus' : 'drop', 0.45 + drop.size * 0.4);
    }
    if (prev && next && s.energy < Math.min(prev.energy, next.energy) - 0.08 && s.energy <= median) {
      set(i, 'breakdown', 0.5 + (dipAt(s.start) ? 0.15 : 0) + (Math.min(prev.energy, next.energy) - s.energy));
    }
    if (i > 0 && next && rise > 0.15 && next.energy > s.energy + 0.1 && len <= 20) set(i, 'build', Math.min(0.8, 0.45 + rise * 0.6));
    if (counts.get(s.group)! >= 2 && s.group !== chorusGroup && s.energy < (bestE >= 0 ? bestE : 1) && s.energy >= median * 0.7 && i > 0) {
      set(i, 'verse', 0.45 + (next && next.group === chorusGroup ? 0.15 : 0));
    }
    if (counts.get(s.group) === 1 && i > 1 && i < n - 2 && s.confidence < 0.4) {
      set(i, s.energy < median ? 'bridge' : 'instrumental', 0.35);
    }
  });
}

/** Display name for a section: the kind when confident, else a neutral group letter. */
export function sectionLabel(s: { kind: SectionKind; confidence: number; group: string }, threshold = 0.45): string {
  return s.kind !== 'section' && s.confidence >= threshold ? s.kind.toUpperCase() : s.group;
}
