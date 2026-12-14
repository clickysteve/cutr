/** Decode an image and extract its palette in a worker (falls back to the main thread). */
import { extractPalette, type ExtractOptions } from './palette';

let worker: Worker | null = null;
let seq = 0;

/** Decode a browser image file to RGBA pixels, at most `max` pixels on the long side. */
export async function decodeImage(file: Blob, max = 320): Promise<{ pixels: Uint8ClampedArray; w: number; h: number; bitmap: ImageBitmap }> {
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const c = new OffscreenCanvas(w, h);
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(bitmap, 0, 0, w, h);
  return { pixels: x.getImageData(0, 0, w, h).data, w, h, bitmap };
}

export function extractInWorker(pixels: Uint8ClampedArray, opts: ExtractOptions): Promise<string[]> {
  try {
    worker ??= new Worker(new URL('../workers/palette.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return Promise.resolve(extractPalette(pixels, opts));
  }
  const id = ++seq;
  const w = worker;
  return new Promise((res, rej) => {
    const on = (ev: MessageEvent<{ id: number; colours?: string[]; error?: string }>) => {
      if (ev.data.id !== id) return;
      w.removeEventListener('message', on);
      if (ev.data.colours) res(ev.data.colours);
      else rej(new Error(ev.data.error ?? 'palette extraction failed'));
    };
    w.addEventListener('message', on);
    w.postMessage({ id, pixels: pixels.slice(), opts });
  });
}
