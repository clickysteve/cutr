/**
 * A deterministic synthetic song for tests and for the built-in demo. It is original material
 * (drum machine, bass and chords generated from code) so it carries no copyright.
 *
 * No imports: Node can load this file directly (type stripping) to write a WAV fixture.
 */

export interface FixtureSection {
  kind: 'intro' | 'verse' | 'chorus' | 'breakdown' | 'outro';
  bars: number;
}

export interface FixtureOptions {
  sampleRate?: number;
  bpm?: number;
  seed?: number;
  /** scale every section's bar count (0.5 = half length) */
  scale?: number;
  sections?: FixtureSection[];
  /** samples of silence before the first downbeat */
  leadIn?: number;
}

export interface Fixture {
  sampleRate: number;
  channels: Float32Array[];
  bpm: number;
  duration: number;
  /** time of every beat */
  beats: number[];
  /** time of every downbeat */
  downbeats: number[];
  sections: { kind: FixtureSection['kind']; start: number; end: number }[];
}

export const DEFAULT_SECTIONS: FixtureSection[] = [
  { kind: 'intro', bars: 8 },
  { kind: 'verse', bars: 16 },
  { kind: 'chorus', bars: 16 },
  { kind: 'breakdown', bars: 8 },
  { kind: 'chorus', bars: 16 },
  { kind: 'outro', bars: 8 },
];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// chord roots and qualities (semitones above root) per bar of a four-bar loop
const VERSE = [[57, [0, 3, 7]], [53, [0, 4, 7]], [48, [0, 4, 7]], [55, [0, 4, 7]]] as const; // Am F C G
const CHORUS = [[50, [0, 3, 7]], [58, [0, 4, 7]], [53, [0, 4, 7]], [52, [0, 4, 7, 10]]] as const; // Dm Bb F E7

export function renderFixture(opts: FixtureOptions = {}): Fixture {
  const sr = opts.sampleRate ?? 22050;
  const bpm = opts.bpm ?? 120;
  const scale = opts.scale ?? 1;
  const rand = rng(opts.seed ?? 1);
  const secs = (opts.sections ?? DEFAULT_SECTIONS).map((s) => ({ kind: s.kind, bars: Math.max(1, Math.round(s.bars * scale)) }));
  const beat = 60 / bpm;
  const bar = beat * 4;
  const lead = opts.leadIn ?? 0;
  const totalBars = secs.reduce((a, s) => a + s.bars, 0);
  const n = lead + Math.ceil(totalBars * bar * sr) + Math.round(sr * 0.5);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const t0 = lead / sr;
  const beats: number[] = [];
  const downbeats: number[] = [];
  const sections: Fixture['sections'] = [];

  const add = (i: number, v: number, pan = 0) => {
    if (i < 0 || i >= n) return;
    L[i] = L[i]! + v * Math.min(1, 1 - pan);
    R[i] = R[i]! + v * Math.min(1, 1 + pan);
  };
  const kick = (at: number, amp: number) => {
    const s = Math.round(at * sr), len = Math.round(sr * 0.3);
    let ph = 0;
    for (let k = 0; k < len; k++) {
      const t = k / sr;
      const f = 45 + 110 * Math.exp(-t * 30);
      ph += (2 * Math.PI * f) / sr;
      add(s + k, Math.sin(ph) * Math.exp(-t * 9) * amp);
    }
  };
  const snare = (at: number, amp: number) => {
    const s = Math.round(at * sr), len = Math.round(sr * 0.18);
    for (let k = 0; k < len; k++) {
      const t = k / sr;
      add(s + k, ((rand() * 2 - 1) * 0.8 + Math.sin(2 * Math.PI * 190 * t) * 0.5) * Math.exp(-t * 22) * amp, 0.1);
    }
  };
  const hat = (at: number, amp: number) => {
    const s = Math.round(at * sr), len = Math.round(sr * 0.04);
    let prev = 0;
    for (let k = 0; k < len; k++) {
      const x = rand() * 2 - 1;
      add(s + k, (x - prev) * Math.exp(-(k / sr) * 90) * amp, -0.3);
      prev = x;
    }
  };
  const tone = (at: number, dur: number, hz: number, amp: number, shape: 'sine' | 'saw' | 'square', attack = 0.01, pan = 0) => {
    const s = Math.round(at * sr), len = Math.round(dur * sr);
    for (let k = 0; k < len; k++) {
      const t = k / sr;
      const ph = (t * hz) % 1;
      let v = shape === 'sine' ? Math.sin(2 * Math.PI * ph) : shape === 'saw' ? 2 * ph - 1 : ph < 0.5 ? 1 : -1;
      if (shape !== 'sine') v = 0.6 * v + 0.4 * Math.sin(2 * Math.PI * ph); // soften
      const env = Math.min(1, t / attack) * Math.min(1, (dur - t) / 0.03);
      add(s + k, v * env * amp, pan);
    }
  };

  let barIndex = 0;
  for (const sec of secs) {
    const start = t0 + barIndex * bar;
    sections.push({ kind: sec.kind, start, end: start + sec.bars * bar });
    for (let b = 0; b < sec.bars; b++, barIndex++) {
      const tb = t0 + barIndex * bar;
      downbeats.push(tb);
      for (let q = 0; q < 4; q++) beats.push(tb + q * beat);
      const chord = (sec.kind === 'chorus' ? CHORUS : VERSE)[b % 4]!;
      const root = chord[0];
      const fadeIn = sec.kind === 'intro' ? (b + 1) / sec.bars : 1;
      const fadeOut = sec.kind === 'outro' ? 1 - b / sec.bars : 1;
      const lvl = fadeIn * fadeOut;
      switch (sec.kind) {
        case 'intro':
        case 'outro':
          for (let e = 0; e < 8; e++) hat(tb + e * beat / 2, 0.12 * lvl);
          for (const iv of chord[1]) tone(tb, bar, midiHz(root + 12 + iv), 0.05 * lvl, 'sine', 0.3);
          if (b % 2 === 0) kick(tb, 0.35 * lvl);
          break;
        case 'verse':
          for (let q = 0; q < 4; q++) kick(tb + q * beat, 0.6);
          snare(tb + beat, 0.3);
          snare(tb + 3 * beat, 0.3);
          for (let e = 0; e < 8; e++) hat(tb + e * beat / 2, 0.1);
          for (let e = 0; e < 4; e++) tone(tb + e * beat + beat / 2, beat / 2, midiHz(root - 12), 0.2, 'saw');
          for (const iv of chord[1]) tone(tb, bar, midiHz(root + 12 + iv), 0.05, 'sine', 0.05);
          break;
        case 'chorus':
          for (let q = 0; q < 4; q++) kick(tb + q * beat, 0.8);
          snare(tb + beat, 0.5);
          snare(tb + 3 * beat, 0.5);
          for (let s = 0; s < 16; s++) hat(tb + s * beat / 4, s % 2 ? 0.1 : 0.18);
          for (let e = 0; e < 8; e++) tone(tb + e * beat / 2, beat / 2, midiHz(root - 12 + (e % 2 ? 12 : 0)), 0.22, 'saw');
          for (const iv of chord[1]) tone(tb, bar, midiHz(root + 12 + iv), 0.07, 'saw', 0.02, 0.2);
          for (let e = 0; e < 4; e++) tone(tb + e * beat, beat * 0.8, midiHz(root + 24 + chord[1][e % chord[1].length]!), 0.08, 'square', 0.005, -0.2);
          break;
        case 'breakdown':
          for (const iv of chord[1]) tone(tb, bar, midiHz(root + 12 + iv), 0.06, 'sine', 0.5);
          tone(tb, bar, midiHz(root), 0.05, 'sine', 0.5);
          if (b >= sec.bars - 2) for (let s = 0; s < 8; s++) snare(tb + s * beat / 2, 0.06 + 0.04 * s / 8); // riser roll
          break;
      }
    }
  }
  // soft clip
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]!), Math.abs(R[i]!));
  const g = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < n; i++) {
    L[i] = Math.tanh(L[i]! * g * 1.2) / Math.tanh(1.2);
    R[i] = Math.tanh(R[i]! * g * 1.2) / Math.tanh(1.2);
  }
  return { sampleRate: sr, channels: [L, R], bpm, duration: n / sr, beats, downbeats, sections };
}

/** 16-bit PCM WAV bytes for a fixture (for the demo song and the test fixture file). */
export function fixtureWav(f: Fixture): Uint8Array {
  const ch = f.channels.length, n = f.channels[0]!.length;
  const buf = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, f.sampleRate, true); v.setUint32(28, f.sampleRate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * ch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, f.channels[c]![i]!));
    v.setInt16(o, Math.round(s * 32767), true);
    o += 2;
  }
  return new Uint8Array(buf);
}
