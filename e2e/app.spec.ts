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
