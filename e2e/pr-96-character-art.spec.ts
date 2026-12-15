/**
 * Character art: Ibuki cut out in the popup's header with petal, cup and sparkle decorations, and in
 * the notebook's empty state. The notebook has a spring backdrop, and a character stands in its empty right margin on wide windows, and sakura petals fall behind the page unless reduced motion is on. Everything loads from the extension, is decorative (empty alt) and stays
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
  const pointer = nb.locator('#art-pointer');
  await nb.setViewportSize({ width: 1000, height: 800 });
  await expect(pointer).toBeHidden(); // too narrow: it would cover the page
  await nb.setViewportSize({ width: 1700, height: 800 });
  await expect(pointer).toBeVisible();
  await expect(pointer).toHaveAttribute('alt', '');
  expect(await loaded(pointer)).toBe(true);
  await nb.setViewportSize({ width: 1480, height: 800 }); // the narrowest width it shows at
  const [page_, fig] = [await nb.locator('body').boundingBox(), await pointer.boundingBox()];
  expect(fig!.x).toBeGreaterThanOrEqual(page_!.x + page_!.width); // clear of the page content
  await nb.setViewportSize({ width: 1700, height: 800 });
  expect((await pointer.boundingBox())!.width).toBeGreaterThan(fig!.width); // larger when there is room
  expect(await nb.evaluate(() => getComputedStyle(document.documentElement).backgroundImage)).toContain('gradient');
  const fall = nb.locator('#fall');
  await expect(fall).toBeVisible(); // motion allowed: sakura fall behind the page
  expect(await fall.locator('i').count()).toBe(14);
  expect(await fall.locator('i').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('fall');
  await nb.emulateMedia({ reducedMotion: 'reduce' });
  await expect(fall).toBeHidden(); // reduced motion: only the still petals
});
