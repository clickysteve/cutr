/**
 * Offline export. Renders every frame of the video through BENDR in order (never in real time,
 * never by screen recording), encodes it with WebCodecs, encodes the original song as the
 * soundtrack, and muxes both into MP4 (H.264 + AAC) or, where the browser cannot encode those,
 * WebM (VP9 or VP8 + Opus). With the File System Access API the file is streamed to disk as it
 * is made, so memory stays bounded however long the song is.
 *
 * Exactness: the exporter renders each frame only after its video sources have seeked to the
 * exact time, with BENDR's random numbers seeded per frame, and resets each channel at its
 * shot's onset. A region render pre-rolls from the earliest onset of the shots live at its start
 * so feedback and frame history match a full render (see docs/LIMITATIONS.md for what cannot).
 */
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Buffer, FileSystemWritableFileStreamTarget as Mp4FileTarget, StreamTarget as Mp4StreamTarget } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmBuffer, FileSystemWritableFileStreamTarget as WebmFileTarget } from 'webm-muxer';
import type { EngineDriver } from '../playback/driver';
import { evaluate, frameOf, type Timeline } from '../timeline/evaluate';

export type Container = 'mp4' | 'webm';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  /** 0..1 */
  quality: number;
  /** seconds of the song to render */
  start: number;
  end: number;
  container: Container;
  /** false: video only, no audio track (default true) */
  audio?: boolean;
}

export interface CodecPlan {
  container: Container;
  video: string;
  audio: string;
  muxVideo: string;
  muxAudio: string;
  audioRate: number;
  videoBitrate: number;
  audioBitrate: number;
}

export interface ExportProgress {
  frame: number;
  total: number;
  /** frames rendered before the first output frame (region pre-roll) */
  preroll: number;
  elapsed: number;
  eta: number;
  fps: number;
  stage: 'preroll' | 'render' | 'finish';
}

export interface ExportResult {
  bytes: number;
  frames: number;
  duration: number;
  plan: CodecPlan;
  /** in-memory result when the file could not be streamed to disk */
  blob: Blob | null;
  seconds: number;
}

export class ExportError extends Error {}

/** H.264 level for the frame size (macroblocks per second, with headroom). */
function avcCodec(w: number, h: number, fps: number): string {
  const mbps = Math.ceil(w / 16) * Math.ceil(h / 16) * fps;
  const level = mbps <= 108000 ? '1f' : mbps <= 245760 ? '28' : mbps <= 522240 ? '32' : mbps <= 983040 ? '33' : '34';
  return 'avc1.6400' + level;
}

export function videoBitrate(w: number, h: number, fps: number, quality: number): number {
  const bpp = 0.04 + quality * 0.16;
  return Math.round(Math.min(120_000_000, w * h * fps * bpp));
}

export function estimateBytes(o: Pick<ExportOptions, 'width' | 'height' | 'fps' | 'quality' | 'start' | 'end'>): number {
  return ((videoBitrate(o.width, o.height, o.fps, o.quality) + 192_000) * Math.max(0, o.end - o.start)) / 8;
}

/** What this browser can encode, best first. Null if it cannot export at all. */
export async function planCodecs(o: Pick<ExportOptions, 'width' | 'height' | 'fps' | 'quality' | 'container'>, sampleRate: number, channels: number): Promise<CodecPlan | null> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return null;
  const vb = videoBitrate(o.width, o.height, o.fps, o.quality);
  const v = async (codec: string) => (await VideoEncoder.isConfigSupported({ codec, width: o.width, height: o.height, bitrate: vb, framerate: o.fps }).catch(() => ({ supported: false }))).supported;
  const a = async (codec: string, rate: number, br: number) => (await AudioEncoder.isConfigSupported({ codec, sampleRate: rate, numberOfChannels: channels, bitrate: br }).catch(() => ({ supported: false }))).supported;
  const order: Container[] = o.container === 'webm' ? ['webm', 'mp4'] : ['mp4', 'webm'];
  for (const c of order) {
    if (c === 'mp4') {
      const avc = avcCodec(o.width, o.height, o.fps);
      if (!(await v(avc))) continue;
      const rate = sampleRate === 44100 || sampleRate === 48000 ? sampleRate : 48000;
      if (await a('mp4a.40.2', rate, 192_000)) return { container: 'mp4', video: avc, audio: 'mp4a.40.2', muxVideo: 'avc', muxAudio: 'aac', audioRate: rate, videoBitrate: vb, audioBitrate: 192_000 };
    } else {
      const vc = (await v('vp09.00.41.08')) ? 'vp09.00.41.08' : (await v('vp8')) ? 'vp8' : null;
      if (!vc) continue;
      if (await a('opus', 48000, 160_000)) return { container: 'webm', video: vc, audio: 'opus', muxVideo: vc === 'vp8' ? 'V_VP8' : 'V_VP9', muxAudio: 'A_OPUS', audioRate: 48000, videoBitrate: vb, audioBitrate: 160_000 };
    }
  }
  return null;
}

/** Resample (and slice) the song for the encoder: the only change to the audio is the rate, if the codec needs one. */
async function prepareAudio(buf: AudioBuffer, start: number, end: number, rate: number): Promise<Float32Array[]> {
  const a = Math.max(0, Math.floor(start * buf.sampleRate));
  const b = Math.min(buf.length, Math.ceil(end * buf.sampleRate));
  const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).subarray(a, b));
  if (buf.sampleRate === rate) return chans.map((c) => c.slice());
  const frames = Math.ceil(((b - a) / buf.sampleRate) * rate);
  const ctx = new OfflineAudioContext(buf.numberOfChannels, Math.max(1, frames), rate);
  const src = ctx.createBuffer(buf.numberOfChannels, Math.max(1, b - a), buf.sampleRate);
  chans.forEach((c, i) => src.copyToChannel(c, i));
  const n = ctx.createBufferSource();
  n.buffer = src;
  n.connect(ctx.destination);
  n.start();
  const out = await ctx.startRendering();
  return Array.from({ length: out.numberOfChannels }, (_, i) => out.getChannelData(i).slice());
}

type AnyMuxer = { addVideoChunk(c: EncodedVideoChunk, m?: EncodedVideoChunkMetadata): void; addAudioChunk(c: EncodedAudioChunk, m?: EncodedAudioChunkMetadata): void; finalize(): void };

/**
 * Render and encode. `stream`: where to write (File System Access); without one the file is
 * built in memory and returned as a Blob. Cancel with the signal.
 */
export async function exportVideo(
  driver: EngineDriver,
  tl: Timeline,
  audio: AudioBuffer,
  o: ExportOptions,
  plan: CodecPlan,
  stream: FileSystemWritableFileStream | null,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
): Promise<ExportResult> {
  const t0 = performance.now();
  const fps = o.fps;
  const first = frameOf(o.start, fps);
  const last = Math.max(first + 1, Math.round(o.end * fps));
  const total = last - first;
  const duration = total / fps;

  // ---- muxer
  let written = 0;
  let mux: AnyMuxer;
  let buffer: { buffer: ArrayBuffer } | null = null;
  const blobParts: BlobPart[] = [];
  const withAudio = o.audio !== false;
  if (plan.container === 'mp4') {
    const video = { codec: plan.muxVideo as 'avc', width: o.width, height: o.height, frameRate: fps };
    const aud = withAudio ? { codec: plan.muxAudio as 'aac', numberOfChannels: audio.numberOfChannels, sampleRate: plan.audioRate } : undefined;
    if (stream) {
      const target = new Mp4FileTarget(stream);
      mux = new Mp4Muxer({ target, video, audio: aud, fastStart: false, firstTimestampBehavior: 'offset' }) as unknown as AnyMuxer;
    } else if (estimateBytes(o) < 400 * 1024 * 1024) {
      const target = new Mp4Buffer();
      buffer = target;
      mux = new Mp4Muxer({ target, video, audio: aud, fastStart: 'in-memory', firstTimestampBehavior: 'offset' }) as unknown as AnyMuxer;
    } else {
      // too big to hold twice: fragmented MP4, written sequentially into Blob parts
      const target = new Mp4StreamTarget({ onData: (d) => { blobParts.push(d.slice()); written += d.byteLength; }, chunked: true });
      mux = new Mp4Muxer({ target, video, audio: aud, fastStart: 'fragmented', firstTimestampBehavior: 'offset' }) as unknown as AnyMuxer;
    }
  } else {
    const video = { codec: plan.muxVideo, width: o.width, height: o.height, frameRate: fps };
    const aud = withAudio ? { codec: plan.muxAudio, numberOfChannels: audio.numberOfChannels, sampleRate: plan.audioRate } : undefined;
    if (stream) mux = new WebmMuxer({ target: new WebmFileTarget(stream), video, audio: aud, firstTimestampBehavior: 'offset' }) as unknown as AnyMuxer;
    else {
      const target = new WebmBuffer();
      buffer = target;
      mux = new WebmMuxer({ target, video, audio: aud, firstTimestampBehavior: 'offset' }) as unknown as AnyMuxer;
    }
  }

  // ---- encoders
  let failure: Error | null = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => mux.addVideoChunk(chunk, meta),
    error: (e) => (failure = new ExportError(`Video encoder: ${e.message}`)),
  });
  venc.configure({ codec: plan.video, width: o.width, height: o.height, bitrate: plan.videoBitrate, framerate: fps, latencyMode: 'quality', ...(plan.container === 'mp4' ? { avc: { format: 'avc' as const } } : {}) });
  const aenc = new AudioEncoder({
    output: (chunk, meta) => mux.addAudioChunk(chunk, meta),
    error: (e) => (failure = new ExportError(`Audio encoder: ${e.message}`)),
  });
  if (withAudio) aenc.configure({ codec: plan.audio, sampleRate: plan.audioRate, numberOfChannels: audio.numberOfChannels, bitrate: plan.audioBitrate });
  const pcm = withAudio ? await prepareAudio(audio, o.start, o.start + duration, plan.audioRate) : [];
  const pcmLen = pcm[0]?.length ?? 0;
  let audioPos = 0;
  const AUDIO_BLOCK = 4096;
  const pushAudio = (until: number) => {
    const end = Math.min(pcmLen, Math.floor(until * plan.audioRate));
    while (audioPos < end) {
      const n = Math.min(AUDIO_BLOCK, end - audioPos);
      const data = new Float32Array(n * pcm.length);
      pcm.forEach((c, i) => data.set(c.subarray(audioPos, audioPos + n), i * n));
      const ad = new AudioData({ format: 'f32-planar', sampleRate: plan.audioRate, numberOfFrames: n, numberOfChannels: pcm.length, timestamp: Math.round((audioPos / plan.audioRate) * 1e6), data });
      aenc.encode(ad);
      ad.close();
      audioPos += n;
    }
  };

  // ---- the engine at output resolution, clean state
  const aspect = o.width / o.height;
  const r = driver.setRaster(Math.min(o.width, o.height) === o.height ? o.height : o.width, aspect);
  if (!r) throw new ExportError(`This GPU cannot render ${o.width}x${o.height}.`);
  if (r.w !== o.width || r.h !== o.height) throw new ExportError(`BENDR gave a ${r.w}x${r.h} raster for ${o.width}x${o.height}.`);
  driver.invalidate();
  driver.bridge.flushAll();

  // pre-roll: from the earliest onset of the channels live at the first frame
  const f0 = evaluate(tl, first / fps);
  const onset = f0.live.length ? Math.min(...f0.live.map((l) => l.onset)) : first / fps;
  const from = Math.min(first, frameOf(onset, fps));
  const preroll = first - from;
  const canvas = driver.engine.canvas;
  // a main-document canvas to hand frames to the encoder (the engine canvas lives in the engine's window)
  const copy = new OffscreenCanvas(o.width, o.height);
  const cctx = copy.getContext('2d', { alpha: false })!;
  const keyEvery = Math.max(1, Math.round(fps * 2));
  let lastReport = 0;

  try {
    for (let k = from; k < last; k++) {
      if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
      if (failure) throw failure;
      const f = evaluate(tl, k / fps);
      await driver.prepare(f);
      const ok = await driver.render(f, k, 1 / fps, { exact: true });
      if (!ok) throw new ExportError('BENDR lost its WebGL context during the export.');
      if (k >= first) {
        cctx.drawImage(canvas, 0, 0);
        const i = k - first;
        const vf = new VideoFrame(copy, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
        venc.encode(vf, { keyFrame: i % keyEvery === 0 });
        vf.close();
        pushAudio((i + 1) / fps);
        // backpressure: never queue more than a few frames in the encoder
        while (venc.encodeQueueSize > 4) await new Promise((res) => setTimeout(res, 1));
      }
      const now = performance.now();
      if (now - lastReport > 120 || k === last - 1) {
        lastReport = now;
        const done = k - from + 1;
        const all = last - from;
        const elapsed = (now - t0) / 1000;
        const rate = done / Math.max(1e-3, elapsed);
        onProgress({ frame: Math.max(0, k - first + 1), total, preroll, elapsed, eta: (all - done) / Math.max(1e-3, rate), fps: rate, stage: k < first ? 'preroll' : 'render' });
        // let the page breathe (progress, cancel button)
        await new Promise((res) => setTimeout(res, 0));
      }
    }
    pushAudio(duration + 1);
    onProgress({ frame: total, total, preroll, elapsed: (performance.now() - t0) / 1000, eta: 0, fps: 0, stage: 'finish' });
    await venc.flush();
    if (withAudio) await aenc.flush();
    if (failure) throw failure;
    mux.finalize();
    if (stream) await stream.close();
  } catch (e) {
    try { venc.close(); } catch { /* closed */ }
    try { aenc.close(); } catch { /* closed */ }
    if (stream) await stream.abort().catch(() => {});
    throw e;
  }
  venc.close();
  aenc.close();
  let blob: Blob | null = null;
  const type = plan.container === 'mp4' ? 'video/mp4' : 'video/webm';
  if (buffer) blob = new Blob([buffer.buffer], { type });
  else if (blobParts.length) blob = new Blob(blobParts, { type });
  const bytes = blob ? blob.size : written;
  return { bytes, frames: total, duration, plan, blob, seconds: (performance.now() - t0) / 1000 };
}

/** One frame at output resolution, as PNG (FILE > EXPORT STILL). */
export async function renderStill(driver: EngineDriver, tl: Timeline, t: number, fps: number, width: number, height: number, prerollSeconds = 2): Promise<Blob> {
  const r = driver.setRaster(height <= width ? height : width, width / height);
  if (!r) throw new ExportError(`This GPU cannot render ${width}x${height}.`);
  driver.invalidate();
  driver.bridge.flushAll();
  const target = frameOf(t, fps);
  const f = evaluate(tl, target / fps);
  const onset = f.live.length ? Math.min(...f.live.map((l) => l.onset)) : t;
  const from = Math.max(frameOf(onset, fps), target - Math.round(prerollSeconds * fps));
  for (let k = from; k <= target; k++) {
    const fk = evaluate(tl, k / fps);
    await driver.prepare(fk);
    await driver.render(fk, k, 1 / fps, { exact: true });
  }
  const c = new OffscreenCanvas(r.w, r.h);
  c.getContext('2d')!.drawImage(driver.engine.canvas, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}
