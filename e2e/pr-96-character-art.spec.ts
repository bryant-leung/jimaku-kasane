/**
 * Character art: Ibuki's avatar beside the popup title, and the Botan and Ibuki still in the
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
  const avatar = popup.locator('.brand img');
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute('alt', '');
  expect(await loaded(avatar)).toBe(true);
  await expect(popup.locator('h1')).toBeVisible();

  const [nb] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Open notebook' }).click()]);
  await expect(nb.getByText('Nothing here yet.', { exact: false })).toBeVisible();
  const still = nb.locator('#empty img');
  await expect(still).toBeVisible();
  await expect(still).toHaveAttribute('alt', '');
  expect(await loaded(still)).toBe(true);
});
