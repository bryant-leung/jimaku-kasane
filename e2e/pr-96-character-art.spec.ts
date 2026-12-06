/**
 * Character art: Ibuki cut out beside the popup title, Botan peeking at its foot, and both in the
 * notebook's empty state. Both load from the extension and are decorative (empty alt).
 *
 * Run: npm run test:e2e -- e2e/pr-96-character-art.spec.ts
 */
import { SITE, expect, openPopup, setLocal, test } from './fixtures/extension';

const loaded = (img: import('@playwright/test').Locator) =>
  img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);

test('the popup shows the avatar beside the title, and the empty notebook shows the still', async ({ context, extensionId }) => {
  await setLocal(context, {});
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  const avatar = popup.locator('#art-ibuki');
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute('alt', '');
  expect(await loaded(avatar)).toBe(true);
  expect(await loaded(popup.locator('#art-botan'))).toBe(true);
  await expect(popup.locator('h1')).toBeVisible();
  expect((await popup.locator('body').boundingBox())!.width).toBeGreaterThanOrEqual(420);

  const [nb] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Open notebook' }).click()]);
  await expect(nb.getByText('Nothing here yet.', { exact: false })).toBeVisible();
  for (const who of ['ibuki', 'botan']) {
    const art = nb.locator(`#empty .${who}`);
    await expect(art).toBeVisible();
    await expect(art).toHaveAttribute('alt', '');
    expect(await loaded(art)).toBe(true);
  }
});
