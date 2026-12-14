/**
 * Size: a long performance and a large file. A returned take of a whole song is played back by
 * CUTR's evaluator every frame, saved inside the project and sent over the link, so its cost per
 * frame, its memory and its file size have to stay flat; a large file is identified by content
 * without being read whole, the same way in both apps.
 */
import { describe, expect, it } from 'vitest';
import { renderFixture } from '../src/analysis/fixture';
import { analyse } from '../src/analysis/analyse';
import { applyAnalysis, newProject } from '../src/project/create';
import { direct } from '../src/director/director';
import { parseProject, serializeProject } from '../src/project/io';
import { buildTimeline, evaluate } from '../src/timeline/evaluate';
import { BI } from '../src/bendr/interchange';
import { applyReturn, readReturn } from '../src/bendr/returns';
import { spanFingerprint } from '../src/timeline/performance';
import { hashBlob } from '../src/media/store';
import type { BendrPatch } from '../src/bendr/types';
import { Rng } from '../src/util/rng';

const fx = renderFixture({ scale: 0.5, leadIn: 22050 });
const an = analyse(fx.channels, fx.sampleRate);

describe('a long performance', () => {
  it('ten minutes of take at 24 Hz plays back per frame in constant time, saves and reopens', () => {
    const p = newProject('LONG', 'public-access');
    p.director.seed = 3;
    p.song = { mediaId: 'song', name: 'fixture.wav', hash: 'songhash', duration: an.duration, sampleRate: fx.sampleRate, channels: 2, bytes: 0 };
    const p0 = direct({ project: applyAnalysis(p, an), analysis: an });
    // a take far longer than the song: 600 s, 40 lanes moving every frame
    const LEN = 600, HZ = 24, LANES = 40;
    const r = new Rng(9);
    const ids = ['hue', 'sat', 'fbAmount', 'zoom', 'bright', 'contrast', 'rgbShift', 'blur', 'posterize', 'srcRot'];
    const lanes = Array.from({ length: LANES }, (_, i) => (i < 4 ? 'M:gradeSat,M:gradeHue,M:gradeContrast,M:gradeExposure'.split(',')[i]! : `${'ABCD'[i % 4]}:${ids[i % ids.length]}`));
    const take: { t: number; v: Record<string, number> }[] = [];
    for (let k = 0; k <= LEN * HZ; k++) {
      const v: Record<string, number> = {};
      for (const key of lanes) v[key] = Math.round(r.next() * 1e4) / 1e4;
      take.push({ t: k / HZ, v });
    }
    const end = Math.min(an.duration, LEN);
    const patch: BendrPatch = {
      app: 'bendr', v: 5, perfV: 2, perfTake: take, perfOrig: [{ t: 0, v: {} }], perfLen: LEN,
      ext: { cutr: { v: 1, project: p0.id, span: { start: 0, end }, origin: 0, preroll: 0, base: spanFingerprint(p0, 0, end), ref: 'r', sentAt: 'now' } },
    };
    const heap0 = process.memoryUsage().heapUsed;
    const info = readReturn(p0, an, patch);
    expect(info.ok).toBe(true);
    const p1 = applyReturn(p0, an, patch, info, 'overlay', { keepCutr: false }).project;
    expect(p1.performances).toHaveLength(1);
    const tl = buildTimeline(p1, an);
    // the first sample builds the index; after that, a frame anywhere costs the same
    evaluate(tl, 1);
    const N = 3000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) evaluate(tl, (i * 7.31) % end);
    const perFrame = (performance.now() - t0) / N;
    const tlPlain = buildTimeline(p0, an);
    const t1 = performance.now();
    for (let i = 0; i < N; i++) evaluate(tlPlain, (i * 7.31) % end);
    const plainPerFrame = (performance.now() - t1) / N;
    // the overlay adds well under a millisecond a frame, whatever the take's length
    expect(perFrame - plainPerFrame).toBeLessThan(1);
    // memory: the index over 14,401 keyframes stays small
    const grown = (process.memoryUsage().heapUsed - heap0) / 1e6;
    expect(grown).toBeLessThan(300);
    // the project file: saved and read back with the take intact
    const text = serializeProject(p1);
    expect(text.length / 1e6).toBeLessThan(60);
    if (process.env.CUTR_SCALE_REPORT) console.log(JSON.stringify({ keyframes: take.length, lanes: LANES, perFrameMs: perFrame, plainPerFrameMs: plainPerFrame, heapGrownMB: grown, projectMB: text.length / 1e6 }));
    const back = parseProject(text).project;
    expect(back.performances![0]!.patch.perfTake).toHaveLength(take.length);
    const tlBack = buildTimeline(back, an);
    for (const t of [3, end / 2, end - 1]) expect(JSON.stringify(evaluate(tlBack, t).finish)).toBe(JSON.stringify(evaluate(tl, t).finish));
  }, 60_000);
});

describe('a large file', () => {
  it('over 64 MB, both apps hash a sample of it, identically, without reading it whole', async () => {
    // 96 MB of varying bytes, as a Blob (a real file from disk is one)
    const MB = 1 << 20;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < 96; i++) parts.push(new Uint8Array(MB).fill(i * 37));
    const big = new Blob(parts);
    const t0 = performance.now();
    const ours = await hashBlob(big);
    const ms = performance.now() - t0;
    expect(ours.mode).toBe('sampled');
    expect(ours.id.startsWith('s')).toBe(true);
    expect((await BI.contentHash(big)).hash).toBe(ours.id);
    // three 2 MB slices, not 96 MB
    expect(ms).toBeLessThan(2000);
    if (process.env.CUTR_SCALE_REPORT) console.log(JSON.stringify({ fileMB: 96, hashMs: ms }));
    // a change in the middle is a different file; a change outside the slices is not seen
    // (that is the trade the sampled hash makes, and the size is part of it)
    const mid = new Blob([...parts.slice(0, 48), new Uint8Array(MB).fill(1), ...parts.slice(49)]);
    expect((await hashBlob(mid)).id).not.toBe(ours.id);
    const longer = new Blob([...parts, new Uint8Array(1)]);
    expect((await hashBlob(longer)).id).not.toBe(ours.id);
  }, 60_000);
});
