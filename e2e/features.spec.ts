import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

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
    if (SHOTS) await page.locator(`.mwin[data-win="${id}"]`).screenshot({ path: `${SHOTS}/win-${id}.png` });
    // close it again from VIEW
    const viewLabel = { colour: 'Colour Lab', fridge: 'The Fridge', frame: 'Frame Control', rules: 'Director Rules', breed: 'Breed' }[id]!;
    await menu(page, 'VIEW', new RegExp(`^${viewLabel}`));
    await expect(page.locator(`.mwin[data-win="${id}"]`)).toBeHidden();
  }
  for (const tab of ['Colour Personalities…', 'Palette from Image…', 'Colour Choreography…']) {
    await menu(page, 'COLOUR', tab);
    await page.waitForTimeout(150);
    if (SHOTS) await page.locator('.mwin[data-win="colour"]').screenshot({ path: `${SHOTS}/colour-${tab.split(' ')[1]!.replace('…', '')}.png` });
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
    const out: boolean[] = [];
    for (let t = h.start + 0.25; t < h.end - 0.25; t += 0.5) {
      const f = evaluate(window.cutr.timeline, t);
      const top = f.live[f.live.length - 1]!;
      out.push(window.cutr.timeline.byKey.get(top.key)?.baseId === id);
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
