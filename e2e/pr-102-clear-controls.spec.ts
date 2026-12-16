/**
 * The Japanese line sits above the player's own control bar while it shows, so it never covers
 * the seek bar, and drops back to the bottom when the bar hides.
 *
 * Run: npm run test:e2e -- e2e/pr-102-clear-controls.spec.ts
 */
import { SITE, expect, loadFile, openPopup, overlayIn, test } from './fixtures/extension';

const srt = '1\n00:00:00,000 --> 00:01:00,000\n漠然とした気持ち\n';

async function setup(page: import('@playwright/test').Page, context: Parameters<typeof openPopup>[0], extensionId: string) {
  await page.goto(`${SITE}/controls`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'line.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await page.bringToFront();
  const word = overlayIn(page).locator('.w', { hasText: '漠然' });
  await expect(word).toBeVisible({ timeout: 10_000 });
  return word;
}

const barTop = (page: import('@playwright/test').Page) => page.locator('#bar').evaluate((e) => e.getBoundingClientRect().top);

test.describe('subtitle clears the player controls', () => {
  test('with the control bar showing, the line sits above it', async ({ context, extensionId }) => {
    const page = await context.newPage();
    const word = await setup(page, context, extensionId);
    await expect.poll(async () => (await word.boundingBox())!.y + (await word.boundingBox())!.height).toBeLessThanOrEqual(await barTop(page));
  });

  test('with the control bar hidden, the line drops back to the bottom edge', async ({ context, extensionId }) => {
    const page = await context.newPage();
    const word = await setup(page, context, extensionId);
    await page.locator('#bar').evaluate((e) => ((e as HTMLElement).style.opacity = '0'));
    await expect.poll(async () => (await word.boundingBox())!.y + (await word.boundingBox())!.height).toBeGreaterThan(await barTop(page));
  });
});
