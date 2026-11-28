/**
 * "Show Japanese subtitles" follows detection: unticked when no subtitle file is found,
 * ticked when one loads; a manual untick after loading sticks.
 *
 * Run: npm run test:e2e -- e2e/pr-51-auto-toggle-subs.spec.ts
 */
import { FAKE_KEY, mockApis } from './fixtures/apis';
import { PLAYER, SITE, expect, loadFile, openPopup, overlayIn, setJimakuKey, test } from './fixtures/extension';

const SERVER = 'http://127.0.0.1:8765';

test.describe('auto toggle', () => {
  test('unticks the box and removes the overlay when Jimaku has no file', async ({ context, extensionId }) => {
    await mockApis(context, { noFiles: true });
    await context.route(`${SERVER}/**`, (route) => route.abort('connectionrefused'));
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByLabel('Show Japanese subtitles')).not.toBeChecked({ timeout: 15_000 });
    await expect(overlayIn(page)).toHaveCount(0);
  });

  test('ticks the box when a subtitle file loads after nothing was found', async ({ context, extensionId }) => {
    await mockApis(context, { noFiles: true });
    await context.route(`${SERVER}/**`, (route) => route.abort('connectionrefused'));
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    const box = popup.getByLabel('Show Japanese subtitles');
    await expect(box).not.toBeChecked({ timeout: 15_000 });
    await loadFile(popup, 'sample.srt');
    await expect(box).toBeChecked();
    await expect(overlayIn(page.frameLocator(`iframe[src^="${PLAYER}"]`))).toHaveCount(1);
  });

  test('a manual untick after loading stays off', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, 'sample.srt');
    const box = popup.getByLabel('Show Japanese subtitles');
    await expect(box).toBeChecked();
    await box.uncheck();
    await expect(overlayIn(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    await expect(box).not.toBeChecked();
  });
});
