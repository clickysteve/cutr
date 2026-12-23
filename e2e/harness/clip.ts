/** Test fixture: a short, properly muxed (seekable) WebM clip, encoded in the page with WebCodecs. */
import { Muxer, ArrayBufferTarget } from 'webm-muxer';

export async function makeClip(frames = 40, w = 160, h = 96, fps = 25): Promise<File> {
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'V_VP8', width: w, height: h, frameRate: fps } });
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { throw e; } });
  enc.configure({ codec: 'vp8', width: w, height: h, bitrate: 400_000, framerate: fps });
  const cv = new OffscreenCanvas(w, h);
  const x = cv.getContext('2d')!;
  for (let i = 0; i < frames; i++) {
    x.fillStyle = `hsl(${i * 9},90%,50%)`;
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#fff';
    x.fillRect((i * 4) % w, 30, 20, 30);
    const f = new VideoFrame(cv, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    enc.encode(f, { keyFrame: i % 10 === 0 });
    f.close();
  }
  await enc.flush();
  muxer.finalize();
  return new File([target.buffer], 'clip.webm', { type: 'video/webm' });
}
