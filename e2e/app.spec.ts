import { expect, test } from '@playwright/test';
import { engineFrame, openApp } from './helpers';

test('load a song, press DIRECT, watch it through BENDR', async ({ page }) => {
  await openApp(page);
  const song = await page.evaluate(() => ({ dur: window.cutr.project.song!.duration, bpm: window.cutr.project.tempo.bpm, mode: window.cutr.project.tempo.mode, sections: window.cutr.project.sections.map((s) => s.label) }));
  expect(song.dur).toBeGreaterThan(70);
  expect(Math.abs(song.bpm - 120)).toBeLessThan(0.5);
  expect(song.mode).toBe('grid');
  expect(song.sections.length).toBeGreaterThanOrEqual(5);

  // the DIRECT button, as a person would press it
  await page.locator('.btn.direct').click();
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const gen = await page.evaluate(() => ({ scenes: window.cutr.project.scenes.length, shots: window.cutr.timeline.shots.length, status: window.cutr.status }));
  expect(gen.scenes).toBe(song.sections.length);
  expect(gen.shots).toBeGreaterThan(gen.scenes);
  expect(gen.status).toContain('DIRECT');

  // a frame in the middle of the song: BENDR drew a picture (not black, not flat)
  await page.evaluate(() => window.cutr.preview.seek(30));
  await page.waitForTimeout(1500);
  const f = await engineFrame(page);
  expect(f.mean).toBeGreaterThan(8);
  expect(f.sd).toBeGreaterThan(5);

  // the monitor shows it (the overlay is gone)
  expect(await page.locator('.monitor-overlay').isHidden()).toBe(true);

  // playback follows the audio clock
  await page.locator('.monitor-canvas').click();
  await page.keyboard.press(' ');
  await page.waitForTimeout(2500);
  const play = await page.evaluate(() => ({ playing: window.cutr.preview.playing, t: window.cutr.preview.time, frames: window.cutr.driver!.rendered }));
  expect(play.playing).toBe(true);
  expect(play.t).toBeGreaterThan(31.5);
  await page.keyboard.press(' ');
  expect(await page.evaluate(() => window.cutr.preview.playing)).toBe(false);
});

test('commands, selection, locks and undo work from the UI', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const before = await page.evaluate(() => JSON.stringify(window.cutr.project.scenes));

  // select the second shot, lock it, then REDIRECT: the locked shot survives a new seed
  const id = await page.evaluate(() => {
    const s = window.cutr.timeline.shots[1]!.shot;
    window.cutr.selectShot(s.id);
    return s.id;
  });
  await page.keyboard.press('k');
  expect(await page.evaluate((id) => window.cutr.timeline.shots.find((s) => s.shot.id === id)?.shot.locked, id)).toBe(true);
  const locked = await page.evaluate((id) => JSON.stringify(window.cutr.timeline.shots.find((s) => s.shot.id === id)!.shot), id);
  await page.evaluate(() => window.cutr.clearSelection());
  await page.evaluate(() => window.cutr.command('redirect'));
  const after = await page.evaluate((id) => JSON.stringify(window.cutr.timeline.shots.find((s) => s.shot.id === id)?.shot), id);
  expect(after).toBe(locked);
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project.scenes))).not.toBe(before);

  // undo twice returns to the generated video exactly
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project.scenes))).toBe(before);
  await page.keyboard.press('Control+Shift+z');
  expect(await page.evaluate((id) => window.cutr.timeline.shots.find((s) => s.shot.id === id)?.shot.locked, id)).toBe(true);

  // shortcuts do not fire while typing
  const scenes = await page.evaluate(() => JSON.stringify(window.cutr.project.scenes));
  await page.locator('.num').first().click();
  await page.keyboard.type('d');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => JSON.stringify(window.cutr.project.scenes))).toBe(scenes);
});

test('the timeline: click a shot to select it, shift-drag the ruler for a region', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const box = (await page.locator('.tl-canvas').boundingBox())!;
  const scale = await page.evaluate(() => {
    const el = document.querySelector('.tl-canvas') as HTMLElement;
    return el.getBoundingClientRect().width / el.offsetWidth;
  });
  // shots lane: lanes are ruler 16, audio 40+, structure 18, scenes 16, then shots
  const laneY = await page.evaluate(() => {
    const c = document.querySelector('.tl-canvas') as HTMLElement;
    const h = c.offsetHeight;
    const fixed = 16 + 40 + 18 + 16 + 36 + 14 + 14 + 36;
    const spare = Math.max(0, h - 10 - fixed);
    const audio = 40 + Math.floor(spare * 0.5);
    return { shots: 16 + audio + 18 + 16 + 10, ruler: 8 };
  });
  await page.mouse.click(box.x + (70 + 200) * scale, box.y + laneY.shots * scale);
  const sel = await page.evaluate(() => window.cutr.selection.shots.size);
  expect(sel).toBe(1);

  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + 300 * scale, box.y + laneY.ruler * scale);
  await page.mouse.down();
  await page.mouse.move(box.x + 500 * scale, box.y + laneY.ruler * scale, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const r = await page.evaluate(() => window.cutr.selection.region);
  expect(r).not.toBeNull();
  expect(r!.end - r!.start).toBeGreaterThan(1);
});

test('a project saves and opens again with the same video', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  const out = await page.evaluate(async (url) => {
    const io = (await import(url)) as typeof import('../src/project/io');
    const app = window.cutr;
    const text = io.serializeProject(app.project);
    const scenes = JSON.stringify(app.project.scenes);
    app.newProject();
    await new Promise((r) => setTimeout(r, 200));
    const empty = app.project.scenes.length;
    await app.parseAndOpen(text);
    // the song comes back from this browser's storage
    return { empty, same: JSON.stringify(app.project.scenes) === scenes, audio: !!app.audio, sections: app.project.sections.length };
  }, '/src/project/io.ts');
  expect(out.empty).toBe(0);
  expect(out.same).toBe(true);
  expect(out.audio).toBe(true);
  expect(out.sections).toBeGreaterThan(0);
});

test('the picture check finds a black shot and retakes it', async ({ page }) => {
  // software WebGL on a CI runner is several times slower than a desktop GPU
  test.slow();
  await openApp(page);
  // a fixed seed keeps the amount of rendering (and so the run time) the same every run
  await page.evaluate(() => window.cutr.setSeed(222));
  await page.keyboard.press('d');
  await page.waitForFunction(() => window.cutr.project.scenes.length > 0);
  // after a command it checks the shots the command made: RESHOOT the shortest scene with it on
  await page.evaluate(() => {
    const app = window.cutr;
    app.pictureCheck = true;
    const len = (sc: (typeof app.project.scenes)[number]) => sc.shots.reduce((n, s) => n + s.end - s.start, 0);
    const scene = app.project.scenes.slice(1).reduce((a, b) => (len(b) < len(a) ? b : a));
    app.selectScene(scene.id);
    app.command('reshoot');
  });
  await page.waitForFunction(() => /Picture check/.test(window.cutr.status) && !window.cutr.checking, null, { timeout: 400_000 });
  expect(await page.evaluate(() => window.cutr.status)).toMatch(/RESHOOT.*Picture check: \d+ shots looked at/);
  expect(await page.evaluate(() => window.cutr.history.undoLabel)).toBe('RESHOOT');

  const r = await page.evaluate(async () => {
    const app = window.cutr;
    app.pictureCheck = false;
    // plant a black shot: black type on black, no effects
    const p = JSON.parse(JSON.stringify(app.project)) as typeof app.project;
    // a shot with nothing laid over it (a title or a flash would rightly count as picture)
    const clear = (a: number, b: number) => !p.titles.some((t) => t.start < b && t.end > a) && !p.scenes.some((sc) => sc.events.some((e) => e.time < b && e.time + e.duration > a));
    const sh = p.scenes.flatMap((sc) => sc.shots).find((x) => x.start > 2 && x.end - x.start > 1.5 && clear(x.start - 0.5, x.end))!;
    sh.source = { kind: 'text', text: { body: ' ', ink: '#000000', bg: '#000000' } };
    sh.look.params = {};
    sh.automation = [];
    app.commit(p, 'plant a black shot');
    const res = await app.checkPicture([sh.id]);
    const after = app.project.scenes.flatMap((s) => s.shots).find((s) => s.id === sh.id)!;
    return { res, takeBefore: sh.take, takeAfter: after.take, source: after.source.kind, status: app.status };
  });
  expect(r.res).not.toBeNull();
  expect(r.res!.retaken, JSON.stringify(r)).toBeGreaterThanOrEqual(1);
  expect(r.takeAfter).toBeGreaterThan(r.takeBefore);
  expect(r.res!.faults.find((f) => f.fault === 'black')).toBeUndefined();
  expect(r.status).toMatch(/retaken \(\d+ black/);
  // the check renders small; the preview gets its own raster back afterwards
  const { h, want } = await page.evaluate(() => ({ h: window.cutr.engine!.canvas.height, want: window.cutr.project.output.previewHeight }));
  expect(h).toBe(want);
});

test('footage imports into the pool and its framing is set from the pool window', async ({ page }) => {
  await openApp(page);
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 90;
    const x = c.getContext('2d')!;
    x.fillStyle = '#ff3030';
    x.fillRect(0, 0, 80, 90);
    x.fillStyle = '#ffffff';
    x.fillRect(80, 0, 80, 90);
    return c.toDataURL('image/png').split(',')[1]!;
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'IMPORT…' }).click();
  await (await chooser).setFiles({ name: 'card.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForFunction(() => window.cutr.project.media.length === 1);
  await page.locator('.pool-row').first().click();

  const size = page.getByRole('spinbutton', { name: 'Size (percent)' });
  await size.click();
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  const x = page.getByRole('spinbutton', { name: 'Position X (percent of the frame)' });
  await x.click();
  await page.keyboard.type('-25');
  await page.keyboard.press('Enter');
  const rot = page.getByRole('spinbutton', { name: 'Rotation (degrees)' });
  await rot.focus();
  await page.keyboard.press('ArrowUp');

  const m = await page.evaluate(() => window.cutr.project.media[0]!);
  expect(m.kind).toBe('image');
  expect(m.scale).toBe(2);
  expect(m.x).toBe(-0.25);
  expect(m.y).toBe(0);
  expect(m.rotation).toBe(1);
  await expect(size).toHaveText('200%');
});
