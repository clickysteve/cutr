import { expect, test, type Page } from '@playwright/test';
import { openApp, pinSeed } from './helpers';

const SHOTS = process.env.CUTR_SHOTS ?? '';

/** Open a menu and choose an item, as a person would. */
async function menu(page: Page, title: string, item: string | RegExp): Promise<void> {
  await page.locator('.menu', { hasText: new RegExp(`^${title}`) }).first().dispatchEvent('pointerdown');
  const it = page.locator('.dropdown .item', { hasText: item }).first();
  await it.waitFor({ state: 'visible' });
  await it.dispatchEvent('pointerup');
}

async function directed(page: Page): Promise<void> {
  await openApp(page);
  await pinSeed(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  await page.evaluate(() => window.cutr.preview.seek(20));
  await page.waitForTimeout(800);
}

test('every new window opens from the menus', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await directed(page);
  const wins: [string, string | RegExp, string][] = [
    ['COLOUR', 'Colour Lab…', 'colour'],
    ['VIEW', 'The Fridge', 'fridge'],
    ['VIEW', 'Frame Control', 'frame'],
    ['DIRECT', 'Director Rules…', 'rules'],
    ['DIRECT', 'Breed…', 'breed'],
  ];
  for (const [m, label, id] of wins) {
    await menu(page, m, label);
    await page.waitForTimeout(200);
    await expect(page.locator(`.mwin[data-win="${id}"]`)).toBeVisible();
    if (SHOTS) await page.locator(`.mwin[data-win="${id}"]`).screenshot({ path: `test-results/win-${id}.png` });
    // close it again from VIEW
    const viewLabel = { colour: 'Colour Lab', fridge: 'The Fridge', frame: 'Frame Control', rules: 'Director Rules', breed: 'Breed' }[id]!;
    await menu(page, 'VIEW', new RegExp(`^${viewLabel}`));
    await expect(page.locator(`.mwin[data-win="${id}"]`)).toBeHidden();
  }
  for (const tab of ['Colour Personalities…', 'Palette from Image…', 'Colour Choreography…']) {
    await menu(page, 'COLOUR', tab);
    await page.waitForTimeout(150);
    if (SHOTS) await page.locator('.mwin[data-win="colour"]').screenshot({ path: `test-results/colour-${tab.split(' ')[1]!.replace('…', '')}.png` });
  }
  expect(errors).toEqual([]);
});

type Snap = { id: string; start: number; end: number; source: string; look: string; auto: string; tr: string; locked: boolean }[];
async function snap(page: Page): Promise<Snap> {
  return page.evaluate(() => window.cutr.project.scenes.flatMap((sc) => sc.shots.map((s) => ({ id: s.id, start: s.start, end: s.end, source: JSON.stringify(s.source), look: JSON.stringify(s.look), auto: JSON.stringify(s.automation), tr: JSON.stringify(s.transition), locked: s.locked }))));
}

test('the four rerolls each change one domain, keep the rest, respect locks, and are one undo step each', async ({ page }) => {
  await directed(page);
  // lock one shot: no reroll may touch it
  const lockedId = await page.evaluate(() => { const id = window.cutr.timeline.shots[2]!.baseId; window.cutr.selectShot(id); window.cutr.command('lock'); window.cutr.clearSelection(); return id; });
  const a = await snap(page);
  const lockedBefore = a.find((s) => s.id === lockedId)!;

  // FX: looks change, sources, cuts, transitions and colour parameters stay
  await menu(page, 'DIRECT', 'FX REROLL');
  const fx = await snap(page);
  expect(fx.map((s) => [s.id, s.start, s.end, s.source, s.tr])).toEqual(a.map((s) => [s.id, s.start, s.end, s.source, s.tr]));
  expect(fx.filter((s, i) => s.look !== a[i]!.look).length).toBeGreaterThan(a.length / 2);
  const colourSame = await page.evaluate(async ({ before }) => {
    const m = '/src/director/reroll.ts';
    const { isColourParam } = (await import(/* @vite-ignore */ m)) as typeof import('../src/director/reroll');
    const now = window.cutr.project.scenes.flatMap((sc) => sc.shots);
    return now.every((s, i) => {
      const b = JSON.parse(before[i]!) as { params: Record<string, number> };
      const keys = new Set([...Object.keys(b.params), ...Object.keys(s.look.params)].filter(isColourParam));
      return [...keys].every((k) => b.params[k] === s.look.params[k] || (s.locked));
    });
  }, { before: a.map((s) => s.look) });
  expect(colourSame).toBe(true);
  expect(fx.find((s) => s.id === lockedId)).toEqual(lockedBefore);
  expect(await page.evaluate(() => window.cutr.history.undoLabel)).toBe('FX REROLL');
  await page.evaluate(() => window.cutr.undo());
  expect(await snap(page)).toEqual(a);
  // deterministic: the same reroll from the same state gives the same result
  await menu(page, 'DIRECT', 'FX REROLL');
  expect(await snap(page)).toEqual(fx);
  await page.evaluate(() => window.cutr.undo());

  // SOURCE: sources change, looks and cuts stay
  await menu(page, 'DIRECT', 'SOURCE REROLL');
  const src = await snap(page);
  expect(src.map((s) => [s.id, s.start, s.end, s.look, s.auto, s.tr])).toEqual(a.map((s) => [s.id, s.start, s.end, s.look, s.auto, s.tr]));
  expect(src.filter((s, i) => s.source !== a[i]!.source).length).toBeGreaterThan(a.length / 2);
  expect(src.find((s) => s.id === lockedId)).toEqual(lockedBefore);
  await page.evaluate(() => window.cutr.undo());

  // CUT: edit points change; the looks on screen are the old looks, dealt out again
  await menu(page, 'DIRECT', 'CUT REROLL');
  const cut = await snap(page);
  expect(JSON.stringify(cut.map((s) => s.start))).not.toBe(JSON.stringify(a.map((s) => s.start)));
  const oldLooks = new Set(a.map((s) => s.look));
  expect(cut.every((s) => oldLooks.has(s.look))).toBe(true);
  expect(cut.find((s) => s.id === lockedId)).toEqual(lockedBefore);
  await page.evaluate(() => window.cutr.undo());
  expect(await snap(page)).toEqual(a);

  // COLOUR: cuts, sources and effects stay; the rendered colour changes
  await page.evaluate(() => window.cutr.preview.seek(30));
  await page.waitForTimeout(800);
  const before = await engineChroma(page);
  await menu(page, 'COLOUR', 'COLOUR REROLL');
  const col = await snap(page);
  // the source's own colour (synth hue and spread) belongs to the colour domain; everything else must match
  const noColour = (src: string): string => JSON.stringify(JSON.parse(src, (k, v: unknown) => (['genHue', 'genSpread', 'genSat'].includes(k) ? undefined : v)));
  expect(col.map((s) => [s.id, s.start, s.end, noColour(s.source), s.auto, s.tr])).toEqual(a.map((s) => [s.id, s.start, s.end, noColour(s.source), s.auto, s.tr]));
  const treated = await page.evaluate(() => Object.values(window.cutr.controls.colour.shots).filter((t) => t.personality === 'reroll').length);
  expect(treated).toBeGreaterThan(a.length / 2);
  await page.evaluate(() => window.cutr.preview.seek(30));
  await page.waitForTimeout(800);
  const after = await engineChroma(page);
  expect(after.hash).not.toBe(before.hash);
  expect(await page.evaluate(() => window.cutr.history.undoLabel)).toBe('COLOUR REROLL');
});

async function engineChroma(page: Page): Promise<{ hash: string; chroma: number; hue: number[] }> {
  return page.evaluate(() => {
    const src = window.cutr.engine!.canvas;
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 90;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(src, 0, 0, 160, 90);
    const d = x.getImageData(0, 0, 160, 90).data;
    let h = 2166136261 >>> 0, ch = 0;
    const hue = new Array(6).fill(0) as number[];
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      h = Math.imul(h ^ r ^ (g << 8) ^ (b << 16), 16777619) >>> 0;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      ch += mx - mn;
      if (mx - mn > 20) hue[mx === r ? (g >= b ? 0 : 5) : mx === g ? (b >= r ? 2 : 1) : r >= g ? 4 : 3]!++;
    }
    return { hash: h.toString(16), chroma: ch / (d.length / 4), hue };
  });
}

test('HOLD carries a shot across bars, shows on the timeline, and RELEASE gives back exactly what was there', async ({ page }) => {
  await directed(page);
  const tlBefore = await page.evaluate(() => JSON.stringify(window.cutr.timeline.shots.map((s) => [s.baseId, s.shot.start, s.shot.end])));
  const id = await page.evaluate(() => { const s = window.cutr.timeline.shots[1]!; window.cutr.selectShot(s.baseId); return s.baseId; });
  const shotEnd = await page.evaluate((id) => window.cutr.timeline.shots.find((s) => s.baseId === id)!.shot.end, id);
  // DIRECT > Hold… , 8 BARS, LOOP
  await menu(page, 'DIRECT', 'Hold…');
  await page.locator('.mdialog button', { hasText: '8 BARS' }).click();
  await page.locator('.mdialog button', { hasText: /^LOOP$/ }).first().click();
  await page.locator('.mdialog button', { hasText: /^Hold$/ }).click();
  const h = await page.evaluate(() => window.cutr.controls.holds[0]!);
  expect(h.shotId).toBe(id);
  expect(h.behaviour).toBe('loop');
  expect(h.end - h.start).toBeGreaterThan(15); // 8 bars at 120 BPM = 16 s
  // playback: every moment of the hold plays the held shot; the arrangement itself is unchanged
  const plays = await page.evaluate(async ({ id, h }) => {
    const m = '/src/timeline/evaluate.ts';
    const { evaluate } = (await import(/* @vite-ignore */ m)) as typeof import('../src/timeline/evaluate');
    const tl = window.cutr.timeline;
    const out: boolean[] = [];
    for (let t = h.start + 0.25; t < h.end - 0.25; t += 0.5) {
      // the shot segment playing at t, and the shot channels BENDR is given (titles ride on top)
      const seg = tl.shots.find((s) => t >= s.shot.start && t < s.shot.end);
      const live = evaluate(tl, t).live.map((l) => tl.byKey.get(l.key)).filter((x) => !!x);
      out.push(seg?.baseId === id && live.some((x) => x!.baseId === id));
    }
    return out;
  }, { id, h });
  expect(plays.every(Boolean)).toBe(true);
  expect(await page.evaluate(() => window.cutr.timeline.shots.filter((s) => s.hold).length)).toBeGreaterThan(1); // looped segments
  expect(h.end).toBeGreaterThan(shotEnd);
  await menu(page, 'DIRECT', 'Release Hold');
  expect(await page.evaluate(() => window.cutr.controls.holds.length)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify(window.cutr.timeline.shots.map((s) => [s.baseId, s.shot.start, s.shot.end])))).toBe(tlBefore);
  // a held shot is protected from rerolls
  await menu(page, 'DIRECT', 'Hold…');
  await page.locator('.mdialog button', { hasText: /^Hold$/ }).click();
  const held = await page.evaluate((id) => JSON.stringify(window.cutr.project.scenes.flatMap((s) => s.shots).find((s) => s.id === id)), id);
  await page.evaluate(() => { window.cutr.clearSelection(); window.cutr.command('reroll-fx'); });
  expect(await page.evaluate((id) => JSON.stringify(window.cutr.project.scenes.flatMap((s) => s.shots).find((s) => s.id === id)), id)).toBe(held);
});

async function imgStats(page: Page, url: string): Promise<{ w: number; h: number; sd: number; mean: number }> {
  return page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let s = 0, s2 = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) { const y = (d[i]! + d[i + 1]! + d[i + 2]!) / 3; s += y; s2 += y * y; }
    const mean = s / n;
    return { w: c.width, h: c.height, mean, sd: Math.sqrt(Math.max(0, s2 / n - mean * mean)) };
  }, url);
}

test('THE FRIDGE: G grabs a shot with a real rendered thumbnail; apply, export, import, and it outlives the project', async ({ page }) => {
  await directed(page);
  await page.evaluate(async () => { const f = (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge; await f.delete((await f.list()).map((i) => i.id)); });
  const src = await page.evaluate(() => { const s = window.cutr.timeline.shots[3]!; window.cutr.selectShot(s.baseId); window.cutr.preview.seek((s.shot.start + s.shot.end) / 2); return s.baseId; });
  await page.locator('body').press('g');
  await expect.poll(() => page.evaluate(async () => (await (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge.list()).length), { timeout: 20000 }).toBe(1);
  const item = await page.evaluate(async () => (await (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge.list())[0]!);
  expect(item.kind).toBe('shot');
  expect(item.thumb).toMatch(/^data:image\/jpeg/);
  const st = await imgStats(page, item.thumb!);
  expect([st.w, st.h]).toEqual([160, 90]);
  expect(st.sd).toBeGreaterThan(4); // a real frame, not a flat card
  if (process.env.CUTR_SHOTS) await page.evaluate(() => undefined);

  // the Fridge window shows it, with its thumbnail
  const fw = page.locator('.mwin[data-win="fridge"]');
  await expect(fw).toBeVisible(); // grabbing opens it
  await expect(fw.locator('img[src^="data:image/jpeg"]').first()).toBeVisible();
  if (process.env.CUTR_SHOTS) await fw.screenshot({ path: 'test-results/shot-fridge-grabbed.png' });

  // APPLY onto another shot: one undo step, the look arrives, the source shot is untouched
  const target = await page.evaluate(() => window.cutr.timeline.shots[6]!.baseId);
  const before = await page.evaluate(() => JSON.stringify(window.cutr.project));
  const msg = await page.evaluate(async ({ id, target }) => {
    const m = '/src/fridge/grab.ts';
    const { applyItem } = (await import(/* @vite-ignore */ m)) as typeof import('../src/fridge/grab');
    const f = (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge;
    return applyItem(window.cutr, f, (await f.get(id))!, target);
  }, { id: item.id, target });
  expect(typeof msg).toBe('string');
  const applied = await page.evaluate(({ src, target }) => { const all = window.cutr.project.scenes.flatMap((s) => s.shots); const a = all.find((s) => s.id === src)!, b = all.find((s) => s.id === target)!; return { same: JSON.stringify(a.look) === JSON.stringify(b.look) && JSON.stringify(a.source) === JSON.stringify(b.source), edited: b.edited }; }, { src, target });
  expect(applied).toEqual({ same: true, edited: true });
  await page.evaluate(() => window.cutr.undo());
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project))).toBe(before);

  // a still and a patch go in too
  await menu(page, 'BENDR', 'Grab Still');
  await menu(page, 'BENDR', 'Grab Patch');
  // a still renders at output size: slow on a CI runner's software GPU
  await expect.poll(() => page.evaluate(async () => (await (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge.list()).length), { timeout: 120000 }).toBe(3);

  // portable export and import (new ids, same contents)
  const res = await page.evaluate(async () => {
    const f = (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge;
    const items = await f.list();
    const { bytes } = await f.exportZip(items.map((i) => i.id));
    const m = '/src/fridge/fridge.ts';
    const { Fridge } = (await import(/* @vite-ignore */ m)) as typeof import('../src/fridge/fridge');
    const other = new Fridge('cutr-fridge-test', 'cutr-fridge-test-media');
    await other.delete((await other.list()).map((i) => i.id));
    const r = await other.importZip(bytes);
    const got = await other.list();
    const still = got.find((i) => i.kind === 'still')!;
    const blob = await other.getBlob(still.still!);
    return { size: bytes.length, added: r.added, problems: r.problems, kinds: got.map((i) => i.kind).sort(), newIds: got.every((g) => !items.some((i) => i.id === g.id)), stillBytes: blob?.size ?? 0, stillType: blob?.type };
  });
  expect(res.added).toBe(3);
  expect(res.problems).toEqual([]);
  expect(res.kinds).toEqual(['patch', 'shot', 'still']);
  expect(res.newIds).toBe(true);
  expect(res.stillBytes).toBeGreaterThan(1000);

  // a new project, then a reload: the Fridge is still there
  await page.evaluate(() => window.cutr.newProject());
  await page.reload();
  await page.waitForFunction(() => !!(window as unknown as { cutrFridge?: unknown }).cutrFridge);
  expect(await page.evaluate(async () => (await (window as unknown as { cutrFridge: import('../src/fridge/fridge').Fridge }).cutrFridge.list()).length)).toBe(3);
});

test('SEND TO BENDR: a performance in BENDR\'s own format plays back in the real standalone BENDR', async ({ page, context }) => {
  await directed(page);
  // a span with several cuts in it, so the take has to change sources across a cut, with a
  // Colour Lab grade
  const span = await page.evaluate(() => { const s = window.cutr.timeline.shots; return { start: s[2]!.shot.start, end: s[3]!.shot.end }; });
  await page.evaluate(() => { const c = structuredClone(window.cutr.controls); c.colour.master = { correct: { saturation: 1.6 }, damage: {}, amount: 1, palette: null }; window.cutr.setControls(c, 'grade'); });
  const out = await page.evaluate(async (span) => {
    const m = '/src/bendr/handoff.ts';
    const h = (await import(/* @vite-ignore */ m)) as typeof import('../src/bendr/handoff');
    const r = await h.capturePerformance(window.cutr, span);
    const v = await h.verifyPatch(r.patch);
    const src = window.cutr.timeline.shots.find((x) => x.shot.start <= span.start + 1e-6 && x.shot.end > span.start)!.shot.source;
    return { json: JSON.stringify(r.patch), frames: r.frames, keys: r.keys, len: r.len, verify: v, notes: h.disclosures(window.cutr, span, 'performance'), src };
  }, span);
  // the patch carries the source the span starts on, in BENDR's own srcMode/genMode
  const pt = JSON.parse(out.json) as { srcMode: Record<string, { mode: string; pattern: string }>; genMode: Record<string, { shape: number; wave: number; col: number }> };
  const src = out.src as { kind: string; pattern?: string; shape?: number; wave?: number; col?: number };
  if (src.kind === 'pattern') expect(Object.values(pt.srcMode).some((m) => m.mode === 'pattern' && m.pattern === src.pattern)).toBe(true);
  if (src.kind === 'synth') expect(Object.keys(pt.srcMode).some((ch) => pt.srcMode[ch]!.mode === 'synth' && pt.genMode[ch]!.shape === src.shape && pt.genMode[ch]!.col === src.col)).toBe(true);
  expect(out.verify.ok).toBe(true);
  expect(out.frames).toBeGreaterThan(5);
  expect(out.keys).toBeGreaterThan(10);
  // take version 2: the source changes at the cuts travel in the take, and the Colour Lab
  // grade travels as BENDR GRADE
  const take = JSON.parse(out.json) as { perfV: number; perfSources: unknown[]; perfTake: { t: number; v: Record<string, number>; src?: Record<string, number> }[] };
  expect(take.perfV).toBe(2);
  expect(take.perfSources.length).toBeGreaterThanOrEqual(1);
  expect(take.perfTake.some((k) => k.t > 0 && k.src)).toBe(true);
  expect(take.perfTake[0]!.v['M:gradeSat']).toBeCloseTo(1.6, 6);
  // what is only approximate is said out loud
  expect(out.notes.join(' ')).toMatch(/AUDIO RESPONSE/);
  const fs = await import('node:fs');
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/cutr-performance.bendr.json', out.json);

  // now the actual standalone BENDR (the pinned copy CUTR vendors, unmodified), in its own page
  const bendr = await context.newPage();
  const errors: string[] = [];
  bendr.on('pageerror', (e) => errors.push(e.message));
  await bendr.goto('/vendor/bendr/bendr.html');
  await bendr.waitForFunction(() => typeof (window as unknown as { restoreState?: unknown }).restoreState === 'function');
  await bendr.waitForTimeout(1500);
  const loaded = await bendr.evaluate((json) => {
    const st = JSON.parse(json) as { perfTake: { t: number; v: Record<string, number> }[]; perfLen: number };
    // exactly what BENDR's LOAD does with a file
    (window as unknown as { restoreState(s: unknown): void }).restoreState(st);
    const pr = (0, eval)('perfRec') as { data: unknown[]; len: number };
    return { frames: pr.data.length, len: pr.len };
  }, out.json);
  expect(loaded.frames).toBe(out.frames);
  // and standalone BENDR's channels now play those sources
  const modes = await bendr.evaluate(() => { const S = (0, eval)('SRC') as Record<string, { mode: string; pattern: string }>; const o: Record<string, string> = {}; for (const ch of ['A', 'B', 'C', 'D']) o[ch] = S[ch]!.mode === 'pattern' ? 'pattern:' + S[ch]!.pattern : S[ch]!.mode; return o; });
  for (const ch of ['A', 'B', 'C']) expect(modes[ch]).toBe(pt.srcMode[ch] ? (pt.srcMode[ch]!.mode === 'pattern' ? 'pattern:' + pt.srcMode[ch]!.pattern : pt.srcMode[ch]!.mode) : modes[ch]);
  expect(loaded.len).toBeCloseTo(out.len, 3);
  // play it: the opening keyframe puts every control back where the take started
  const opening = await bendr.evaluate(() => {
    const g = (s: string) => (0, eval)(s) as unknown;
    (g('perfPlay') as () => void)();
    const pr = g('perfRec') as { data: { t: number; v: Record<string, number> }[] };
    const now = (g('perfFlat') as () => Record<string, number>)();
    const want = pr.data[0]!.v;
    const keys = Object.keys(want);
    const wrong = keys.filter((k) => k in now && Math.abs(Number(now[k]) - Number(want[k])) > 1e-6);
    return { keys: keys.length, wrong: wrong.slice(0, 5) };
  });
  expect(opening.keys).toBeGreaterThan(50);
  expect(opening.wrong).toEqual([]);
  // let BENDR's own clock run, then check it has applied every keyframe up to where it is
  await bendr.waitForTimeout(2500);
  const mid = await bendr.evaluate(() => {
    const g = (s: string) => (0, eval)(s) as unknown;
    const pr = g('perfRec') as { mode: string; t: number; cursor: number; data: { t: number; v: Record<string, number> }[] };
    const now = (g('perfFlat') as () => Record<string, number>)();
    const want: Record<string, number> = {};
    for (let i = 0; i < pr.cursor; i++) Object.assign(want, pr.data[i]!.v);
    const wrong = Object.keys(want).filter((k) => k in now && Math.abs(Number(now[k]) - Number(want[k])) > 1e-6);
    return { mode: pr.mode, cursor: pr.cursor, t: pr.t, wrong: wrong.slice(0, 5) };
  });
  expect(mid.mode).toBe('play');
  expect(mid.cursor).toBeGreaterThan(1);
  expect(mid.wrong).toEqual([]);
  if (process.env.CUTR_SHOTS) {
    const ok = bendr.locator('#frOk');
    if (await ok.isVisible()) await ok.click();
    await bendr.waitForTimeout(500);
    await bendr.screenshot({ path: 'test-results/shot-bendr-playing-cutr-take.png' });
  }
  expect(errors).toEqual([]);
});

/** Render the frame at t exactly (with pre-roll), as the exporter does; the engine is claimed. */
async function renderAt(page: Page, t: number): Promise<void> {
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

test('SCENE AS PATCH: the shot under the playhead, alone on channel A, opens in the real standalone BENDR', async ({ page, context }) => {
  await directed(page);
  // the dialog offers it, and picks it by default
  await page.evaluate(() => { const s = window.cutr.timeline.shots[3]!; window.cutr.preview.seek((s.shot.start + s.shot.end) / 2); });
  await menu(page, 'BENDR', /Send to BENDR/);
  const opt = page.locator('.drow', { hasText: 'SCENE AS PATCH' });
  await expect(opt).toBeVisible();
  await expect(opt.locator('input')).toBeChecked();
  await page.locator('button', { hasText: 'Cancel' }).last().click();

  // a feed source too, which EDIT IN BENDR used to leave off
  await page.evaluate(async () => {
    const m = '/src/timeline/edit.ts';
    const { updateShot } = (await import(/* @vite-ignore */ m)) as typeof import('../src/timeline/edit');
    const s = window.cutr.timeline.shots[5]!;
    window.cutr.commit(updateShot(window.cutr.project, s.baseId, { source: { kind: 'feed', feed: 'PGM' } }), 'feed');
  });
  const out = await page.evaluate(async () => {
    const m = '/src/bendr/shotPatch.ts';
    const sp = (await import(/* @vite-ignore */ m)) as typeof import('../src/bendr/shotPatch');
    const m2 = '/src/bendr/handoff.ts';
    const h = (await import(/* @vite-ignore */ m2)) as typeof import('../src/bendr/handoff');
    const tl = window.cutr.timeline;
    const res: { json: string; src: unknown; ok: boolean }[] = [];
    for (const i of [3, 5]) {
      const ts = tl.shots[i]!;
      const { patch } = await sp.captureShotPatch(window.cutr, tl, ts);
      const v = await h.verifyPatch(patch);
      res.push({ json: JSON.stringify(patch), src: ts.shot.source, ok: v.ok });
    }
    return res;
  });
  type P = { chan: Record<string, Record<string, number>>; master: Record<string, number>; busSrc: { b1: string[] }; srcMode: Record<string, { mode: string; pattern?: string; feed?: string }>; genMode: Record<string, { shape: number; wave: number; col: number }>; cutrChannel: string; perfTake: unknown[] };
  for (const o of out) {
    expect(o.ok).toBe(true);
    const p = JSON.parse(o.json) as P;
    const src = o.src as { kind: string; pattern?: string; shape?: number; col?: number; feed?: string };
    // the shot alone: channel A on air, no transition, no title
    expect(p.cutrChannel).toBe('A');
    expect(p.busSrc.b1).toEqual(['A', 'B']);
    expect(p.master.abMix).toBe(0);
    expect(p.master.busMix).toBe(0);
    expect(p.perfTake).toEqual([]);
    if (src.kind === 'pattern') expect(p.srcMode.A).toMatchObject({ mode: 'pattern', pattern: src.pattern });
    if (src.kind === 'synth') { expect(p.srcMode.A!.mode).toBe('synth'); expect(p.genMode.A).toMatchObject({ shape: src.shape, col: src.col }); }
    if (src.kind === 'feed') expect(p.srcMode.A).toMatchObject({ mode: 'feed', feed: src.feed });
  }
  expect((out[1]!.src as { kind: string }).kind).toBe('feed');

  // the actual standalone BENDR, unmodified, opens it with its own LOAD path
  const bendr = await context.newPage();
  const errors: string[] = [];
  bendr.on('pageerror', (e) => errors.push(e.message));
  await bendr.goto('/vendor/bendr/bendr.html');
  await bendr.waitForFunction(() => typeof (window as unknown as { restoreState?: unknown }).restoreState === 'function');
  await bendr.waitForTimeout(1000);
  for (const o of out) {
    const got = await bendr.evaluate((json) => {
      const st = JSON.parse(json) as P;
      (window as unknown as { restoreState(s: unknown): void }).restoreState(st);
      const g = (s: string) => (0, eval)(s) as unknown;
      const S = g('SRC') as Record<string, { mode: string; pattern: string; feed: string }>;
      const chanBase = g('chanBase') as Record<string, Record<string, number>>;
      const wrong = Object.keys(st.chan.A!).filter((k) => Math.abs(Number(chanBase.A![k]) - Number(st.chan.A![k])) > 1e-6);
      return { mode: S.A!.mode, pattern: S.A!.pattern, feed: S.A!.feed, b1: (g('busSrc') as { b1: string[] }).b1, abMix: (g('mBase') as Record<string, number>).abMix, wrong: wrong.slice(0, 5) };
    }, o.json);
    const p = JSON.parse(o.json) as P;
    expect(got.wrong).toEqual([]);
    expect(got.b1).toEqual(['A', 'B']);
    expect(got.abMix).toBe(0);
    if (p.srcMode.A) expect(got.mode).toBe(p.srcMode.A.mode);
  }
  await bendr.waitForTimeout(500);
  expect(errors).toEqual([]);
});

test('BREED: two shots make a deterministic child, the parents stay as they were, APPLY is one undo step', async ({ page }) => {
  await directed(page);
  const ids = await page.evaluate(() => [window.cutr.timeline.shots[1]!.baseId, window.cutr.timeline.shots[5]!.baseId, window.cutr.timeline.shots[8]!.baseId]);
  const shotJson = (id: string) => page.evaluate((id) => JSON.stringify(window.cutr.project.scenes.flatMap((s) => s.shots).find((s) => s.id === id)), id);
  const parentsBefore = [await shotJson(ids[0]!), await shotJson(ids[1]!)];
  await menu(page, 'DIRECT', 'Breed…');
  const bw = page.locator('.mwin[data-win="breed"]');
  await expect(bw).toBeVisible();
  await page.evaluate((id) => window.cutr.selectShot(id), ids[0]!);
  await bw.getByRole('button', { name: 'THIS SHOT' }).nth(0).click();
  await page.evaluate((id) => window.cutr.selectShot(id), ids[1]!);
  await bw.getByRole('button', { name: 'THIS SHOT' }).nth(1).click();
  await bw.getByRole('button', { name: /^BREED$/ }).click();
  await expect(bw.locator('img[src^="data:image/jpeg"]')).toBeVisible({ timeout: 20000 });
  const st = await imgStats(page, await bw.locator('img').first().getAttribute('src') as string);
  expect(st.sd).toBeGreaterThan(3); // a real rendered offspring
  const report1 = await bw.locator('.note').first().textContent();
  expect(report1).toMatch(/SEED 1/);
  // the same parents and settings: the same child, every time
  const twice = await page.evaluate(async (ids) => {
    const m = '/src/control/breed.ts';
    const b = (await import(/* @vite-ignore */ m)) as typeof import('../src/control/breed');
    const all = window.cutr.project.scenes.flatMap((s) => s.shots);
    const p = (id: string) => ({ name: id, shot: all.find((s) => s.id === id)!, treatment: null });
    const x = b.breed(p(ids[0]!), p(ids[1]!), b.DEFAULT_BREED, window.cutr.controls.rules);
    const y = b.breed(p(ids[0]!), p(ids[1]!), b.DEFAULT_BREED, window.cutr.controls.rules);
    const z = b.breed(p(ids[0]!), p(ids[1]!), { ...b.DEFAULT_BREED, seed: 2 }, window.cutr.controls.rules);
    return { same: JSON.stringify(x) === JSON.stringify(y), differs: JSON.stringify(x.shot.look) !== JSON.stringify(z.shot.look) };
  }, ids);
  expect(twice).toEqual({ same: true, differs: true });
  if (SHOTS) await bw.screenshot({ path: 'test-results/shot-breed-offspring.png' });
  // APPLY onto a third shot
  await page.evaluate((id) => window.cutr.selectShot(id), ids[2]!);
  const before = await page.evaluate(() => JSON.stringify(window.cutr.project.scenes));
  await bw.getByRole('button', { name: 'APPLY' }).click();
  const after = await shotJson(ids[2]!);
  expect(JSON.parse(after).edited).toBe(true);
  expect(await page.evaluate(() => window.cutr.history.undoLabel)).toBe('breed');
  // the parents are never changed
  expect([await shotJson(ids[0]!), await shotJson(ids[1]!)]).toEqual(parentsBefore);
  await page.evaluate(() => window.cutr.undo());
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project.scenes))).toBe(before);
});

test('PALETTE FROM IMAGE: a dropped picture gives its colours, and RESTRICT puts only those colours on screen', async ({ page }) => {
  await directed(page);
  await menu(page, 'COLOUR', 'Palette from Image…');
  const cw = page.locator('.mwin[data-win="colour"]');
  await expect(cw.locator('.drop-zone')).toBeVisible();
  // a four-colour picture, made here and dropped on the zone like a file from the desktop
  const dt = await page.evaluateHandle(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    [['#e01818', 0, 0], ['#18c030', 32, 0], ['#2040e0', 0, 32], ['#f0d020', 32, 32]].forEach(([col, x, y]) => { g.fillStyle = col as string; g.fillRect(x as number, y as number, 32, 32); });
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const d = new DataTransfer();
    d.items.add(new File([blob], 'four.png', { type: 'image/png' }));
    return d;
  });
  await cw.locator('.drop-zone').dispatchEvent('drop', { dataTransfer: dt });
  await expect(cw.locator('.pal-chip').first()).toBeVisible({ timeout: 10000 });
  const chips = await cw.locator('.pal-chip').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  const rgb = chips.map((s) => s.match(/\d+/g)!.slice(0, 3).map(Number));
  const want = [[0xe0, 0x18, 0x18], [0x18, 0xc0, 0x30], [0x20, 0x40, 0xe0], [0xf0, 0xd0, 0x20]];
  const near = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) < 30;
  for (const w of want) expect(rgb.some((c) => near(c, w))).toBe(true);
  // RESTRICT at full strength on the whole video
  await cw.getByRole('radio', { name: 'RESTRICT' }).click();
  await cw.getByRole('button', { name: 'APPLY PALETTE' }).click();
  await page.evaluate(() => { const c = structuredClone(window.cutr.controls); c.colour.master!.palette!.strength = 1; window.cutr.setControls(c, 'strength'); });
  expect(await page.evaluate(() => window.cutr.controls.colour.master?.palette?.method)).toBe('restrict');
  await page.evaluate(() => window.cutr.claimEngine());
  await renderAt(page, 30);
  const share = await page.evaluate((pal) => {
    // at the engine's own resolution: scaling down would blend neighbouring palette colours
    const src = window.cutr.engine!.canvas;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const x = c.getContext('2d')!;
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let ok = 0;
    for (let i = 0; i < d.length; i += 4) if (pal.some((p) => Math.hypot(d[i]! - p[0]!, d[i + 1]! - p[1]!, d[i + 2]! - p[2]!) < 40)) ok++;
    return ok / (d.length / 4);
  }, rgb);
  expect(share).toBeGreaterThan(0.97);
  if (SHOTS) {
    const png = await page.evaluate(() => window.cutr.engine!.canvas.toDataURL('image/png'));
    (await import('node:fs')).writeFileSync('test-results/shot-palette-restrict-frame.png', Buffer.from(png.split(',')[1]!, 'base64'));
    await cw.screenshot({ path: 'test-results/shot-palette-tab.png' });
  }
  await page.evaluate(() => window.cutr.releaseEngine());
});

test('COLOUR CHOREOGRAPHY: BLOOM from the menu opens colour up over the song, smoothly', async ({ page }) => {
  await directed(page);
  await menu(page, 'COLOUR', 'Colour Choreography…');
  const cw = page.locator('.mwin[data-win="colour"]');
  await cw.getByRole('button', { name: /^APPLY$/ }).last().click();
  expect(await page.evaluate(() => window.cutr.controls.colour.lane?.enabled)).toBe(true);
  // saturation of the finishing pass, sampled ten times a second over the whole song
  const sats = await page.evaluate(async () => {
    const m = '/src/timeline/evaluate.ts';
    const { evaluate } = (await import(/* @vite-ignore */ m)) as typeof import('../src/timeline/evaluate');
    const tl = window.cutr.timeline;
    const out: number[] = [];
    for (let t = 0.05; t < tl.duration - 0.05; t += 0.1) out.push(evaluate(tl, t).finish?.sat ?? 1);
    return out;
  });
  expect(sats[0]!).toBeLessThan(0.4);
  expect(sats[sats.length - 1]!).toBeGreaterThan(1);
  let jump = 0;
  for (let i = 1; i < sats.length; i++) jump = Math.max(jump, Math.abs(sats[i]! - sats[i - 1]!));
  expect(jump).toBeLessThan(0.05); // no sudden colour changes, let alone flashing
  // and the rendered picture follows: grey early, colour late
  await page.evaluate(() => window.cutr.claimEngine());
  await renderAt(page, 3);
  const early = await engineChroma(page);
  const late = await page.evaluate(() => window.cutr.timeline.duration - 3);
  await renderAt(page, late);
  const lateC = await engineChroma(page);
  expect(early.chroma).toBeLessThan(lateC.chroma);
  await page.evaluate(() => window.cutr.releaseEngine());
});

test('EXPORT: the Colour Lab and Frame Control are in the rendered video file, and a still matches the preview', async ({ page }) => {
  test.slow();
  await directed(page);
  await page.evaluate(() => {
    const c = structuredClone(window.cutr.controls);
    c.colour.master = { correct: { saturation: 0 }, damage: {}, amount: 1, palette: null };
    window.cutr.setControls(c, 'mono');
  });
  const START = 20, END = 24, FPS = 30;
  const res = await page.evaluate(async ({ START, END, FPS }) => {
    const url = '/src/render/exporter.ts';
    const ex = (await import(/* @vite-ignore */ url)) as typeof import('../src/render/exporter');
    const app = window.cutr;
    await app.claimEngine();
    const o = { width: 320, height: 180, fps: FPS, quality: 0.6, start: START, end: END, container: 'mp4' as const, audio: false };
    const plan = await ex.planCodecs(o, app.audio!.sampleRate, app.audio!.numberOfChannels);
    if (!plan) return { error: 'no codecs' };
    const r = await ex.exportVideo(app.driver!, app.timeline, app.audio!, o, plan, null, () => {}, new AbortController().signal);
    // a still of a frame in the clip, and the preview's own render of it
    const png = await ex.renderStill(app.driver!, app.timeline, 22, FPS, 320, 180);
    app.releaseEngine();
    const enc = async (b: Blob) => { const buf = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(s); };
    return { container: plan.container, b64: await enc(r.blob!), still: await enc(png) };
  }, { START, END, FPS });
  expect(res.error).toBeUndefined();
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  fs.mkdirSync('test-results', { recursive: true });
  const file = `test-results/export-mono.${res.container}`;
  fs.writeFileSync(file, Buffer.from(res.b64!, 'base64'));
  fs.writeFileSync('test-results/still-mono.png', Buffer.from(res.still!, 'base64'));
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]).toString());
  expect(probe.streams.some((s: { codec_type: string }) => s.codec_type === 'audio')).toBe(false); // CLIP WITHOUT THE SONG
  const stat = (f: string, key: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `signalstats,metadata=print:key=lavfi.signalstats.${key}:file=-`, '-an', '-f', 'null', '-']).toString().split('\n').filter((l) => l.includes(key)).map((l) => Number(l.split('=')[1]));
  const sat = stat(file, 'SATAVG');
  const y = stat(file, 'YAVG');
  expect(sat.length).toBe((END - START) * FPS);
  expect(Math.max(...sat)).toBeLessThan(2.5); // monochrome in the file, not only on screen
  expect(Math.min(...y)).toBeGreaterThan(8); // and still a picture
  expect(Math.max(...stat('test-results/still-mono.png', 'SATAVG'))).toBeLessThan(2.5);
  // the same frame out of the video and as a still: the same picture (up to compression)
  const raw = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', ...args, '-vf', 'scale=64:36,format=gray', '-frames:v', '1', '-f', 'rawvideo', '-']);
  const a = raw(['-ss', String(22 - START), '-i', file]);
  const b = raw(['-i', 'test-results/still-mono.png']);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i]! - b[i]!);
  expect(diff / a.length).toBeLessThan(10);
});
