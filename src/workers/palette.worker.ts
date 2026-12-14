/// <reference lib="webworker" />
/** Palette extraction off the main thread (src/control/palette.ts). Pixels never leave the machine. */
import { extractPalette, type ExtractOptions } from '../control/palette';

export interface PaletteRequest {
  id: number;
  pixels: Uint8ClampedArray;
  opts: ExtractOptions;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (ev: MessageEvent<PaletteRequest>) => {
  const { id, pixels, opts } = ev.data;
  try {
    ctx.postMessage({ id, colours: extractPalette(pixels, opts) });
  } catch (e) {
    ctx.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
