import { describe, expect, it } from 'vitest';
import { renderFixture } from '../src/analysis/fixture';
import { analyse } from '../src/analysis/analyse';
import { FFT } from '../src/analysis/fft';
import { fitGrid } from '../src/analysis/tempo';
import { sectionLabel } from '../src/analysis/structure';

const fx = renderFixture({ scale: 0.5, leadIn: 22050 });
const an = analyse(fx.channels, fx.sampleRate);

describe('fft', () => {
  it('finds a pure tone in the right bin', () => {
    const fft = new FFT(1024);
    const re = new Float64Array(1024), im = new Float64Array(1024);
    for (let i = 0; i < 1024; i++) re[i] = Math.sin((2 * Math.PI * 64 * i) / 1024);
    fft.transform(re, im);
    let best = 0;
    for (let k = 1; k < 512; k++) if (Math.hypot(re[k]!, im[k]!) > Math.hypot(re[best]!, im[best]!)) best = k;
    expect(best).toBe(64);
  });
});

describe('analysis of the synthetic song', () => {
  it('measures duration', () => {
    expect(an.duration).toBeCloseTo(fx.duration, 2);
  });
  it('finds the tempo', () => {
    expect(an.tempo.bpm).toBeGreaterThan(119);
    expect(an.tempo.bpm).toBeLessThan(121);
    expect(an.tempo.steady).toBe(true);
  });
  it('places beats on the true beats', () => {
    // every true beat in the drum sections has a detected beat within 30 ms
    const drums = fx.sections.filter((s) => s.kind === 'verse' || s.kind === 'chorus');
    let checked = 0, hit = 0;
    for (const b of fx.beats) {
      if (!drums.some((s) => b >= s.start && b < s.end)) continue;
      checked++;
      if (an.tempo.beats.some((d) => Math.abs(d - b) < 0.03)) hit++;
    }
    expect(hit / checked).toBeGreaterThan(0.95);
  });
  it('finds the downbeat', () => {
    const first = an.tempo.beats[an.tempo.downbeat]!;
    const nearest = Math.min(...fx.downbeats.map((d) => Math.abs(d - first)));
    expect(nearest).toBeLessThan(0.03);
  });
  it('finds section boundaries near the true ones', () => {
    const truth = fx.sections.slice(1).map((s) => s.start);
    const found = an.sections.slice(1).map((s) => s.start);
    for (const t of truth) expect(Math.min(...found.map((f) => Math.abs(f - t)))).toBeLessThan(0.6);
  });
  it('groups the two choruses together and labels the energetic repeat as chorus', () => {
    const at = (t: number) => an.sections.find((s) => t >= s.start && t < s.end)!;
    const choruses = fx.sections.filter((s) => s.kind === 'chorus').map((s) => at(s.start + 1));
    expect(choruses[0]!.group).toBe(choruses[1]!.group);
    expect(choruses[0]!.kind).toBe('chorus');
    const breakdown = at(fx.sections.find((s) => s.kind === 'breakdown')!.start + 1);
    expect(breakdown.kind).toBe('breakdown');
    expect(sectionLabel(breakdown)).toBe('BREAKDOWN');
  });
  it('detects the drop after the breakdown and the lead-in silence', () => {
    const second = fx.sections.filter((s) => s.kind === 'chorus')[1]!.start;
    expect(an.drops.some((d) => Math.abs(d.time - second) < 0.5)).toBe(true);
    expect(an.silence[0]?.start).toBe(0);
  });
  it('keeps features in range', () => {
    for (const k of ['rms', 'bass', 'mid', 'high', 'centroid', 'loudness', 'density'] as const) {
      const a = an.features[k];
      expect(a.length).toBeGreaterThan(100);
      for (const v of a) expect(v >= 0 && v <= 1.5 && Number.isFinite(v)).toBe(true);
    }
  });
  it('is deterministic', () => {
    const again = analyse(fx.channels, fx.sampleRate);
    expect(again.tempo).toEqual(an.tempo);
    expect(again.sections).toEqual(an.sections);
  });
});

describe('free time', () => {
  it('reports low tempo confidence for a beatless drone', () => {
    const sr = 22050, n = sr * 30;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 110 * i) / sr) * (0.6 + 0.4 * Math.sin((2 * Math.PI * 0.07 * i) / sr));
    const a = analyse([x], sr);
    expect(a.tempo.confidence).toBeLessThan(0.3);
    expect(a.sections.length).toBeGreaterThanOrEqual(1);
  });
});

describe('grid fit', () => {
  it('fits exact grids with zero residual', () => {
    const g = fitGrid([0.1, 0.6, 1.1, 1.6, 2.1]);
    expect(g.period).toBeCloseTo(0.5, 6);
    expect(g.offset).toBeCloseTo(0.1, 6);
    expect(g.residual).toBeLessThan(1e-6);
  });
});

describe('other tempos and sample rates', () => {
  for (const bpm of [90, 128, 140]) {
    it(`finds ${bpm} BPM at 44.1 kHz with the downbeat`, () => {
      const f = renderFixture({ bpm, sampleRate: 44100, scale: 0.5, seed: bpm, leadIn: 44100 / 4 });
      const a = analyse(f.channels, f.sampleRate);
      expect(Math.abs(a.tempo.bpm - bpm)).toBeLessThan(0.5);
      const first = a.tempo.beats[a.tempo.downbeat]!;
      const offBar = Math.min(...f.downbeats.map((d) => Math.abs(d - first)));
      expect(offBar).toBeLessThan(0.03);
    });
  }
});
