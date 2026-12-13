/**
 * The picture check: does a shot actually show something?
 *
 * The director chooses looks blind: it knows BENDR's parameters, not what they will look like
 * on this source with this music. Some combinations collapse (a feedback loop that settles to
 * black, a solarised wash that clips to white, a key that keys everything out). After DIRECT,
 * CUTR renders each new shot from its onset, measures two frames from it, and retakes the shots
 * that come out black, blown out, featureless, or the same as the shot before.
 *
 * This file is the measuring and judging: pure functions over RGBA pixels, so they are tested
 * without a GPU. The rendering loop lives in the app (src/app/app.ts, checkPicture).
 */

/** Thumbnail used to compare shots with each other. */
export const THUMB_W = 16;
export const THUMB_H = 9;

export interface PictureStats {
  /** mean luma 0..1 */
  mean: number;
  /** standard deviation of luma */
  sd: number;
  /** fraction of pixels darker than 4% */
  dark: number;
  /** fraction of pixels brighter than 96% */
  blown: number;
  /** THUMB_W x THUMB_H x RGB, 0..1 */
  thumb: Float32Array;
}

export type PictureFault = 'black' | 'blown' | 'flat' | 'same';

export const FAULT_WORDS: Record<PictureFault, string> = {
  black: 'black',
  blown: 'blown out',
  flat: 'featureless',
  same: 'the same as the shot before',
};

/** Measure an RGBA image (row-major, w x h). */
export function measurePicture(px: Uint8ClampedArray | Uint8Array, w: number, h: number): PictureStats {
  const n = w * h;
  let s = 0, s2 = 0, dark = 0, blown = 0;
  const thumb = new Float32Array(THUMB_W * THUMB_H * 3);
  const count = new Float32Array(THUMB_W * THUMB_H);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(THUMB_H - 1, Math.floor((y * THUMB_H) / h));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = px[i]! / 255, g = px[i + 1]! / 255, b = px[i + 2]! / 255;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      s += l;
      s2 += l * l;
      if (l < 0.04) dark++;
      if (l > 0.96) blown++;
      const t = ty * THUMB_W + Math.min(THUMB_W - 1, Math.floor((x * THUMB_W) / w));
      thumb[t * 3] = thumb[t * 3]! + r;
      thumb[t * 3 + 1] = thumb[t * 3 + 1]! + g;
      thumb[t * 3 + 2] = thumb[t * 3 + 2]! + b;
      count[t] = count[t]! + 1;
    }
  }
  for (let t = 0; t < count.length; t++) {
    const c = count[t]! || 1;
    for (let k = 0; k < 3; k++) thumb[t * 3 + k] = thumb[t * 3 + k]! / c;
  }
  const mean = n ? s / n : 0;
  const sd = n ? Math.sqrt(Math.max(0, s2 / n - mean * mean)) : 0;
  return { mean, sd, dark: n ? dark / n : 1, blown: n ? blown / n : 0, thumb };
}

/** What, if anything, is wrong with one frame. */
export function judgePicture(p: PictureStats): Exclude<PictureFault, 'same'> | null {
  if (p.mean < 0.03 || p.dark > 0.97) return 'black';
  if (p.mean > 0.93 || p.blown > 0.75) return 'blown';
  if (p.sd < 0.012) return 'flat';
  return null;
}

/**
 * A shot is faulty only when every probe of it is: one black frame may be a flash, a strobe or
 * a deliberate drop to black, which is the director's business.
 */
export function judgeShot(probes: PictureStats[]): Exclude<PictureFault, 'same'> | null {
  if (!probes.length) return null;
  const faults = probes.map(judgePicture);
  if (faults.some((f) => f === null)) return null;
  return faults[0]!;
}

/** Mean absolute difference of two thumbnails, 0..1. */
export function thumbDistance(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 1;
  let d = 0;
  for (let i = 0; i < n; i++) d += Math.abs(a[i]! - b[i]!);
  return d / n;
}

/** Below this, two shots read as one: the cut between them would not be seen. */
export const SAME_DISTANCE = 0.02;

/**
 * When to look at a shot (seconds from song start): once the transition into it is over, early
 * and later in the shot, never so late that checking costs more than a few seconds of render.
 * `nextOnset` is when the transition into the next shot begins: from there on the picture is
 * partly the next shot, which must not vouch for this one.
 */
export function probeTimes(shot: { start: number; end: number; transition: { duration: number } }, fps: number, nextOnset = Infinity): number[] {
  const len = shot.end - shot.start;
  const last = Math.min(shot.end, nextOnset) - 1.5 / fps;
  if (last <= shot.start) return [];
  const after = shot.start + shot.transition.duration + 1 / fps;
  const a = Math.min(last, Math.max(after, shot.start + Math.min(1, len * 0.45)));
  const b = Math.min(last, Math.max(a + 2 / fps, shot.start + Math.min(2.5, len * 0.9)));
  const out = [a];
  if (b > a + 1e-6) out.push(b);
  return out;
}
