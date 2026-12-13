/**
 * Onsets, tempo and beats.
 *
 * Onset strength is the log spectral flux, high-pass filtered against a moving mean. Tempo comes
 * from the autocorrelation of that envelope weighted by a log-Gaussian prior centred on 120 BPM
 * (with octave candidates kept so the user can pick half or double time). Beats are tracked with
 * dynamic programming (Ellis 2007): each beat is placed on a strong onset close to one period
 * after the previous one. A robust constant-tempo grid is then fitted to the beats; if it fits
 * well the song is flagged steady and the grid is preferred for the edit. Downbeats are guessed
 * from where low-frequency (kick) onsets accent the bar.
 */
import type { Onset, TempoEstimate } from './model';

export const MIN_BPM = 60;
export const MAX_BPM = 200;

/**
 * Onset envelope: flux minus a local mean, half-wave rectified, scaled to its 99th percentile.
 * `floor` keeps near-silent ripple (a pure drone, a fade) from being scaled up into fake onsets;
 * it is in units of summed log-magnitude change (music reaches hundreds over all bins).
 */
export const FLUX_FLOOR = 20;
export const LOW_FLUX_FLOOR = 8;

export function onsetEnvelope(flux: Float32Array, rate: number, floor = FLUX_FLOOR): Float32Array {
  const n = flux.length;
  const win = Math.max(1, Math.round(rate * 0.25));
  const out = new Float32Array(n);
  // centred moving mean via prefix sums
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i]! + flux[i]!;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - win), b = Math.min(n, i + win + 1);
    const mean = (ps[b]! - ps[a]!) / (b - a);
    out[i] = Math.max(0, flux[i]! - mean);
  }
  const sorted = Float32Array.from(out).sort();
  const ref = Math.max(floor, sorted[Math.floor(n * 0.99)] ?? 0);
  if (ref > 1e-9) for (let i = 0; i < n; i++) out[i] = Math.min(1.5, out[i]! / ref);
  return out;
}

/** Peak picking with an adaptive threshold and a 50 ms refractory gap. */
export function pickOnsets(env: Float32Array, lowFlux: Float32Array, highFlux: Float32Array, rate: number): Onset[] {
  const n = env.length;
  const out: Onset[] = [];
  const gap = Math.max(1, Math.round(rate * 0.05));
  const w = Math.max(2, Math.round(rate * 0.1));
  const lowRef = percentile(lowFlux, 0.98) || 1;
  const highRef = percentile(highFlux, 0.98) || 1;
  let last = -gap;
  for (let i = 1; i < n - 1; i++) {
    const v = env[i]!;
    if (v < 0.08 || v < env[i - 1]! || v < env[i + 1]!) continue;
    let mean = 0, max = 0;
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) {
      mean += env[k]!;
      if (env[k]! > max) max = env[k]!;
    }
    mean /= Math.min(n - 1, i + w) - Math.max(0, i - w) + 1;
    if (v < max || v < mean + 0.06) continue;
    if (i - last < gap) continue;
    last = i;
    out.push({
      time: i / rate,
      strength: Math.min(1, v),
      low: Math.min(1, lowFlux[i]! / lowRef),
      high: Math.min(1, highFlux[i]! / highRef),
    });
  }
  return out;
}

function percentile(a: Float32Array, p: number): number {
  if (!a.length) return 0;
  const s = Float32Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
}

/** Autocorrelation tempo scores for lags in the BPM range. Returns BPM candidates, best first. */
export function tempoCandidates(env: Float32Array, rate: number): { bpm: number; score: number; ac: number }[] {
  const n = env.length;
  const minLag = Math.floor((60 / MAX_BPM) * rate);
  const maxLag = Math.ceil((60 / MIN_BPM) * rate);
  const mean = env.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = env[i]! - mean;
  let e0 = 0;
  for (let i = 0; i < n; i++) e0 += x[i]! * x[i]!;
  if (e0 <= 1e-9) return [];
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1 && lag < n; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += x[i]! * x[i - lag]!;
    ac[lag] = s / e0;
  }
  // Combine each lag with its multiples (2x, 4x) to favour periodicities that keep repeating.
  const score = (lag: number): number => {
    const at = (l: number) => {
      const li = Math.floor(l);
      if (li < 0 || li + 1 >= ac.length) return 0;
      const f = l - li;
      return ac[li]! * (1 - f) + ac[li + 1]! * f;
    };
    return at(lag) + 0.5 * at(lag * 2) * (lag * 2 < ac.length ? 1 : 0) + 0.25 * at(lag / 2);
  };
  const peaks: { bpm: number; score: number; ac: number }[] = [];
  for (let lag = minLag; lag <= maxLag && lag < n - 1; lag++) {
    const a = ac[lag]!;
    if (a <= ac[lag - 1]! || a < ac[lag + 1]!) continue;
    // parabolic interpolation for sub-frame lag
    const y0 = ac[lag - 1]!, y1 = a, y2 = ac[lag + 1]!;
    const d = y0 - 2 * y1 + y2;
    const off = Math.abs(d) > 1e-12 ? (0.5 * (y0 - y2)) / d : 0;
    const l = lag + Math.max(-0.5, Math.min(0.5, off));
    const bpm = (60 * rate) / l;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    peaks.push({ bpm, score: Math.max(0, score(l)) * prior, ac: a });
  }
  peaks.sort((p, q) => q.score - p.score);
  return peaks.slice(0, 6);
}

/** Dynamic programming beat tracker. Returns beat frame indices. */
export function trackBeats(env: Float32Array, rate: number, bpm: number, tightness = 120): number[] {
  const n = env.length;
  if (n < 4) return [];
  const period = (60 / bpm) * rate;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let best = 0, arg = -1;
    for (let p = i - hi; p <= i - lo; p++) {
      if (p < 0) continue;
      const r = Math.log((i - p) / period);
      const v = score[p]! - tightness * r * r;
      if (v > best || arg < 0) { best = v; arg = p; }
    }
    score[i] = env[i]! + (arg >= 0 ? Math.max(0, best) : 0);
    back[i] = arg >= 0 && best > 0 ? arg : -1;
  }
  // end at the best score in the final period
  let end = n - 1, bestEnd = -Infinity;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i]! > bestEnd) { bestEnd = score[i]!; end = i; }
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i]!) {
    beats.push(i);
    if (back[i]! < 0) break;
  }
  beats.reverse();
  return beats;
}

/**
 * Sub-frame refinement of a grid: find the interpolated envelope peak near each grid point and
 * fit a straight line through the strong ones (two passes, dropping the worst fifth).
 */
export function fitToPeaks(env: Float32Array, period: number, phase: number): { period: number; phase: number } {
  const ks: number[] = [], ts: number[] = [], ws: number[] = [];
  let k = 0;
  for (let x = phase; x < env.length - 2; x += period, k++) {
    const c = Math.round(x);
    let best = -1, bv = 0.25;
    for (let i = Math.max(1, c - 2); i <= Math.min(env.length - 2, c + 2); i++) if (env[i]! > bv && env[i]! >= env[i - 1]! && env[i]! >= env[i + 1]!) { bv = env[i]!; best = i; }
    if (best < 0) continue;
    const y0 = env[best - 1]!, y1 = env[best]!, y2 = env[best + 1]!;
    const d = y0 - 2 * y1 + y2;
    const off = Math.abs(d) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / d)) : 0;
    ks.push(k); ts.push(best + off); ws.push(bv);
  }
  if (ks.length < 8) return { period, phase };
  let line = fitLine(ks, ts);
  const res = ks.map((kk, i) => Math.abs(ts[i]! - (line.b + line.a * kk)));
  const cut = [...res].sort((a, b) => a - b)[Math.floor(res.length * 0.8)]!;
  const keep = ks.map((_, i) => i).filter((i) => res[i]! <= cut);
  line = fitLine(keep.map((i) => ks[i]!), keep.map((i) => ts[i]!));
  return { period: line.a, phase: line.b };
}

function fitLine(xs: number[], ys: number[]): { a: number; b: number } {
  const n = xs.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]!; sy += ys[i]!; sxx += xs[i]! * xs[i]!; sxy += xs[i]! * ys[i]!; }
  const a = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
  return { a, b: (sy - a * sx) / n };
}

/** Least-squares constant grid through beat times (index -> time). */
export function fitGrid(times: number[]): { period: number; offset: number; residual: number } {
  const n = times.length;
  if (n < 2) return { period: 0.5, offset: times[0] ?? 0, residual: 1 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += times[i]!; sxx += i * i; sxy += i * times[i]!; }
  const period = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const offset = (sy - period * sx) / n;
  let r = 0;
  for (let i = 0; i < n; i++) r += Math.pow(times[i]! - (offset + period * i), 2);
  return { period, offset, residual: Math.sqrt(r / n) / Math.max(1e-6, period) };
}

/**
 * Choose which of every `beatsPerBar` beats is the downbeat: the phase whose beats carry the
 * most low-frequency onset energy (plus a little overall energy).
 */
export function findDownbeat(beatTimes: number[], lowEnv: Float32Array, env: Float32Array, rate: number, beatsPerBar = 4): { phase: number; confidence: number } {
  if (beatTimes.length < beatsPerBar * 2) return { phase: 0, confidence: 0 };
  const acc = new Float64Array(beatsPerBar);
  const win = Math.max(1, Math.round(rate * 0.04));
  beatTimes.forEach((t, i) => {
    const c = Math.round(t * rate);
    let v = 0;
    for (let k = c - win; k <= c + win; k++) if (k >= 0 && k < env.length) v = Math.max(v, lowEnv[k]! + 0.25 * env[k]!);
    acc[i % beatsPerBar] = acc[i % beatsPerBar]! + v;
  });
  let best = 0;
  for (let p = 1; p < beatsPerBar; p++) if (acc[p]! > acc[best]!) best = p;
  const sorted = Array.from(acc).sort((a, b) => b - a);
  const confidence = sorted[0]! > 0 ? Math.min(1, (sorted[0]! - sorted[1]!) / sorted[0]! * 3) : 0;
  return { phase: best, confidence };
}

/** Mean of env at grid points phase + k * period (linear interpolation). */
function combScore(env: Float32Array, period: number, phase: number): number {
  // the best frame within +-1 of each grid point (frames are 23 ms, beats fall between them)
  let s = 0, c = 0;
  for (let x = phase; x < env.length - 1; x += period) {
    const i = Math.round(x);
    s += Math.max(env[i - 1] ?? 0, env[i]!, env[i + 1] ?? 0);
    c++;
  }
  return c ? s / c : 0;
}

/** Best constant grid near a period (frames): period within +-2 percent, any phase. */
export function refineGrid(env: Float32Array, period0: number): { period: number; phase: number; score: number } {
  let best = { period: period0, phase: 0, score: -1 };
  for (let k = -60; k <= 60; k++) {
    const p = period0 * (1 + k / 3000);
    for (let ph = 0; ph < p; ph += 0.25) {
      const sc = combScore(env, p, ph);
      if (sc > best.score) best = { period: p, phase: ph, score: sc };
    }
  }
  return best;
}

export function estimateTempo(flux: Float32Array, lowFlux: Float32Array, rate: number, duration: number): TempoEstimate {
  // Beats follow all onsets plus extra weight on low ones: kicks mark the beat more reliably
  // than hats or an off-beat bassline.
  const full = onsetEnvelope(flux, rate);
  const lowEnv = onsetEnvelope(lowFlux, rate, LOW_FLUX_FLOOR);
  const env = new Float32Array(full.length);
  for (let i = 0; i < env.length; i++) env[i] = 0.5 * full[i]! + lowEnv[i]!;
  const candidates = tempoCandidates(env, rate);
  const empty: TempoEstimate = { bpm: 120, confidence: 0, beats: [], downbeat: 0, downbeatConfidence: 0, steady: false, gridOffset: 0, candidates };
  if (!candidates.length) return empty;
  const bpm0 = candidates[0]!.bpm;
  const frames = trackBeats(env, rate, bpm0);
  let beats = frames.map((f) => f / rate);
  // periodicity confidence: share of envelope energy at the beats vs elsewhere
  let on = 0, all = 0;
  for (let i = 0; i < env.length; i++) all += env[i]!;
  for (const f of frames) for (let k = f - 1; k <= f + 1; k++) if (k >= 0 && k < env.length) on += env[k]!;
  const expectedShare = (frames.length * 3) / Math.max(1, env.length);
  const share = all > 0 ? on / all : 0;
  // ...and how strongly the envelope repeats at the beat period (normalised autocorrelation):
  // noise-like envelopes from drones and textures can still put beats on their small peaks.
  const periodicity = Math.max(0, Math.min(1, candidates[0]!.ac / 0.3));
  // ...and whether the beats land on real onsets at all (the envelope has an absolute floor).
  let dpMean = 0;
  for (const f of frames) dpMean += env[f]! / Math.max(1, frames.length);
  const presence = Math.max(0, Math.min(1, dpMean / 0.2));
  const confidence = Math.max(0, Math.min(1, ((share - expectedShare) / Math.max(1e-6, 1 - expectedShare)) * 1.6)) * periodicity * presence;
  // A constant grid that scores nearly as well as the free beat track means a steady tempo.
  const grid = refineGrid(env, (60 / bpm0) * rate);
  const steady = confidence > 0.3 && frames.length > 8 && grid.score >= 0.8 * dpMean;
  let bpm = bpm0;
  if (steady) {
    const fit = fitToPeaks(env, grid.period, grid.phase);
    const period = fit.period / rate;
    bpm = 60 / period;
    beats = [];
    let first = fit.phase / rate;
    first -= Math.floor(first / period) * period;
    for (let t = first; t < duration; t += period) beats.push(t);
  }
  const db = findDownbeat(beats, lowEnv, env, rate);
  const gridOffset = beats[db.phase] ?? 0;
  return {
    bpm: Math.round(bpm * 100) / 100,
    confidence,
    beats,
    downbeat: db.phase,
    downbeatConfidence: db.confidence,
    steady,
    gridOffset,
    candidates: candidates.map((c) => ({ bpm: Math.round(c.bpm * 100) / 100, score: c.score })),
  };
}
