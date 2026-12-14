/**
 * The CUTR <-> BENDR round trip, in the browser, with the real pinned BENDR on another origin:
 *
 *   arrange  several shots: generated sources, imported footage, a still, mixer transitions, a
 *            colour lane, Frame Control, sound-reactive automation, feedback, a source change
 *   send     select a passage, BENDR > OPEN IN BENDR (LIVE LINK): BENDR opens on its own origin,
 *            the link handshakes, the footage goes over once, by hash
 *   edit     a measurable change in BENDR (the GRADE's saturation to nothing, across the take)
 *   return   BENDR's RETURN button; CUTR's dialog; APPLY AS PERFORMANCE OVERLAY
 *   verify   the edit is there; shots outside the passage are untouched; the overlay bypasses;
 *            undo gives back the original; save and reopen keeps it; a rendered still has it;
 *            sending again sends no file twice; an old BENDR take still loads in BENDR
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { pinSeed, SONG } from './helpers';

const BENDR_PORT = 5221;
const BENDR_URL = `http://localhost:${BENDR_PORT}/bendr.html`;
const SHOTS = !!process.env.CUTR_SHOTS;
let server: Server;

test.beforeAll(async () => {
  // the vendored, byte-identical BENDR, served from an origin of its own
  const html = readFileSync('vendor/bendr/bendr.html');
  server = createServer((req, res) => {
    if (req.url?.split('?')[0] === '/bendr.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(BENDR_PORT, '127.0.0.1', () => r()));
});
test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function menu(page: Page, title: string, item: string | RegExp): Promise<void> {
  await page.locator('.menu', { hasText: new RegExp(`^${title}`) }).first().dispatchEvent('pointerdown');
  const it = page.locator('.dropdown .item', { hasText: item }).first();
  await it.waitFor({ state: 'visible' });
  await it.dispatchEvent('pointerup');
}

/** Mean chroma (max - min of RGB) of a PNG blob drawn in the page, 0..255. */
const CHROMA = `async (b) => {
  const bmp = await createImageBitmap(b);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const x = c.getContext('2d');
  x.drawImage(bmp, 0, 0);
  const d = x.getImageData(0, 0, bmp.width, bmp.height).data;
  let s = 0;
  for (let i = 0; i < d.length; i += 4) s += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  return s / (d.length / 4);
}`;

test('round trip: a passage goes to BENDR over the live link, is edited, comes back as an overlay, and everything else holds', async ({ page, context }) => {
  test.setTimeout(480_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push('cutr: ' + e.message));
  await page.addInitScript(() => localStorage.setItem('cutr.prefs', JSON.stringify({ pictureCheck: false })));
  await page.goto(`/?song=${SONG}&bendr=${encodeURIComponent(BENDR_URL)}`);
  await page.waitForFunction(() => !!window.cutr && !!window.cutr.engine && window.cutr.project.sections.length > 0 && !window.cutr.busy, null, { timeout: 180_000 });
  await pinSeed(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);

  // ---- a representative arrangement
  const span = await page.evaluate(async () => {
    const app = window.cutr;
    // footage (a real recorded clip) and a still, imported as a user would
    const cm = '/e2e/harness/clip.ts';
    const clip = await ((await import(/* @vite-ignore */ cm)) as typeof import('./harness/clip')).makeClip();
    const cv = document.createElement('canvas');
    cv.width = 160; cv.height = 90;
    const x = cv.getContext('2d')!;
    x.fillStyle = '#e0306a'; x.fillRect(0, 0, 160, 90); x.fillStyle = '#20c0f0'; x.fillRect(40, 20, 80, 50);
    const still = new File([await new Promise<Blob>((r) => cv.toBlob((b) => r(b!), 'image/png'))], 'still.png', { type: 'image/png' });
    const v = await app.library.importFile(clip, 'video');
    const s = await app.library.importFile(still, 'image');
    const p = structuredClone(app.project);
    p.media.push(v, s);
    const shots = p.scenes.flatMap((sc) => sc.shots);
    const i0 = 3;
    // the passage: four shots; a synth, the clip, the still, a pattern (each cut a source change)
    shots[i0]!.source = { kind: 'synth', shape: 2, wave: 1, col: 3, gen: {} };
    shots[i0 + 1]!.source = { kind: 'media', mediaId: v.id, in: 0, speed: 1, reverse: false, freeze: false };
    shots[i0 + 2]!.source = { kind: 'media', mediaId: s.id, in: 0, speed: 1, reverse: false, freeze: false };
    shots[i0 + 3]!.source = { kind: 'pattern', pattern: 'bars' };
    // mixer transitions into two of them
    for (const k of [i0 + 1, i0 + 3]) shots[k]!.transition = { ...shots[k]!.transition, kind: 'mix', duration: 0.4, mixMode: 0 };
    // feedback and sound-reactive automation on the first
    shots[i0]!.look.params.fbAmount = 0.6;
    shots[i0]!.automation.push({ id: 'a-bass', target: 'ch.hue', source: 'bass', amount: 0.5, curve: 1, attack: 0.01, release: 0.2, rate: 1, enabled: true } as never);
    // a colour grade (saturated) and Frame Control
    p.controls!.colour.master = { correct: { saturation: 1.8, contrast: 1.1 }, damage: {}, amount: 1, palette: null };
    p.controls!.frame = { mode: 'protected', allow: {}, edgeFill: 'mirror' };
    // the lightest preview raster keeps the software-rendered test quick; the round trip is the same
    p.output = { ...p.output, previewHeight: 180 };
    app.commit(p, 'arrange');
    app.applyPreviewRaster();
    const sp = { start: shots[i0]!.start, end: shots[i0 + 3]!.end };
    app.setRegion(sp);
    return sp;
  });
  // the colour lane (choreography) through the app's own module
  await page.evaluate(async () => {
    const m = '/src/control/choreo.ts';
    const ch = (await import(/* @vite-ignore */ m)) as typeof import('../src/control/choreo');
    const app = window.cutr;
    const c = structuredClone(app.controls);
    c.colour.lane = ch.newLane();
    c.colour.lane.enabled = true;
    c.colour.lane.hueCycle = 0.5;
    app.setControls(c, 'colour lane');
  });

  /** What CUTR plays, as JSON, at some times (inside and outside the passage). */
  const frames = (ts: number[]) => page.evaluate(async (ts) => {
    const m = '/src/timeline/evaluate.ts';
    const ev = (await import(/* @vite-ignore */ m)) as typeof import('../src/timeline/evaluate');
    return ts.map((t) => { const f = ev.evaluate(window.cutr.timeline, t); return JSON.stringify({ live: f.live, master: f.master, finish: f.finish, globals: f.globals }); });
  }, ts);
  const mid = (span.start + span.end) / 2;
  const outside = await page.evaluate((sp) => {
    const s = window.cutr.timeline.shots;
    return [s.find((x) => x.shot.end <= sp.start - 0.5)!, s.find((x) => x.shot.start >= sp.end + 0.5)!].map((x) => (x.shot.start + x.shot.end) / 2);
  }, span);
  const probe = [span.start + 0.3, mid, span.end - 0.3, ...outside];
  const before = await frames(probe);
  const scenesBefore = await page.evaluate(() => JSON.stringify(window.cutr.project.scenes));
  const fidelityRows = await page.evaluate(async (sp) => {
    const m = '/src/bendr/handoff.ts';
    const h = (await import(/* @vite-ignore */ m)) as typeof import('../src/bendr/handoff');
    return h.fidelity(window.cutr, sp).rows.map((r) => r.area + ':' + r.status);
  }, span);
  expect(fidelityRows).toEqual(expect.arrayContaining(['SOURCES:SUPPORTED', 'TRANSITIONS:SUPPORTED', 'COLOUR:SUPPORTED', 'FRAME CONTROL:SUPPORTED', 'EFFECTS AND AUTOMATION:RECORDED', 'AUDIO RESPONSE:APPROXIMATE']));

  // ---- SEND: BENDR > OPEN IN BENDR (LIVE LINK)
  await menu(page, 'BENDR', 'Open in BENDR (Live Link)');
  await expect(page.locator('.mdialog table.fidelity')).toBeVisible();
  if (SHOTS) await page.locator('.mdialog').screenshot({ path: 'test-results/shot-send-live-fidelity.png' });
  const popupP = context.waitForEvent('page');
  await page.locator('.mdialog .mbutton.default').click();
  const bendr = await popupP;
  bendr.on('pageerror', (e) => errors.push('bendr: ' + e.message));
  expect(new URL(bendr.url()).origin).toBe(`http://localhost:${BENDR_PORT}`);
  // both pages share one software-rendered GPU here: BENDR at its lowest processing resolution
  // leaves CUTR room to record the passage
  await bendr.waitForFunction(() => typeof (window as unknown as { setProcRes?: unknown }).setProcRes === 'function' || typeof (0, eval)('typeof setProcRes') === 'string');
  await bendr.evaluate(() => (0, eval)('setProcRes(360)'));
  // linked, loaded, and every file arrived (BENDR asked for nothing it is still missing)
  await bendr.waitForFunction(() => {
    const g = (s: string) => (0, eval)(s) as unknown;
    const link = g('link') as { state: string };
    const pr = g('perfRec') as { data: unknown[] };
    return link.state === 'on' && pr.data.length > 0 && (g('mediaMissing') as () => unknown[])().length === 0;
  }, null, { timeout: 180_000 });
  // the fragment carrying the session is gone from BENDR's address
  expect(new URL(bendr.url()).hash).toBe('');
  const got = await bendr.evaluate(() => {
    const api = (window as unknown as { BENDR_API: { take: { info(): Record<string, unknown>; marks(): unknown[] }; media: { list(): { hash: string; name: string }[] } } }).BENDR_API;
    return { info: api.take.info(), marks: api.take.marks().length, media: api.media.list().map((m) => m.name) };
  });
  expect(got.info.perfV).toBe(2);
  expect(got.info.sources as number).toBeGreaterThanOrEqual(4);
  expect(got.info.grade).toBe(true);
  expect(got.info.guard).toBe(true);
  expect(got.info.audio).toBe(true);
  expect(got.marks).toBeGreaterThanOrEqual(4);
  expect(got.media).toEqual(expect.arrayContaining(['clip.webm', 'still.png']));
  // a first visit to BENDR shows its flashing-safety notice; a user acknowledges it
  const ok = bendr.locator('#frOk');
  if (await ok.isVisible()) await ok.click();
  if (SHOTS) {
    await bendr.mouse.move(900, 300);
    await bendr.waitForTimeout(1200);
    await bendr.screenshot({ path: 'test-results/shot-bendr-linked-take.png' });
  }

  // ---- EDIT in BENDR: the grade's saturation to nothing, across the whole take
  await bendr.evaluate(() => {
    const api = (window as unknown as { BENDR_API: { transport: { stop(): void }; setParam(id: string, v: number): number; take: { clearKey(k: string): void; lane(k: string): unknown[] } } }).BENDR_API;
    api.transport.stop();
    api.setParam('gradeSat', 0);
    api.take.clearKey('M:gradeSat');
  });
  // ---- RETURN (BENDR's own button, in its header while linked)
  await bendr.locator('#btnLinkHdr').click();
  await expect(page.locator('.mdialog', { hasText: 'RETURN FROM BENDR' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.mdialog')).toContainText('the GRADE');
  if (SHOTS) await page.locator('.mdialog').screenshot({ path: 'test-results/shot-return-dialog.png' });
  await page.locator('.mdialog label', { hasText: 'APPLY AS PERFORMANCE OVERLAY' }).click();
  await page.locator('.mdialog .mbutton.default').click();
  await page.waitForFunction(() => (window.cutr.project.performances ?? []).length === 1);

  // ---- VERIFY
  const after = await frames(probe);
  const perf = await page.evaluate(() => window.cutr.project.performances![0]!);
  expect(perf.mode).toBe('overlay');
  expect(perf.keys).toContain('M:gradeSat');
  // 1. the edit survives: inside the passage the grade has no saturation
  for (const i of [0, 1, 2]) expect(JSON.parse(after[i]!).finish.sat).toBe(0);
  expect(JSON.parse(before[1]!).finish.sat).toBeGreaterThan(1);
  // 2. unrelated shots are unchanged, and the arrangement underneath is untouched
  expect(after[3]).toBe(before[3]);
  expect(after[4]).toBe(before[4]);
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project.scenes))).toBe(scenesBefore);
  // 3. the overlay bypasses: COMPARE plays the original exactly
  await menu(page, 'BENDR', 'Compare: Bypass Performances');
  expect(await frames(probe)).toEqual(before);
  await menu(page, 'BENDR', 'Compare: Bypass Performances');
  expect(await frames(probe)).toEqual(after);
  // 6. a rendered still has the edit (inside: grey; outside: still colourful)
  const chroma = await page.evaluate(async ({ ts, fn }) => {
    const m = '/src/render/exporter.ts';
    const ex = (await import(/* @vite-ignore */ m)) as typeof import('../src/render/exporter');
    const app = window.cutr;
    const measure = (0, eval)(fn) as (b: Blob) => Promise<number>;
    await app.claimEngine();
    try {
      const out: number[] = [];
      for (const t of ts) out.push(await measure(await ex.renderStill(app.driver!, app.timeline, t, app.project.output.fps, 320, 180, 1)));
      return out;
    } finally { app.releaseEngine(); }
  }, { ts: [mid, outside[0]!], fn: CHROMA });
  expect(chroma[0]!).toBeLessThan(2);
  expect(chroma[1]!).toBeGreaterThan(10);
  if (SHOTS) {
    await menu(page, 'BENDR', 'Performances…');
    await page.waitForTimeout(300);
    await page.locator('.mdialog').screenshot({ path: 'test-results/shot-performances.png' });
    await page.locator('.mdialog .mbutton.default').click();
    await page.evaluate((t) => window.cutr.preview.seek(t), mid);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: 'test-results/shot-cutr-after-return.png' });
  }
  // 4. undo takes the whole return back in one step; redo brings it again
  await page.evaluate(() => window.cutr.undo());
  expect(await page.evaluate(() => (window.cutr.project.performances ?? []).length)).toBe(0);
  expect(await frames(probe)).toEqual(before);
  await page.evaluate(() => window.cutr.redo());
  expect(await frames(probe)).toEqual(after);
  // 5. save and reopen: format 3, the performance and the picture are the same
  const reopened = await page.evaluate(async () => {
    const m = '/src/project/io.ts';
    const io = (await import(/* @vite-ignore */ m)) as typeof import('../src/project/io');
    const text = io.serializeProject(window.cutr.project);
    await window.cutr.parseAndOpen(text);
    return { version: JSON.parse(text).version as number, n: (window.cutr.project.performances ?? []).length };
  });
  expect(reopened).toEqual({ version: 3, n: 1 });
  expect(await frames(probe)).toEqual(after);

  // ---- sending again sends no file twice (BENDR holds them, by hash)
  const again = await page.evaluate(async (sp) => {
    const m = '/src/bendr/handoff.ts';
    const h = (await import(/* @vite-ignore */ m)) as typeof import('../src/bendr/handoff');
    const r = await h.capturePerformance(window.cutr, sp, undefined, undefined, window.cutr.timeline, { preroll: false });
    const link = (window as unknown as { cutrLink: import('../src/bendr/link').BendrLink }).cutrLink;
    return link.send(r.patch, 'again');
  }, span);
  expect(again.sent).toBe(0);
  expect(again.skipped).toBeGreaterThanOrEqual(2);

  // ---- an old (version 1) BENDR take still loads and plays in this BENDR
  const legacy = await bendr.evaluate(() => {
    const api = (window as unknown as { BENDR_API: { loadPatch(p: unknown): unknown; transport: { play(): void; state(): { mode: string } } } }).BENDR_API;
    api.loadPatch({ app: 'bendr', v: 5, perfTake: [{ t: 0, v: { 'A:hue': 0.2, '#mix': 1 } }, { t: 0.5, v: { 'A:hue': 0.6 } }], perfLen: 1 });
    api.transport.play();
    const pr = (0, eval)('perfRec') as { v: number; data: unknown[] };
    return { v: pr.v, frames: pr.data.length, mode: api.transport.state().mode };
  });
  expect(legacy).toEqual({ v: 1, frames: 2, mode: 'play' });

  // closing BENDR ends the link; the file route still works
  await bendr.close();
  await page.waitForFunction(() => (window as unknown as { cutrLink: { state: string } }).cutrLink.state === 'off', null, { timeout: 10_000 });
  expect(errors).toEqual([]);
});

test('the link refuses what it should: another origin, another window, another session', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { cutrLink?: unknown }).cutrLink);
  const r = await page.evaluate(async () => {
    const m = '/src/bendr/link.ts';
    const L = (await import(/* @vite-ignore */ m)) as typeof import('../src/bendr/link');
    return {
      prod: L.bendrOriginAllowed('https://bendr.allmyfriendsaresynths.com'),
      pages: L.bendrOriginAllowed('https://clickysteve.github.io'),
      evil: L.bendrOriginAllowed('https://evil.example'),
      sub: L.bendrOriginAllowed('https://bendr.allmyfriendsaresynths.com.evil.example'),
      local: L.bendrOriginAllowed('http://localhost:5221'),
      url: L.bendrUrl(),
    };
  });
  expect(r).toEqual({ prod: true, pages: true, evil: false, sub: false, local: true, url: 'https://bendr.allmyfriendsaresynths.com/' });
  // a forged message (right shape, wrong window and session) is ignored
  const st = await page.evaluate(async () => {
    const link = (window as unknown as { cutrLink: { state: string } }).cutrLink;
    window.postMessage({ proto: 'bendr-link/1', session: 'x'.repeat(32), type: 'patch-return', patch: { app: 'bendr', perfTake: [{ t: 0, v: {} }] } }, '*');
    await new Promise((r) => setTimeout(r, 200));
    return { state: link.state, dialog: !!document.querySelector('.mdialog') };
  });
  expect(st).toEqual({ state: 'off', dialog: false });
});
