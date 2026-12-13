/**
 * The tempo map: how CUTR turns time into beats and bars and back.
 *
 * Three modes, because not all music has a steady grid:
 *   grid      constant tempo from a BPM and the time of the first downbeat (uses Core's TimeMap)
 *   detected  the tracked beat times from the analysis (for drifting, live-played tempo)
 *   free      no grid at all: cuts follow onsets and phrases instead of bars
 *
 * Beat 0 is the first downbeat in every mode; beats before it are negative.
 */
import { TimeMap, constantTempo } from '@slopfactory/core/events';

export type TempoMode = 'grid' | 'detected' | 'free';

export interface TempoMapData {
  mode: TempoMode;
  bpm: number;
  /** seconds: the first downbeat (grid mode; also used as a fallback in the other modes) */
  offset: number;
  beatsPerBar: number;
  /** detected mode: beat times in seconds (sorted) */
  beats?: number[];
  /** detected mode: index into beats of the first downbeat */
  downbeat?: number;
}

const PPQ = 960;

export class Tempo {
  readonly data: TempoMapData;
  private map: TimeMap;
  private beats: number[];
  private zero: number;

  constructor(data: TempoMapData) {
    this.data = { ...data, bpm: data.bpm > 0 ? data.bpm : 120, beatsPerBar: Math.max(1, Math.round(data.beatsPerBar || 4)) };
    this.map = new TimeMap(constantTempo(this.data.bpm, PPQ));
    this.beats = data.mode === 'detected' && data.beats && data.beats.length >= 2 ? data.beats : [];
    this.zero = Math.min(Math.max(0, data.downbeat ?? 0), Math.max(0, this.beats.length - 1));
  }

  get free(): boolean {
    return this.data.mode === 'free';
  }
  get beatsPerBar(): number {
    return this.data.beatsPerBar;
  }
  /** Seconds per beat (the average in detected mode). */
  get period(): number {
    const b = this.beats;
    if (b.length >= 2) return (b[b.length - 1]! - b[0]!) / (b.length - 1);
    return 60 / this.data.bpm;
  }

  /** Time in seconds of a (fractional) beat number. */
  beatTime(beat: number): number {
    const b = this.beats;
    if (!b.length) {
      const ticks = beat * PPQ;
      return ticks >= 0 ? this.data.offset + this.map.seconds(ticks) : this.data.offset + (beat * 60) / this.data.bpm;
    }
    const x = beat + this.zero;
    if (x <= 0) return b[0]! + x * (b[1]! - b[0]!);
    const n = b.length - 1;
    if (x >= n) return b[n]! + (x - n) * (b[n]! - b[n - 1]!);
    const i = Math.floor(x);
    return b[i]! + (x - i) * (b[i + 1]! - b[i]!);
  }

  /** Fractional beat number at a time. */
  beatAt(t: number): number {
    const b = this.beats;
    if (!b.length) {
      const dt = t - this.data.offset;
      return dt >= 0 ? this.map.tick(dt) / PPQ : (dt * this.data.bpm) / 60;
    }
    const n = b.length - 1;
    if (t <= b[0]!) return (t - b[0]!) / (b[1]! - b[0]!) - this.zero;
    if (t >= b[n]!) return n + (t - b[n]!) / (b[n]! - b[n - 1]!) - this.zero;
    let lo = 0, hi = n;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (b[m]! <= t) lo = m;
      else hi = m;
    }
    return lo + (t - b[lo]!) / (b[lo + 1]! - b[lo]!) - this.zero;
  }

  barAt(t: number): number {
    return this.beatAt(t) / this.data.beatsPerBar;
  }
  barTime(bar: number): number {
    return this.beatTime(bar * this.data.beatsPerBar);
  }

  /** Phase within the current beat, 0..1. */
  beatPhase(t: number): number {
    const b = this.beatAt(t);
    return b - Math.floor(b);
  }

  /** Grid times (every `step` beats) in [t0, t1). */
  gridIn(t0: number, t1: number, step = 1): number[] {
    const out: number[] = [];
    let k = Math.ceil(this.beatAt(t0) / step - 1e-9);
    for (let guard = 0; guard < 100000; guard++, k++) {
      const t = this.beatTime(k * step);
      if (t >= t1 - 1e-9) break;
      if (t >= t0 - 1e-9) out.push(t);
    }
    return out;
  }

  beatsIn(t0: number, t1: number): number[] {
    return this.gridIn(t0, t1, 1);
  }
  barsIn(t0: number, t1: number): number[] {
    return this.gridIn(t0, t1, this.data.beatsPerBar);
  }

  /** Nearest grid time to t at a division in beats (1 = beat, 0.5 = eighth, 4 = bar). */
  snap(t: number, step = 1): number {
    if (this.free) return t;
    return this.beatTime(Math.round(this.beatAt(t) / step) * step);
  }

  bpmAt(t: number): number {
    if (!this.beats.length) return this.data.bpm;
    const b = this.beatAt(t);
    const d = this.beatTime(Math.floor(b) + 1) - this.beatTime(Math.floor(b));
    return d > 0 ? 60 / d : this.data.bpm;
  }
}

/** Shift the downbeat by whole beats (the "move downbeat" command). */
export function shiftDownbeat(d: TempoMapData, beats: number): TempoMapData {
  if (d.mode === 'detected' && d.beats?.length) {
    const n = d.beats.length;
    const db = (((d.downbeat ?? 0) + beats) % d.beatsPerBar + d.beatsPerBar) % d.beatsPerBar;
    return { ...d, downbeat: Math.min(n - 1, db) };
  }
  return { ...d, offset: d.offset + (beats * 60) / d.bpm };
}

/** Tap tempo: BPM from tap times (median interval, outliers ignored). Null below 3 taps. */
export function tapTempo(taps: number[]): number | null {
  if (taps.length < 3) return null;
  const iv = taps.slice(1).map((t, i) => t - taps[i]!).filter((d) => d > 0.2 && d < 2);
  if (iv.length < 2) return null;
  iv.sort((a, b) => a - b);
  const med = iv[Math.floor(iv.length / 2)]!;
  return Math.round((60 / med) * 10) / 10;
}
