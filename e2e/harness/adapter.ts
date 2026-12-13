/** Test harness: exposes the real BENDR engine through the CUTR adapter for browser tests. */
import { BendrEngine } from '../../src/bendr/adapter';

declare global {
  interface Window {
    harness: { engine: BendrEngine | null; error: string | null; ready: Promise<void>; grab(): number[] };
  }
}
const out = document.getElementById('out') as HTMLCanvasElement;
const ctx = out.getContext('2d', { willReadFrequently: true })!;
window.harness = {
  engine: null,
  error: null,
  ready: Promise.resolve(),
  /** copy the engine canvas into a small 2D canvas; return mean RGB and luma stddev */
  grab() {
    const e = window.harness.engine!;
    ctx.drawImage(e.canvas, 0, 0, out.width, out.height);
    const d = ctx.getImageData(0, 0, out.width, out.height).data;
    let r = 0, g = 0, b = 0, l2 = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]!; g += d[i + 1]!; b += d[i + 2]!;
      const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      l2 += l * l;
    }
    const lm = (0.299 * r + 0.587 * g + 0.114 * b) / n;
    return [r / n, g / n, b / n, Math.sqrt(Math.max(0, l2 / n - lm * lm))];
  },
};
window.harness.ready = BendrEngine.create({ host: document.body, url: '/engine/bendr-engine.html' }).then(
  (e) => { window.harness.engine = e; },
  (err) => { window.harness.error = String(err?.message ?? err); },
);
