/**
 * Character art: Ibuki cut out in the popup's header with petal, cup and sparkle decorations, and in
 * the notebook's empty state. Everything loads from the extension, is decorative (empty alt) and stays
 * clear of the title.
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
  const decor = popup.locator('.brand img, .petals');
  for (const img of await popup.locator('.brand img').all()) {
    await expect(img).toHaveAttribute('alt', '');
    expect(await loaded(img), await img.getAttribute('id') ?? '').toBe(true);
  }
  expect(await decor.count()).toBeGreaterThan(5);
  const [title, box] = [await popup.locator('h1').boundingBox(), await avatar.boundingBox()];
  expect(title!.x + title!.width).toBeLessThanOrEqual(box!.x);
  await expect(popup.locator('h1')).toBeVisible();
  expect((await popup.locator('body').boundingBox())!.width).toBeGreaterThanOrEqual(420);

  const [nb] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Open notebook' }).click()]);
  await expect(nb.getByText('Nothing here yet.', { exact: false })).toBeVisible();
  const art = nb.locator('#empty .ibuki');
  await expect(art).toBeVisible();
  await expect(art).toHaveAttribute('alt', '');
  expect(await loaded(art)).toBe(true);
  await expect(nb.locator('#empty .botan')).toHaveCount(0);
});
