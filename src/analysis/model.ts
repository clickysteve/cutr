/**
 * The song analysis model: what CUTR knows about the music, at three scales.
 *
 *   macro  sections, energy arc, builds, drops, silence
 *   meso   bars and phrases (from the tempo map, see src/timing/tempo.ts)
 *   micro  beats, onsets and per-frame features (energy, bands, brightness, flux)
 *
 * Everything here is an estimate from conventional DSP. Section kinds come with a confidence;
 * below the threshold they are shown as neutral letters (A, B, C ...). The analysis is derived
 * data: it is cached by song hash and never stored in the project file; the editable parts
 * (tempo, sections) are.
 */

export const ANALYSIS_VERSION = 3;

export type SectionKind = 'intro' | 'verse' | 'chorus' | 'instrumental' | 'breakdown' | 'build' | 'drop' | 'bridge' | 'outro' | 'section';

export const SECTION_KINDS: SectionKind[] = ['intro', 'verse', 'chorus', 'instrumental', 'breakdown', 'build', 'drop', 'bridge', 'outro', 'section'];

export interface DetectedSection {
  start: number;
  end: number;
  /** repetition group: A, B, C ... (sections that sound alike share a letter) */
  group: string;
  kind: SectionKind;
  /** 0..1 how sure the semantic kind is */
  confidence: number;
  /** mean loudness 0..1 relative to the song */
  energy: number;
}

export interface Onset {
  time: number;
  /** 0..1 */
  strength: number;
  /** 0..1: how much of it is low frequency (kick-like) */
  low: number;
  /** 0..1: how much of it is high frequency (hat-like) */
  high: number;
}

/** Per-frame features, all normalised 0..1 over the song (98th percentile = 1). */
export interface FeatureTrack {
  /** frames per second */
  rate: number;
  rms: Float32Array;
  bass: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  /** spectral centroid (brightness) */
  centroid: Float32Array;
  /** spectral flux (onset strength) */
  flux: Float32Array;
  /** slowly smoothed loudness (about one bar) */
  loudness: Float32Array;
  /** onsets per second, smoothed: musical density */
  density: Float32Array;
}

export interface TempoEstimate {
  bpm: number;
  /** 0..1 how periodic the music is (low: free time, ambient) */
  confidence: number;
  /** detected beat times in seconds */
  beats: number[];
  /** index into beats of the first downbeat (estimate) */
  downbeat: number;
  downbeatConfidence: number;
  /** a constant-tempo grid fits the beats well (beat interval stddev small) */
  steady: boolean;
  /** time of the first downbeat of the best constant grid */
  gridOffset: number;
  candidates: { bpm: number; score: number }[];
}

export interface Region {
  start: number;
  end: number;
}

export interface SongAnalysis {
  version: number;
  duration: number;
  sampleRate: number;
  features: FeatureTrack;
  onsets: Onset[];
  tempo: TempoEstimate;
  sections: DetectedSection[];
  silence: Region[];
  /** rising energy leading into a louder passage */
  builds: Region[];
  /** sudden energy arrivals (time and size 0..1) */
  drops: { time: number; size: number }[];
  /** sudden energy departures (breakdowns) */
  dips: { time: number; size: number }[];
  /** overall dynamic range used, 0..1 (flat mastering -> small) */
  dynamics: number;
}

/** Interpolated read of a feature at time t. */
export function featureAt(track: FeatureTrack, name: keyof Omit<FeatureTrack, 'rate'>, t: number): number {
  const a = track[name];
  const x = t * track.rate;
  if (!(x > 0)) return a[0] ?? 0;
  const i = Math.floor(x);
  if (i >= a.length - 1) return a[a.length - 1] ?? 0;
  const f = x - i;
  return a[i]! * (1 - f) + a[i + 1]! * f;
}

/** Mean of a feature over [t0, t1). */
export function featureMean(track: FeatureTrack, name: keyof Omit<FeatureTrack, 'rate'>, t0: number, t1: number): number {
  const a = track[name];
  const i0 = Math.max(0, Math.floor(t0 * track.rate));
  const i1 = Math.min(a.length, Math.max(i0 + 1, Math.ceil(t1 * track.rate)));
  let s = 0;
  for (let i = i0; i < i1; i++) s += a[i]!;
  return i1 > i0 ? s / (i1 - i0) : 0;
}

/** Strongest onset within [t0, t1], or null. */
export function strongestOnset(onsets: Onset[], t0: number, t1: number): Onset | null {
  let best: Onset | null = null;
  for (const o of onsets) {
    if (o.time < t0) continue;
    if (o.time > t1) break;
    if (!best || o.strength > best.strength) best = o;
  }
  return best;
}
