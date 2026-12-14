import type { Page } from '@playwright/test';
import type { App } from '../src/app/app';

declare global {
  interface Window {
    cutr: App;
  }
}

export const SONG = '/e2e/fixtures/song.wav';

/** Open CUTR with the fixture song loaded and analysed, and BENDR running. */
export async function openApp(page: Page, song = SONG, opts: { pictureCheck?: boolean } = {}): Promise<void> {
  const errors: string[] = [];
  // The picture check renders in the background after DIRECT; tests that drive the engine
  // themselves turn it off so the two do not take turns with it. Its own test turns it on.
  await page.addInitScript((on) => {
    const p = JSON.parse(localStorage.getItem('cutr.prefs') ?? '{}') as Record<string, unknown>;
    localStorage.setItem('cutr.prefs', JSON.stringify({ ...p, pictureCheck: on }));
  }, opts.pictureCheck ?? false);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(song ? `/?song=${song}` : '/');
  await page.waitForFunction(() => !!window.cutr && (!!window.cutr.engine || !!window.cutr.engineError), null, { timeout: 60_000 });
  const err = await page.evaluate(() => window.cutr.engineError);
  if (err) throw new Error('BENDR did not start: ' + err);
  if (song) await page.waitForFunction(() => window.cutr.project.sections.length > 0 && !window.cutr.busy, null, { timeout: 120_000 });
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
}

/** In the page: hash and measure what the engine canvas shows now. */
export async function engineFrame(page: Page): Promise<{ hash: string; mean: number; sd: number; w: number; h: number }> {
  return page.evaluate(() => {
    const src = window.cutr.engine!.canvas;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let h = 2166136261 >>> 0, s = 0, s2 = 0;
    for (let i = 0; i < d.length; i += 4) {
      h = Math.imul(h ^ d[i]!, 16777619) >>> 0;
      h = Math.imul(h ^ d[i + 1]!, 16777619) >>> 0;
      h = Math.imul(h ^ d[i + 2]!, 16777619) >>> 0;
      const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      s += l;
      s2 += l * l;
    }
    const n = d.length / 4;
    const mean = s / n;
    return { hash: h.toString(16), mean, sd: Math.sqrt(Math.max(0, s2 / n - mean * mean)), w: c.width, h: c.height };
  });
}

/**
 * A new project draws a random seed, so every run would direct a different video. Tests that
 * judge the picture pin one, so a run on CI renders the same video as a run here.
 */
export const TEST_SEED = 3333;
export async function pinSeed(page: Page, seed = TEST_SEED): Promise<void> {
  await page.evaluate((seed) => {
    const app = window.cutr;
    app.commit({ ...app.project, director: { ...app.project.director, seed } }, null);
  }, seed);
}
