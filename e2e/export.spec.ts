import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openApp, pinSeed, SONG } from './helpers';

/**
 * Export, verified by decoding the file with ffprobe/ffmpeg (not by trusting the encoder):
 * duration, frame count, an audio stream, the picture changing, and the soundtrack in sync
 * with the song.
 */
test('RENDER makes a playable video with the song, in sync', async ({ page }) => {
  // software WebGL on a CI runner is several times slower than a desktop GPU
  test.slow();
  await openApp(page);
  await pinSeed(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const START = 6, END = 14, FPS = 30;
  const res = await page.evaluate(async ({ START, END, FPS, url }) => {
    const ex = (await import(url)) as typeof import('../src/render/exporter');
    const app = window.cutr;
    await app.claimEngine(); // as the RENDER dialog does
    const o = { width: 320, height: 180, fps: FPS, quality: 0.6, start: START, end: END, container: 'mp4' as const };
    const plan = await ex.planCodecs(o, app.audio!.sampleRate, app.audio!.numberOfChannels);
    if (!plan) return { error: 'no codecs' };
    const r = await ex.exportVideo(app.driver!, app.timeline, app.audio!, o, plan, null, () => {}, new AbortController().signal);
    app.releaseEngine();
    const buf = new Uint8Array(await r.blob!.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { container: plan.container, video: plan.video, audio: plan.audio, frames: r.frames, b64: btoa(s) };
  }, { START, END, FPS, url: '/src/render/exporter.ts' });
  expect(res.error).toBeUndefined();
  mkdirSync('test-results', { recursive: true });
  const file = `test-results/export.${res.container}`;
  writeFileSync(file, Buffer.from(res.b64!, 'base64'));

  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file]).toString());
  const v = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const a = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
  expect(v.width).toBe(320);
  expect(v.height).toBe(180);
  expect(Number(v.nb_read_frames)).toBe((END - START) * FPS);
  expect(a).toBeTruthy();
  expect(Math.abs(Number(probe.format.duration) - (END - START))).toBeLessThan(0.05);

  // the picture changes over time (not one frozen frame), and no frame is black
  const yavg = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'select=not(mod(n\\,15)),signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-an', '-f', 'null', '-'])
    .toString()
    .split('\n')
    .filter((l) => l.includes('YAVG'))
    .map((l) => Number(l.split('=')[1]));
  expect(yavg.length).toBeGreaterThanOrEqual(15);
  expect(Math.min(...yavg)).toBeGreaterThan(8);
  // in colour, not grey: a cut between two shots of similar brightness is still a cut (with
  // Frame Control's default PROTECTED framing, shots no longer differ by their black borders)
  const frames = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=32:18,format=rgb24', '-an', '-f', 'rawvideo', '-']);
  const px = 32 * 18 * 3;
  const n = frames.length / px;
  let maxDiff = 0;
  for (let i = 1; i < n; i++) {
    let d = 0;
    for (let j = 0; j < px; j++) d += Math.abs(frames[i * px + j]! - frames[(i - 1) * px + j]!);
    maxDiff = Math.max(maxDiff, d / px);
  }
  expect(maxDiff).toBeGreaterThan(10); // at least one real cut

  // A/V sync: cross-correlate the exported soundtrack with the song from START
  const pcm = (args: string[]) => {
    const b = execFileSync('ffmpeg', ['-v', 'error', ...args, '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
    return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  };
  const out = pcm(['-i', file, '-vn']);
  const src = pcm(['-ss', String(START), '-t', String(END - START), '-i', `.${SONG}`]);
  const env = (x: Float32Array) => Float32Array.from(x, (s) => Math.abs(s));
  const eo = env(out), es = env(src);
  let best = 0, bestLag = 0;
  for (let lag = -400; lag <= 400; lag++) {
    let c = 0;
    for (let i = 8000; i < 48000; i++) c += eo[i + lag]! * es[i]!;
    if (c > best) {
      best = c;
      bestLag = lag;
    }
  }
  // AAC and Opus encoders add priming; muxers record it, so the decoded audio should line up within 5 ms
  expect(Math.abs(bestLag) / 8000).toBeLessThan(0.005);
});

test('a region render reproduces the same frames as rendering from the start', async ({ page }) => {
  await openApp(page);
  await pinSeed(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const r = await page.evaluate(async (url) => {
    const ev = (await import(url)) as typeof import('../src/timeline/evaluate');
    const app = window.cutr;
    await app.claimEngine();
    const d = app.driver!;
    const fps = 30;
    d.setRaster(180, 16 / 9);
    const grab = () => {
      const c = document.createElement('canvas');
      const s = d.engine.canvas;
      c.width = s.width;
      c.height = s.height;
      const x = c.getContext('2d', { willReadFrequently: true })!;
      x.drawImage(s, 0, 0);
      const px = x.getImageData(0, 0, c.width, c.height).data;
      let h = 2166136261 >>> 0;
      for (let i = 0; i < px.length; i++) h = Math.imul(h ^ px[i]!, 16777619) >>> 0;
      return h;
    };
    const run = async (from: number, first: number, last: number) => {
      d.invalidate();
      d.bridge.flushAll();
      const out: number[] = [];
      for (let k = from; k < last; k++) {
        const f = ev.evaluate(app.timeline, k / fps);
        await d.prepare(f);
        await d.render(f, k, 1 / fps, { exact: true });
        if (k >= first) out.push(grab());
      }
      return out;
    };
    // a frame partway into a shot that is not the first
    const ts = app.timeline.shots.find((s) => s.shot.start > 8 && s.shot.end - s.shot.start > 1)!;
    const first = Math.floor((ts.shot.start + 0.6) * fps);
    const f0 = ev.evaluate(app.timeline, first / fps);
    const onset = Math.floor(Math.min(...f0.live.map((l) => l.onset)) * fps + 1e-6);
    const region = await run(onset, first, first + 8);
    const full = await run(0, first, first + 8);
    const again = await run(onset, first, first + 8);
    app.releaseEngine();
    return { region, full, again, onset, first };
  }, '/src/timeline/evaluate.ts');
  expect(r.region).toEqual(r.again); // deterministic
  expect(r.region).toEqual(r.full); // pre-roll from the shot's onset is enough
});
