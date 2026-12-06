/**
 * Subtitles switch off only for a tab whose episode has no file on Jimaku; every other tab and the
 * next episode stay on.
 *
 * Run: npm run test:e2e -- e2e/pr-71-auto-off-per-tab.spec.ts
 */
import type { BrowserContext, Page } from '@playwright/test';
import { DOWNLOAD_URL_18, FAKE_KEY, mockApis, type FakeOptions } from './fixtures/apis';
import { PLAYER, SITE, expect, openPopup, overlayIn, setJimakuKey, setLocal, setTime, test } from './fixtures/extension';

const SERVER = 'http://127.0.0.1:8765';
/** Ep 44 on the site (Jimaku ep 17) and ep 45 (Jimaku ep 18). */
const EP44 = `${SITE}/pahe`;
const EP45 = `${SITE}/pahe-45`;

async function setup(context: BrowserContext, opts: FakeOptions): Promise<void> {
  await mockApis(context, opts);
  await context.route(`${SERVER}/**`, (route) => route.abort('connectionrefused'));
  await setJimakuKey(context, FAKE_KEY);
}
async function open(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const box = (popup: Page) => popup.getByLabel('Show Japanese subtitles');
const line = (page: Page) => overlayIn(page.frameLocator(`iframe[src^="${PLAYER}"]`));
async function showsALine(page: Page): Promise<void> {
  await setTime(page.frame({ url: /player\.test/ })!, 2);
  await expect(line(page)).toHaveText(/./);
}

test.describe('auto off is per tab', () => {
  // P71-1
  test('a video page with no episode number stays on', async ({ context, extensionId }) => {
    await setup(context, {});
    const popup = await openPopup(context, extensionId, await open(context, `${SITE}/watch`));
    await expect(popup.getByText(/^Auto: No episode number/)).toBeVisible();
    await popup.waitForTimeout(1000);
    await expect(box(popup)).toBeChecked();
  });

  // P71-2
  test('a show AniList does not know stays on', async ({ context, extensionId }) => {
    await setup(context, {});
    const popup = await openPopup(context, extensionId, await open(context, `${SITE}/unknown`));
    await expect(popup.getByText(/not found on AniList/)).toBeVisible();
    await popup.waitForTimeout(1000);
    await expect(box(popup)).toBeChecked();
  });

  // P71-3
  test('a failed Jimaku download stays on', async ({ context, extensionId }) => {
    await setup(context, { failDownload: DOWNLOAD_URL_18 });
    const popup = await openPopup(context, extensionId, await open(context, EP45));
    await expect(popup.getByText(/^Auto: .*(500|failed)/i)).toBeVisible();
    await popup.waitForTimeout(1000);
    await expect(box(popup)).toBeChecked();
  });

  // P71-4
  test('after an episode with no file, the next episode loads by itself', async ({ context, extensionId }) => {
    await setup(context, { noEp17: true });
    const page = await open(context, EP44);
    const popup = await openPopup(context, extensionId, page);
    await expect(box(popup)).not.toBeChecked({ timeout: 15_000 });
    await page.bringToFront();
    await page.goto(EP45);
    await expect(popup.getByText(/^Auto: Loaded .* ep 18 from Jimaku/)).toBeVisible({ timeout: 15_000 });
    await expect(box(popup)).toBeChecked();
    await showsALine(page);
  });

  // P71-5
  test('a tab with no file leaves another tab on', async ({ context, extensionId }) => {
    await setup(context, { noEp17: true });
    const has = await open(context, EP45);
    const hasPopup = await openPopup(context, extensionId, has);
    await expect(hasPopup.getByText(/^Auto: Loaded .* ep 18 from Jimaku/)).toBeVisible({ timeout: 15_000 });
    const nonePopup = await openPopup(context, extensionId, await open(context, EP44));
    await expect(box(nonePopup)).not.toBeChecked({ timeout: 15_000 });
    await expect(box(hasPopup)).toBeChecked();
    await has.bringToFront();
    await showsALine(has);
  });

  // P71-6
  test("moving to an episode with no file removes the last episode's lines", async ({ context, extensionId }) => {
    await setup(context, { noEp17: true });
    const page = await open(context, EP45);
    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByText(/^Auto: Loaded .* ep 18 from Jimaku/)).toBeVisible({ timeout: 15_000 });
    await page.bringToFront();
    await page.goto(EP44);
    await expect(box(popup)).not.toBeChecked({ timeout: 15_000 });
    await expect(popup.getByText('No subtitles loaded')).toBeVisible();
    await setTime(page.frame({ url: /player\.test/ })!, 2);
    await popup.waitForTimeout(1000); // an empty overlay passes at once: give a left-over line time to draw
    await expect(line(page)).toHaveText('');
  });

  // P71-8
  test('ticking the box on a tab with no file leaves it unticked and your switch on', async ({ context, extensionId }) => {
    await setup(context, { noEp17: true });
    const popup = await openPopup(context, extensionId, await open(context, EP44));
    await expect(box(popup)).not.toBeChecked({ timeout: 15_000 });
    await box(popup).click();
    await expect(box(popup)).not.toBeChecked();
    const next = await open(context, EP45);
    await expect(box(await openPopup(context, extensionId, next))).toBeChecked();
    await showsALine(next);
  });

  // P71-7
  test('an off switch stored by the old automatic toggle is ignored', async ({ context, extensionId }) => {
    await setup(context, {});
    await setLocal(context, { enabled: false });
    const page = await open(context, EP45);
    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByText(/^Auto: Loaded .* ep 18 from Jimaku/)).toBeVisible({ timeout: 15_000 });
    await expect(box(popup)).toBeChecked();
  });
});
