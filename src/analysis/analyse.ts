/** The analysis pipeline: decoded PCM in, SongAnalysis out. Pure, runs in a Worker or in Node. */
import { ANALYSIS_VERSION, type FeatureTrack, type Region, type SongAnalysis } from './model';
import { computeFeatures, normalise, smooth, toMono } from './features';
import { estimateTempo, onsetEnvelope, pickOnsets } from './tempo';
import { analyseStructure } from './structure';

export interface AnalyseOptions {
  beatsPerBar?: number;
  progress?: (stage: string, fraction: number) => void;
}

export function analyse(channels: Float32Array[], sampleRate: number, opts: AnalyseOptions = {}): SongAnalysis {
  const progress = opts.progress ?? (() => {});
  const beatsPerBar = opts.beatsPerBar ?? 4;
  const mono = toMono(channels);
  const duration = mono.length / sampleRate;
  progress('spectrum', 0);
  const raw = computeFeatures(mono, sampleRate, (f) => progress('spectrum', f));
  const rate = raw.rate;

  // loudness: dB relative to the loud end of the song, 40 dB range, smoothed ~0.4 s
  const db = new Float32Array(raw.n);
  for (let i = 0; i < raw.n; i++) db[i] = 20 * Math.log10(raw.rms[i]! + 1e-9);
  const dbSorted = Float32Array.from(db).sort();
  const ref = dbSorted[Math.floor(raw.n * 0.98)] ?? 0;
  const loudRaw = new Float32Array(raw.n);
  for (let i = 0; i < raw.n; i++) loudRaw[i] = Math.max(0, Math.min(1, (db[i]! - (ref - 40)) / 40));
  const loudness = smooth(loudRaw, rate * 0.4);

  progress('onsets', 0);
  const env = onsetEnvelope(raw.flux, rate);
  const onsets = pickOnsets(env, raw.lowFlux, raw.highFlux, rate);
  const densRaw = new Float32Array(raw.n);
  for (const o of onsets) {
    const i = Math.round(o.time * rate);
    if (i < raw.n) densRaw[i] = densRaw[i]! + 1;
  }
  // onsets per second over ~1 s, mapped so 8/s = 1
  const dens = smooth(densRaw, rate * 0.5);
  for (let i = 0; i < raw.n; i++) dens[i] = Math.min(1, (dens[i]! * rate) / 8);

  const features: FeatureTrack = {
    rate,
    rms: normalise(raw.rms),
    bass: normalise(raw.bass),
    mid: normalise(raw.mid),
    high: normalise(raw.high),
    centroid: normalise(raw.centroid),
    flux: env,
    loudness,
    density: dens,
  };

  progress('tempo', 0);
  const tempo = estimateTempo(raw.flux, raw.lowFlux, rate, duration);

  progress('structure', 0);
  const silence = findSilence(db, rate, -50, 0.5);
  const ls = Float32Array.from(loudness).sort();
  const spread = (ls[Math.floor(ls.length * 0.95)] ?? 0) - (ls[Math.floor(ls.length * 0.1)] ?? 0);
  const { drops, dips } = energyEvents(loudness, rate, Math.max(0.07, spread * 0.3));
  const builds = findBuilds(loudness, features.high, dens, rate, drops);
  const bars: number[] = [];
  if (tempo.confidence > 0.15 && tempo.beats.length >= beatsPerBar * 4) {
    for (let i = tempo.downbeat; i < tempo.beats.length; i += beatsPerBar) bars.push(tempo.beats[i]!);
  }
  const sections = analyseStructure({ duration, rate, chroma: raw.chroma, timbre: raw.timbre, loudness, bars, drops, dips });
  const dynamics = Math.min(1, Math.max(0, spread) * 1.4);
  progress('done', 1);
  return { version: ANALYSIS_VERSION, duration, sampleRate, features, onsets, tempo, sections, silence, builds, drops, dips, dynamics };
}

export function findSilence(db: Float32Array, rate: number, thresholdDb: number, minSeconds: number): Region[] {
  const out: Region[] = [];
  let start = -1;
  for (let i = 0; i <= db.length; i++) {
    const quiet = i < db.length && db[i]! < thresholdDb;
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      if ((i - start) / rate >= minSeconds) out.push({ start: start / rate, end: i / rate });
      start = -1;
    }
  }
  return out;
}

/** Sudden loudness arrivals (drops) and departures (dips): next 1 s vs previous 2 s. */
export function energyEvents(loud: Float32Array, rate: number, threshold = 0.1): { drops: { time: number; size: number }[]; dips: { time: number; size: number }[] } {
  const n = loud.length;
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i]! + loud[i]!;
  const mean = (a: number, b: number) => {
    a = Math.max(0, a); b = Math.min(n, b);
    return b > a ? (ps[b]! - ps[a]!) / (b - a) : 0;
  };
  const a = Math.round(rate), b = Math.round(rate * 2);
  const d = new Float32Array(n);
  for (let i = b; i < n - a; i++) d[i] = mean(i, i + a) - mean(i - b, i);
  const pick = (sign: 1 | -1) => {
    const out: { time: number; size: number }[] = [];
    const gap = Math.round(rate * 4);
    let last = -gap;
    for (let i = 1; i < n - 1; i++) {
      const v = d[i]! * sign;
      if (v < threshold || v < d[i - 1]! * sign || v < d[i + 1]! * sign) continue;
      if (i - last < gap) {
        const prev = out[out.length - 1];
        if (prev && v > prev.size) { prev.time = i / rate; prev.size = Math.min(1, v); last = i; }
        continue;
      }
      // refine to the steepest rise/fall nearby (the actual hit)
      let best = i, bv = -Infinity;
      for (let k = Math.max(1, i - Math.round(rate * 0.6)); k < Math.min(n, i + Math.round(rate * 0.6)); k++) {
        const s = (loud[k]! - loud[k - 1]!) * sign;
        if (s > bv) { bv = s; best = k; }
      }
      out.push({ time: best / rate, size: Math.min(1, v) });
      last = i;
    }
    return out;
  };
  return { drops: pick(1), dips: pick(-1) };
}

/** Rising tension (loudness, highs, density) over the 4 to 16 s before each drop. */
export function findBuilds(loud: Float32Array, high: Float32Array, dens: Float32Array, rate: number, drops: { time: number }[]): Region[] {
  const out: Region[] = [];
  const tension = (i: number) => 0.5 * loud[i]! + 0.3 * Math.min(1, high[i]!) + 0.2 * dens[i]!;
  for (const d of drops) {
    const end = Math.round(d.time * rate) - 1;
    if (end < rate * 4) continue;
    let start = end;
    // walk back while tension keeps falling as we go back (it was rising towards the drop)
    const step = Math.round(rate * 0.5);
    let cur = tension(end);
    for (let i = end - step; i > Math.max(0, end - rate * 16); i -= step) {
      const t = tension(i);
      if (t > cur + 0.02) break;
      cur = Math.min(cur, t);
      start = i;
    }
    const rise = tension(end) - tension(start);
    if ((end - start) / rate >= 3 && rise > 0.12) out.push({ start: start / rate, end: d.time });
  }
  return out;
}
