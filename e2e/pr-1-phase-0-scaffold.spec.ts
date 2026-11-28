/**
 * Phase 0 scaffold: extension loads in Chromium and mounts an overlay over <video>.
 * Covers: service worker boots, overlay in top frame, overlay in cross-origin iframe,
 * no overlay without video, popup renders.
 *
 * Run: npm run test:e2e -- e2e/pr-1-phase-0-scaffold.spec.ts
 */
import { test, expect, SITE, PLAYER, loadFile, openPopup } from './fixtures/extension';

// P0-01
test('extension service worker starts', async ({ extensionId }) => {
  expect(extensionId).toMatch(/^[a-p]{32}$/);
});

// P0-02
test('overlay mounts over a video in the top frame', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${SITE}/watch`);
  await loadFile(await openPopup(context, extensionId, page), 'sample.srt'); // subtitles found → switched on
  await expect(page.getByRole('status', { name: 'Japanese subtitles' })).toHaveCount(1) /* attached; empty until subtitles load */;
});

// P0-03
test('overlay mounts over a video inside a cross-origin iframe', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${SITE}/embed`);
  await loadFile(await openPopup(context, extensionId, page), 'sample.srt'); // subtitles found → switched on
  const player = page.frameLocator(`iframe[src^="${PLAYER}"]`);
  await expect(player.getByRole('status', { name: 'Japanese subtitles' })).toHaveCount(1) /* attached; empty until subtitles load */;
});

// P0-04
test('no overlay on a page without video', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${SITE}/novideo`);
  await expect(page.getByRole('heading', { name: 'Just text' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Japanese subtitles' })).toHaveCount(0);
});

// P0-05
test('popup renders with version', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByRole('heading', { name: 'JimakuKasane 字幕重ね' })).toBeVisible();
  await expect(page.getByText(/^Version \d/)).toBeVisible();
});
