/**
 * Character art: Ibuki cut out in the popup's header with petal, cup and sparkle decorations, and in
 * the notebook's empty state. The notebook has a spring backdrop, and two characters stand in its empty right margin on wide windows. Everything loads from the extension, is decorative (empty alt) and stays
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
  const pointer = nb.locator('#art-pointer');
  await nb.setViewportSize({ width: 1000, height: 800 });
  await expect(pointer).toBeHidden(); // too narrow: they would cover the page
  await expect(nb.locator('#art-botan')).toBeHidden();
  await nb.setViewportSize({ width: 1700, height: 800 });
  await expect(pointer).toBeVisible();
  await expect(pointer).toHaveAttribute('alt', '');
  expect(await loaded(pointer)).toBe(true);
  await nb.setViewportSize({ width: 1480, height: 800 }); // the narrowest width they show at, smaller there
  const tight = [await nb.locator('body').boundingBox(), await pointer.boundingBox()];
  expect(tight[1]!.x).toBeGreaterThanOrEqual(tight[0]!.x + tight[0]!.width);
  await expect(nb.locator('#art-botan')).toBeVisible();
  await nb.setViewportSize({ width: 1700, height: 800 });
  const botan = nb.locator('#art-botan');
  await expect(botan).toBeVisible();
  expect(await loaded(botan)).toBe(true);
  const [page_, fig, peek] = [await nb.locator('body').boundingBox(), await pointer.boundingBox(), await botan.boundingBox()];
  expect(fig!.x).toBeGreaterThanOrEqual(page_!.x + page_!.width); // clear of the page content
  expect(peek!.x).toBeGreaterThanOrEqual(fig!.x + fig!.width); // and of each other
  expect(await nb.evaluate(() => getComputedStyle(document.documentElement).backgroundImage)).toContain('gradient');
});
