import { describe, expect, it } from 'vitest';
import { Tempo, shiftDownbeat, tapTempo } from '../src/timing/tempo';
import { Rng, hash32 } from '../src/util/rng';

describe('tempo map', () => {
  it('grid mode: beats and times are inverse, beat 0 is the first downbeat', () => {
    const t = new Tempo({ mode: 'grid', bpm: 128, offset: 0.37, beatsPerBar: 4 });
    expect(t.beatTime(0)).toBeCloseTo(0.37, 9);
    expect(t.beatTime(4)).toBeCloseTo(0.37 + 4 * 60 / 128, 9);
    for (const b of [-3.5, 0, 1.25, 17, 400.75]) expect(t.beatAt(t.beatTime(b))).toBeCloseTo(b, 6);
    expect(t.barAt(t.beatTime(8))).toBeCloseTo(2, 9);
    // no drift over a long song
    expect(t.beatTime(128 * 10)).toBeCloseTo(0.37 + 600, 6);
  });
  it('grid helpers: beats in a range, snapping', () => {
    const t = new Tempo({ mode: 'grid', bpm: 120, offset: 0, beatsPerBar: 4 });
    expect(t.beatsIn(0, 2)).toEqual([0, 0.5, 1, 1.5]);
    expect(t.barsIn(0, 8.01)).toEqual([0, 2, 4, 6, 8]);
    expect(t.snap(1.26, 1)).toBeCloseTo(1.5);
    expect(t.snap(1.26, 0.5)).toBeCloseTo(1.25);
    expect(t.beatPhase(1.25)).toBeCloseTo(0.5);
  });
  it('detected mode follows tracked beats that drift', () => {
    const beats = Array.from({ length: 40 }, (_, i) => 0.2 + i * 0.5 + 0.002 * i * i);
    const t = new Tempo({ mode: 'detected', bpm: 120, offset: 0.2, beatsPerBar: 4, beats, downbeat: 1 });
    expect(t.beatTime(0)).toBeCloseTo(beats[1]!, 9);
    expect(t.beatTime(10)).toBeCloseTo(beats[11]!, 9);
    expect(t.beatAt(beats[20]! + 0.5 * (beats[21]! - beats[20]!))).toBeCloseTo(19.5, 6);
    expect(t.bpmAt(beats[30]!)).toBeLessThan(120);
  });
  it('free mode does not snap', () => {
    const t = new Tempo({ mode: 'free', bpm: 120, offset: 0, beatsPerBar: 4 });
    expect(t.snap(1.234)).toBe(1.234);
  });
  it('moves the downbeat and taps tempo', () => {
    const d = shiftDownbeat({ mode: 'grid', bpm: 120, offset: 1, beatsPerBar: 4 }, 1);
    expect(d.offset).toBeCloseTo(1.5);
    expect(tapTempo([0, 0.5, 1.0, 1.5, 2.0])).toBe(120);
    expect(tapTempo([0, 0.5])).toBeNull();
  });
});

describe('seeded randomness', () => {
  it('is reproducible and independent of draw order elsewhere', () => {
    const a = Rng.from(1, 'shot', 42).next();
    const r = Rng.from(1, 'scene', 7);
    r.next(); r.next();
    expect(Rng.from(1, 'shot', 42).next()).toBe(a);
    expect(hash32('a', 1)).not.toBe(hash32('a', 2));
    expect(hash32('a', 1)).toBe(hash32('a', 1));
  });
});
