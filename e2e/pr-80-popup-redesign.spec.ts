/**
 * Popup redesign: site switch, light/dark theme, "Now watching" card, timing block, section order
 * and the new-words preview. One test per scope item.
 *
 * Run: npm run test:e2e -- e2e/pr-80-popup-redesign.spec.ts
 * (POPUP_SHOTS=<dir> also keeps the light and dark screenshots there.)
 */
import path from 'node:path';
import type { Page } from '@playwright/test';
import { FAKE_KEY, mockApis } from './fixtures/apis';
import { SITE, expect, extensionWorker, loadFile, openPopup, setJimakuKey, setLocal, test } from './fixtures/extension';

const SERVER = 'http://127.0.0.1:8765';
const srt = ['漠然とした気持ち', '弄んでいる', '曖昧な返事', '漠然と考える']
  .map((t, i) => `${i + 1}\n00:00:0${i * 2},000 --> 00:00:0${i * 2 + 2},000\n${t}\n`)
  .join('\n');
const episodeFile = { name: 'ep.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) };

/** WCAG contrast ratio of two of the popup's :root colours, as the current colour scheme sets them. */
const contrast = (popup: Page, a: string, b: string) =>
  popup.evaluate(([x, y]) => {
    const lum = (name: string) => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = `var(${name})`; // resolves any notation to rgb()
      const rgb = getComputedStyle(probe).color.match(/\d+/g)!;
      probe.remove();
      const [r, g, bl] = rgb.slice(0, 3).map((c) => {
        const v = Number(c) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [hi, lo] = [lum(x!), lum(y!)].sort((m, n) => n - m);
    return (hi! + 0.05) / (lo! + 0.05);
  }, [a, b]);

test.describe('popup redesign', () => {
  test('1 the site switch is hidden without a site, and "Enabled on <site>" keeps the disabled list', async ({
    context,
    extensionId,
  }) => {
    const chromePage = await context.newPage();
    await chromePage.goto('chrome://version');
    const bare = await openPopup(context, extensionId, chromePage);
    await expect(bare.getByLabel('Show Japanese subtitles')).toBeVisible();
    await expect(bare.locator('#site-row')).toBeHidden();

    await setLocal(context, { disabledSites: ['other.test', 'anime-site.test'] }); // stored by older versions
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    const box = popup.getByLabel('Enabled on anime-site.test');
    await expect(box).not.toBeChecked();
    const stored = async () =>
      (await extensionWorker(context)).evaluate(async () => {
        const c = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome;
        return (await c.storage.local.get('disabledSites')).disabledSites;
      });
    await box.check();
    await expect.poll(stored).toEqual(['other.test']);
    await box.uncheck();
    await expect.poll(stored).toEqual(['other.test', 'anime-site.test']);
  });

  test('2 light and dark follow the system, with AA contrast, visible focus and no inline styles', async ({
    context,
    extensionId,
  }, testInfo) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, episodeFile);
    await expect(popup.locator('#new-words')).toBeVisible({ timeout: 15_000 });
    await expect(popup.locator('body [style]')).toHaveCount(0);
    await popup.setViewportSize({ width: 340, height: 600 });
    const backgrounds: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      await popup.emulateMedia({ colorScheme: scheme });
      backgrounds.push(await popup.evaluate(() => getComputedStyle(document.body).backgroundColor));
      for (const fg of ['--fg', '--muted', '--accent', '--error']) {
        for (const bg of ['--bg', '--panel']) expect(await contrast(popup, fg, bg), `${scheme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      const dir = process.env.POPUP_SHOTS;
      await popup.screenshot({ fullPage: true, path: dir ? path.join(dir, `popup-${scheme}.png`) : testInfo.outputPath(`popup-${scheme}.png`) });
    }
    expect(backgrounds[0]).not.toBe(backgrounds[1]);
    await popup.keyboard.press('Tab');
    expect(await popup.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid');
  });

  test('3 "Now watching" names the episode, source and file, or why there is none and what next', async ({
    context,
    extensionId,
  }) => {
    await mockApis(context, { noEp17: true });
    await context.route(`${SERVER}/**`, (route) => route.abort('connectionrefused'));
    await setJimakuKey(context, FAKE_KEY);
    const card = (popup: Page) => popup.getByRole('region', { name: 'Now watching' });

    const has = await context.newPage();
    await has.goto(`${SITE}/pahe-45`);
    const popup = await openPopup(context, extensionId, has);
    await expect(card(popup)).toContainText('Mission: Yozakura Family Season 2 Part 2 · Episode 45', { timeout: 15_000 });
    await expect(card(popup).getByText('Source: Jimaku')).toBeVisible({ timeout: 15_000 });
    await expect(popup.locator('#status')).toHaveText(/^Loaded .+ \(\d+ cues\)$/);
    await expect(popup.locator('#auto')).toHaveAttribute('role', 'status');
    await expect(popup.locator('#failure')).toBeHidden();

    const none = await context.newPage();
    await none.goto(`${SITE}/pahe`);
    const missing = await openPopup(context, extensionId, none);
    await expect(missing.locator('#failure')).toContainText('No file on Jimaku for this episode', { timeout: 15_000 });
    await expect(missing.locator('#failure')).toContainText('Next: check again later');
    await expect(missing.getByLabel('Show Japanese subtitles')).not.toBeChecked(); // PR #71
    await loadFile(missing, 'sample.srt');
    await expect(card(missing).getByText('Source: your file')).toBeVisible();
    await expect(missing.locator('#failure')).toBeHidden();

    const unknown = await context.newPage();
    await unknown.goto(`${SITE}/unknown`);
    await expect((await openPopup(context, extensionId, unknown)).locator('#failure')).toContainText('AniList does not know this show', { timeout: 15_000 });

    const plain = await context.newPage();
    await plain.goto(`${SITE}/watch`);
    await expect((await openPopup(context, extensionId, plain)).locator('#failure')).toContainText('No episode detected', { timeout: 15_000 });

    await setJimakuKey(context, 'wrong');
    const refused = await context.newPage();
    await refused.goto(`${SITE}/pahe-dash`);
    await expect((await openPopup(context, extensionId, refused)).locator('#failure')).toContainText('Your API key was rejected', { timeout: 15_000 });

    const own = await context.newPage();
    await own.goto(`${SITE}/track-ep`);
    await expect(card(await openPopup(context, extensionId, own)).getByText('Source: page')).toBeVisible({ timeout: 15_000 });
  });

  test('4 timing is hidden with a hint until subtitles are loaded', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    const hint = popup.getByText('Offset and auto-sync appear once subtitles are loaded.');
    await expect(hint).toBeVisible();
    await expect(popup.locator('#offset-controls')).toBeHidden();
    await loadFile(popup, 'sample.srt');
    await expect(popup.getByRole('button', { name: '+1s', exact: true })).toBeVisible();
    await expect(hint).toBeHidden();
    await expect(popup.locator('#offset')).not.toHaveAttribute('aria-label');
  });

  test('5 sections in order, extras collapsed, settings grouped, about 340px wide', async ({ context, extensionId }) => {
    await setLocal(context, { savedCards: Array.from({ length: 128 }, (_, i) => ({ id: String(i), line: 'a', source: 's', savedAt: '2026-01-01' })) });
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    expect(await popup.locator('body > section h2, body > details > summary').allTextContents()).toEqual([
      'Now watching', 'Study', 'Timing', 'Load a file manually', 'Shortcuts', 'History', 'Settings',
    ]);
    await expect(popup.locator('details[open]')).toHaveCount(0);
    expect(await popup.evaluate(() => document.body.getBoundingClientRect().width)).toBe(340);
    const saved = popup.getByText('Saved for review: 128');
    await expect(saved).toBeVisible();
    expect((await saved.boundingBox())!.height).toBeLessThan(24); // one line
    await popup.getByText('Shortcuts', { exact: true }).click();
    await expect(popup.locator('#shortcuts').getByRole('row')).toHaveCount(6);
    await popup.getByText('Settings', { exact: true }).click();
    expect(await popup.locator('#settings legend').allTextContents()).toEqual(['Source', 'Appearance', 'Vocabulary']);
  });

  test('6 the new words of the episode are listed with reading, meaning and level, collapsed', async ({
    context,
    extensionId,
  }) => {
    await setLocal(context, { notebookPerEpisode: 2 });
    const page = await context.newPage();
    await page.goto(`${SITE}/watch`);
    const popup = await openPopup(context, extensionId, page);
    const box = popup.locator('#new-words');
    await expect(box).toBeHidden(); // empty state
    await loadFile(popup, episodeFile);
    await expect(box).toBeVisible({ timeout: 15_000 });
    const items = box.getByRole('listitem');
    await expect(items.first()).toBeHidden(); // collapsed
    await popup.getByText('New words this episode').click();
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText('漠然');
    await expect(items.first()).toContainText(/ばくぜん · N1.+/);
    await popup.waitForTimeout(3500); // one more 3 s poll must not close or duplicate the list
    await expect(items.first()).toBeVisible(); // stays open
    await expect(items).toHaveCount(2);
  });
});
