/**
 * Popup type scale: the title is at least 1.25x the body text, so the size hierarchy is not flat.
 *
 * Run: npm run test:e2e -- e2e/pr-94-popup-type-scale.spec.ts
 */
import { expect, openPopup, test, SITE } from './fixtures/extension';

test('the popup title is at least 1.25x the body text size', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${SITE}/watch`);
  const popup = await openPopup(context, extensionId, page);
  const [title, body] = await popup.evaluate(() => [
    parseFloat(getComputedStyle(document.querySelector('h1')!).fontSize),
    parseFloat(getComputedStyle(document.body).fontSize),
  ]);
  expect(title / body).toBeGreaterThanOrEqual(1.25);
});
