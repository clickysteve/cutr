import { expect, test, type Page } from '@playwright/test';
import { openApp, pinSeed } from './helpers';

/** In the page: statistics of the engine canvas, including its border and the colour spread. */
async function frameStats(page: Page) {
  return page.evaluate(() => {
    const src = window.cutr.engine!.canvas;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const w = c.width, h = c.height;
    let chroma = 0, n = 0, lum = 0;
    for (let i = 0; i < d.length; i += 16) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      chroma += Math.max(r, g, b) - Math.min(r, g, b);
      lum += 0.299 * r + 0.587 * g + 0.114 * b;
      n++;
    }
    // the outermost 2% of the frame: how much of it is (near) black
    const band = Math.max(2, Math.round(Math.min(w, h) * 0.02));
    let edge = 0, edgeBlack = 0, inner = 0, innerBlack = 0;
    for (let y = 0; y < h; y++) {
      for (let xx = 0; xx < w; xx++) {
        const o = (y * w + xx) * 4;
        const black = d[o]! + d[o + 1]! + d[o + 2]! < 12;
        if (y >= band && y < h - band && xx >= band && xx < w - band) {
          // the middle third: whether the picture itself is lit
          if (xx > w / 3 && xx < (2 * w) / 3 && y > h / 3 && y < (2 * h) / 3) { inner++; if (black) innerBlack++; }
          continue;
        }
        edge++;
        if (black) edgeBlack++;
      }
    }
    // the four corner pixels
    const px = (xx: number, y: number) => { const o = (y * w + xx) * 4; return d[o]! + d[o + 1]! + d[o + 2]!; };
    const corners = [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)];
    return { chroma: chroma / n, lum: lum / n, edgeBlack: edgeBlack / edge, innerBlack: innerBlack / inner, corners };
  });
}

async function directAndHold(page: Page) {
  await openApp(page);
  await pinSeed(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  await page.evaluate(() => window.cutr.claimEngine());
}

/** Render the frame at t exactly (with pre-roll), as the exporter does. */
async function renderAt(page: Page, t: number) {
  await page.evaluate(async (t) => {
    const app = window.cutr;
    const mod = '/src/timeline/evaluate.ts';
    const { evaluate, frameOf } = (await import(/* @vite-ignore */ mod)) as typeof import('../src/timeline/evaluate');
    const d = app.driver!;
    const fps = app.project.output.fps;
    const target = frameOf(t, fps);
    d.invalidate();
    d.bridge.flushAll();
    const f = evaluate(app.timeline, target / fps);
    const onset = Math.min(...f.live.map((l) => l.onset), t);
    for (let k = Math.max(frameOf(onset, fps), target - fps); k <= target; k++) {
      const fk = evaluate(app.timeline, k / fps);
      await d.prepare(fk);
      await d.render(fk, k, 1 / fps, { exact: true });
    }
  }, t);
}

test('FRAME CONTROL: protected frames fill the raster; FREE gives back the original', async ({ page }) => {
  await directAndHold(page);
  // force outer geometry onto every shot: curvature, corners, perspective scan, rotation, zoom-out
  await page.evaluate(() => {
    const app = window.cutr;
    const p = structuredClone(app.project);
    for (const sc of p.scenes) {
      sc.master = { ...sc.master, curvature: 0.8, cornerRound: 0.8, letterbox: 0.2 };
      for (const s of sc.shots) {
        s.source = { kind: 'pattern', pattern: s.source.kind === 'pattern' ? s.source.pattern : 'BARS' } as typeof s.source;
        s.look = { ...s.look, master: {}, params: { ...s.look.params, srcRot: 0.15, srcZoom: -0.3 } };
        s.automation = [];
      }
      sc.events = [];
    }
    p.controls!.frame = { mode: 'free', allow: {}, edgeFill: 'black' };
    app.commit(p, 'test geometry');
  });
  await renderAt(page, 20);
  const free = await frameStats(page);
  expect(free.edgeBlack).toBeGreaterThan(0.5);

  await page.evaluate(() => {
    const app = window.cutr;
    app.commit({ ...app.project, controls: { ...app.project.controls!, frame: { mode: 'protected', allow: {}, edgeFill: 'overscan' } } }, 'protect');
  });
  await renderAt(page, 20);
  const prot = await frameStats(page);
  // black edges only count as a framing fault when the picture itself is lit (a dark take is
  // dark all over, framed or not)
  expect(prot.innerBlack).toBeLessThan(0.2);
  expect(prot.edgeBlack).toBeLessThan(0.05);
  expect(Math.min(...prot.corners)).toBeGreaterThan(0);

  // FREE again: the very same picture as before
  await page.evaluate(() => {
    const app = window.cutr;
    app.commit({ ...app.project, controls: { ...app.project.controls!, frame: { mode: 'free', allow: {}, edgeFill: 'black' } } }, 'free');
  });
  await renderAt(page, 20);
  const again = await frameStats(page);
  expect(again.edgeBlack).toBeCloseTo(free.edgeBlack, 5);
});

test('COLOUR LAB: saturation 0 is monochrome, 2.5 is more colourful than BENDR allows', async ({ page }) => {
  await directAndHold(page);
  const set = (sat: number | null) =>
    page.evaluate((sat) => {
      const app = window.cutr;
      const c = structuredClone(app.project.controls!);
      c.colour.master = sat === null ? null : { correct: { saturation: sat }, damage: {}, amount: 1, palette: null };
      app.commit({ ...app.project, controls: c }, 'sat');
    }, sat);
  await set(null);
  await renderAt(page, 30);
  const base = await frameStats(page);
  await set(0);
  await renderAt(page, 30);
  const mono = await frameStats(page);
  expect(mono.chroma).toBeLessThan(2);
  await set(2.5);
  await renderAt(page, 30);
  const vivid = await frameStats(page);
  expect(vivid.chroma).toBeGreaterThan(base.chroma);
});
