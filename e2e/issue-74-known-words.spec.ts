/**
 * Known words: "I know this" on the dictionary card, known words lose their underline, and the
 * list can be exported and imported from the notebook page (it is kept in the learned list, which
 * the backup already covers).
 *
 * Run: npm run test:e2e -- e2e/issue-74-known-words.spec.ts
 */
import type { BrowserContext } from '@playwright/test';
import { SITE, expect, extensionWorker, loadFile, openPopup, overlayIn, setLocal, test } from './fixtures/extension';

const LINE = '漠然とした気持ちを弄んでいる'; // two underlined words: 漠然 and 弄ぶ
const srt = `1\n00:00:00,000 --> 00:01:00,000\n${LINE}\n`;
const LEARNED = 'notebookLearned';
const card = (page: import('@playwright/test').Page) => page.getByRole('dialog', { name: 'Dictionary' });

async function learned(context: BrowserContext): Promise<string[]> {
  const sw = await extensionWorker(context);
  return sw.evaluate(async (key) => {
    const storage = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, string[]>> } } } })
      .chrome.storage.local;
    return (await storage.get(key))[key] ?? [];
  }, LEARNED);
}

async function showLine(context: BrowserContext, extensionId: string) {
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'line.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await page.bringToFront();
  await expect(overlayIn(page).locator('.w').first()).toBeVisible({ timeout: 10_000 });
  return page;
}

test.describe('known words', () => {
  test('I know this saves the word, drops its underline and stays after a reload', async ({ context, extensionId }) => {
    const page = await showLine(context, extensionId);
    await expect(overlayIn(page).locator('.w.mark')).toHaveCount(2);
    await overlayIn(page).locator('.w', { hasText: '弄' }).click();
    await card(page).getByRole('button', { name: 'I know this' }).click();
    await expect(card(page).getByRole('button', { name: 'Known' })).toBeDisabled();
    await expect(overlayIn(page).locator('.w.mark')).toHaveCount(1);
    expect(await learned(context)).toEqual(['弄ぶ']);
    await page.reload();
    await expect(overlayIn(page).locator('.w').first()).toBeVisible({ timeout: 10_000 });
    await expect(overlayIn(page).locator('.w.mark')).toHaveCount(1);
  });

  test('a word already known has no underline, and its card says Known', async ({ context, extensionId }) => {
    await setLocal(context, { [LEARNED]: ['弄ぶ'] });
    const page = await showLine(context, extensionId);
    await expect(overlayIn(page).locator('.w.mark')).toHaveCount(1);
    await overlayIn(page).locator('.w', { hasText: '弄' }).click();
    await expect(card(page).getByRole('button', { name: 'Known' })).toBeDisabled();
  });

  test('the notebook exports known words and imports a list, adding only new ones', async ({ context, extensionId }) => {
    await setLocal(context, { [LEARNED]: ['食べる', '見る'] });
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    const download = nb.waitForEvent('download');
    await nb.getByRole('button', { name: 'Export known words' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^jimaku-kasane-known-words-.*\.txt$/);
    expect(await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8')).toBe('食べる\n見る\n');

    const list = ['走る', '食べる', '', '  ', 'あ'.repeat(41), '見る  ', '走る'].join('\r\n');
    await nb.getByLabel('Import known words').setInputFiles({ name: 'mine.txt', mimeType: 'text/plain', buffer: Buffer.from(list) });
    await expect(nb.locator('#export-status')).toHaveText('Imported 1 new known word (2 already known).');
    expect(await learned(context)).toEqual(['食べる', '見る', '走る']);
  });
});
