import { describe, expect, it } from 'vitest';
import { judgePicture, judgeShot, measurePicture, probeTimes, SAME_DISTANCE, thumbDistance } from '../src/director/sanity';

const W = 64, H = 36;
function image(fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = fn(x, y);
    const i = (y * W + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
  return px;
}
const stats = (fn: (x: number, y: number) => [number, number, number]) => measurePicture(image(fn), W, H);

describe('picture check', () => {
  it('measures luma, spread and clipping', () => {
    const s = stats((x) => (x < W / 2 ? [0, 0, 0] : [255, 255, 255]));
    expect(s.mean).toBeCloseTo(0.5, 2);
    expect(s.sd).toBeCloseTo(0.5, 2);
    expect(s.dark).toBeCloseTo(0.5, 2);
    expect(s.blown).toBeCloseTo(0.5, 2);
    expect(s.thumb.length).toBe(16 * 9 * 3);
  });

  it('calls black, blown out and featureless frames, and passes real pictures', () => {
    expect(judgePicture(stats(() => [2, 3, 1]))).toBe('black');
    expect(judgePicture(stats(() => [252, 250, 255]))).toBe('blown');
    expect(judgePicture(stats(() => [120, 40, 200]))).toBe('flat');
    expect(judgePicture(stats((x, y) => [(x * 4) % 256, (y * 7) % 256, 128]))).toBeNull();
    // a dark but visible picture is not black
    expect(judgePicture(stats((x) => [x % 8 === 0 ? 90 : 10, 10, 20]))).toBeNull();
  });

  it('only faults a shot when every probe is faulty', () => {
    const black = stats(() => [0, 0, 0]);
    const fine = stats((x, y) => [x * 4, y * 7, 100]);
    expect(judgeShot([black, black])).toBe('black');
    expect(judgeShot([black, fine])).toBeNull();
    expect(judgeShot([])).toBeNull();
  });

  it('tells similar pictures from different ones', () => {
    const a = stats((x, y) => [x * 4, y * 7, 100]);
    const b = stats((x, y) => [x * 4 + 1, y * 7, 101]);
    const c = stats((x, y) => [255 - x * 4, 100, y * 7]);
    expect(thumbDistance(a.thumb, b.thumb)).toBeLessThan(SAME_DISTANCE);
    expect(thumbDistance(a.thumb, c.thumb)).toBeGreaterThan(SAME_DISTANCE * 5);
  });

  it('probes after the transition, inside the shot, early enough to be cheap', () => {
    const fps = 30;
    const t = probeTimes({ start: 10, end: 18, transition: { duration: 1.5 } }, fps);
    expect(t.length).toBe(2);
    expect(t[0]!).toBeGreaterThan(11.5);
    expect(t[1]!).toBeGreaterThan(t[0]!);
    expect(t[1]!).toBeLessThanOrEqual(12.5 + 1e-9);
    const short = probeTimes({ start: 4, end: 4.25, transition: { duration: 0 } }, fps);
    for (const x of short) { expect(x).toBeGreaterThanOrEqual(4); expect(x).toBeLessThan(4.25); }
    expect(probeTimes({ start: 1, end: 1.02, transition: { duration: 0 } }, fps)).toEqual([]);
  });

  it('stops before the transition into the next shot begins', () => {
    const fps = 30;
    // a 2 s shot whose successor starts wiping in 0.6 s before the cut
    const t = probeTimes({ start: 38.5, end: 40.5, transition: { duration: 0 } }, fps, 39.9);
    expect(t.length).toBeGreaterThan(0);
    for (const x of t) expect(x).toBeLessThan(39.9);
    // the next shot covers this one from its first frame: look anyway, at its start
    const covered = probeTimes({ start: 12.5, end: 14.5, transition: { duration: 0 } }, fps, 12.6);
    for (const x of covered) expect(x).toBeLessThan(12.6);
  });
});
