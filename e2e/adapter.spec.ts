import { expect, test } from '@playwright/test';

/** The BENDR adapter on its own (e2e/harness/adapter.html): start, discover, render, determinism, release. */
test('the real BENDR engine starts through the adapter and renders', async ({ page }) => {
  await page.goto('/e2e/harness/adapter.html');
  await page.waitForFunction(() => window.harness && (window.harness.engine || window.harness.error), null, { timeout: 60_000 });
  expect(await page.evaluate(() => window.harness.error)).toBeNull();
  const info = await page.evaluate(() => {
    const e = window.harness.engine!;
    const d = e.info;
    return { version: d.version, params: d.params.length, channels: d.channels };
  });
  expect(info.version).toMatch(/^v39\./);
  expect(info.params).toBe(472);
  expect(info.channels).toEqual(['A', 'B', 'C', 'D']);

  // a test card on channel A, rendered twice from a reset with the same seed: identical pixels
  const shot = async () =>
    page.evaluate(async () => {
      const b = window.harness.engine!.bridge;
      b.resetAll();
      await b.setSource('A', { kind: 'pattern', pattern: 'testcard' });
      b.resetChannel('A', 0);
      const out: number[][] = [];
      for (let i = 0; i < 6; i++) {
        b.setClock('A', i / 30);
        b.seed(1234 + i);
        b.render(i / 30, 1 / 30, i);
        b.unseed();
      }
      out.push(window.harness.grab());
      return out[0]!;
    });
  const a = await shot();
  const b = await shot();
  expect(a[3]).toBeGreaterThan(10); // not a flat frame
  expect(b).toEqual(a);

  // release: the engine's window goes away
  const left = await page.evaluate(() => {
    window.harness.engine!.dispose();
    return document.querySelectorAll('iframe').length;
  });
  expect(left).toBe(0);
});
