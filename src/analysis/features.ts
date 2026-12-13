/**
 * Frame features from a mono signal: short-time Fourier analysis at about 22 kHz, 2048-point
 * frames (93 ms), 512-sample hop (23 ms, 43 frames a second).
 */
import { FFT, hann } from './fft';

export const FRAME = 2048;
export const HOP = 512;
export const TARGET_RATE = 22050;
export const FLUX_SHIFT = 1;

export interface RawFeatures {
  sampleRate: number;
  rate: number;
  n: number;
  rms: Float32Array;
  bass: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  centroid: Float32Array;
  flux: Float32Array;
  lowFlux: Float32Array;
  highFlux: Float32Array;
  /** 12 per frame */
  chroma: Float32Array;
  /** 8 log-band energies (dB-ish) per frame */
  timbre: Float32Array;
}

export const TIMBRE_BANDS = 8;

/** Mix to mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  const n = channels[0]?.length ?? 0;
  if (channels.length === 1) return channels[0]!;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] = out[i]! + ch[i]! / channels.length;
  return out;
}

/** Reduce the sample rate by an integer factor with a simple box low-pass (enough for analysis). */
export function decimate(x: Float32Array, sr: number): { data: Float32Array; sampleRate: number } {
  const factor = Math.max(1, Math.floor(sr / TARGET_RATE));
  if (factor === 1) return { data: x, sampleRate: sr };
  const n = Math.floor(x.length / factor);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const o = i * factor;
    for (let k = 0; k < factor; k++) s += x[o + k]!;
    out[i] = s / factor;
  }
  return { data: out, sampleRate: sr / factor };
}

export function computeFeatures(mono: Float32Array, inputRate: number, progress?: (f: number) => void): RawFeatures {
  const { data: x, sampleRate: sr } = decimate(mono, inputRate);
  // frames are centred on f * HOP (zero padded at both ends) so frame f describes time f / rate
  const n = Math.max(1, Math.ceil(x.length / HOP));
  const fft = new FFT(FRAME);
  const win = hann(FRAME);
  const frame = new Float64Array(FRAME);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  const mag = new Float64Array(FRAME / 2 + 1);
  const prevLog = new Float64Array(FRAME / 2 + 1);
  const binHz = sr / FRAME;
  const bin = (hz: number) => Math.max(1, Math.min(FRAME / 2, Math.round(hz / binHz)));
  const bassA = bin(30), bassB = bin(150);
  const midA = bin(150), midB = bin(2000);
  const highA = bin(4000), highB = bin(Math.min(11000, sr / 2 - binHz));
  const lowFluxB = bin(200);
  const highFluxA = bin(5000);
  // chroma: bins from 60 Hz to 5 kHz mapped to pitch classes
  const chromaA = bin(60), chromaB = bin(5000);
  const pc = new Int8Array(FRAME / 2 + 1).fill(-1);
  for (let k = chromaA; k <= chromaB; k++) {
    const midi = 69 + 12 * Math.log2((k * binHz) / 440);
    pc[k] = ((Math.round(midi) % 12) + 12) % 12;
  }
  // timbre: 8 log-spaced bands 40 Hz .. 10 kHz
  const edges: number[] = [];
  for (let b = 0; b <= TIMBRE_BANDS; b++) edges.push(bin(40 * Math.pow(10000 / 40, b / TIMBRE_BANDS)));

  const out: RawFeatures = {
    sampleRate: sr,
    rate: sr / HOP,
    n,
    rms: new Float32Array(n),
    bass: new Float32Array(n),
    mid: new Float32Array(n),
    high: new Float32Array(n),
    centroid: new Float32Array(n),
    flux: new Float32Array(n),
    lowFlux: new Float32Array(n),
    highFlux: new Float32Array(n),
    chroma: new Float32Array(n * 12),
    timbre: new Float32Array(n * TIMBRE_BANDS),
  };
  for (let f = 0; f < n; f++) {
    const o = f * HOP - FRAME / 2;
    let sq = 0;
    for (let i = 0; i < FRAME; i++) {
      const v = x[o + i] ?? 0;
      frame[i] = v * win[i]!;
      if (i >= (FRAME - HOP) / 2 && i < (FRAME + HOP) / 2) sq += v * v;
    }
    out.rms[f] = Math.sqrt(sq / HOP);
    fft.magnitudes(frame, mag, re, im);
    let b = 0, m = 0, h = 0, num = 0, den = 0, fl = 0, lf = 0, hf = 0;
    for (let k = 1; k <= FRAME / 2; k++) {
      const a = mag[k]!;
      const p = a * a;
      if (k >= bassA && k <= bassB) b += p;
      if (k >= midA && k <= midB) m += p;
      if (k >= highA && k <= highB) h += p;
      num += k * binHz * a;
      den += a;
      const lg = Math.log1p(100 * a);
      const d = lg - prevLog[k]!;
      prevLog[k] = lg;
      if (d > 0) {
        fl += d;
        if (k <= lowFluxB) lf += d;
        if (k >= highFluxA) hf += d;
      }
      const c = pc[k]!;
      if (c >= 0) out.chroma[f * 12 + c] = out.chroma[f * 12 + c]! + a;
    }
    for (let t = 0; t < TIMBRE_BANDS; t++) {
      let e = 0;
      for (let k = edges[t]!; k < edges[t + 1]!; k++) e += mag[k]! * mag[k]!;
      out.timbre[f * TIMBRE_BANDS + t] = Math.log10(1e-9 + e);
    }
    out.bass[f] = Math.sqrt(b);
    out.mid[f] = Math.sqrt(m);
    out.high[f] = Math.sqrt(h);
    out.centroid[f] = den > 1e-9 ? num / den / (sr / 2) : 0;
    // Log flux peaks as an onset enters the leading half of the window, ahead of the frame
    // centre, so flux is stored FLUX_SHIFT frames later to line up with the sound (measured on
    // the synthetic fixture: about one hop early without the shift).
    const g = f + FLUX_SHIFT;
    if (f > 0 && g < n) {
      out.flux[g] = fl;
      out.lowFlux[g] = lf;
      out.highFlux[g] = hf;
    }
    if (progress && (f & 1023) === 0) progress(f / n);
  }
  return out;
}

/** Scale so the 98th percentile is 1 (clamped at 1.5). Silence stays 0. */
export function normalise(a: Float32Array, pct = 0.98): Float32Array {
  const sorted = Float32Array.from(a).sort();
  const ref = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pct))] ?? 0;
  const out = new Float32Array(a.length);
  if (ref <= 1e-12) return out;
  for (let i = 0; i < a.length; i++) out[i] = Math.min(1.5, a[i]! / ref);
  return out;
}

/** One-pole smoothing forwards then backwards (zero phase), time constant in frames. */
export function smooth(a: Float32Array, frames: number): Float32Array {
  const k = 1 / Math.max(1, frames);
  const out = Float32Array.from(a);
  let s = out[0] ?? 0;
  for (let i = 0; i < out.length; i++) out[i] = s += (out[i]! - s) * k;
  s = out[out.length - 1] ?? 0;
  for (let i = out.length - 1; i >= 0; i--) out[i] = s += (out[i]! - s) * k;
  return out;
}
