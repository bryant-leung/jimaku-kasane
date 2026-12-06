/**
 * Save for review: S saves the Japanese line on screen; "Save" in the dictionary card saves the
 * word with its reading, meaning and line. Both land in the notebook; old `savedCards` are moved there.
 * Test IDs: docs/archive/TEST_PLAN-2026-11.md P2-S1..P2-S6.
 *
 * Run: npm run test:e2e -- e2e/pr-12-save-lines.spec.ts
 */
import type { BrowserContext, Page } from '@playwright/test';
import { currentCue } from '../extension/src/lib/cue';
import { PLAYER, SITE, expect, loadFile, openPopup, overlayIn, setLocal, test } from './fixtures/extension';

const SRT = `1\n00:00:00,000 --> 00:01:00,000\n漠然とした気持ちを弄んでいる\n`;
const saved = async (context: BrowserContext) => {
  const sw = context.serviceWorkers()[0]!;
  return sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => (indexedDB.open('jimaku-kasane-notebook').onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result)));
    const rows = await new Promise<unknown[]>((resolve) => {
      const r = db.transaction('entries').objectStore('entries').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return rows as { line: string; word: string; reading?: string; meaning?: string; title: string; time: number }[];
  });
};

async function setup(context: BrowserContext, extensionId: string, path = '/talk'): Promise<{ page: Page; popup: Page }> {
  const page = await context.newPage();
  await page.goto(`${SITE}${path}`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'line.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(SRT) });
  await page.bringToFront();
  return { page, popup };
}

test.describe('save for review', () => {
  // P2-S1
  test('S saves the line on screen, with where it came from', async ({ context, extensionId }) => {
    const { page } = await setup(context, extensionId);
    await expect(overlayIn(page)).toHaveText('漠然とした気持ちを弄んでいる');
    await page.keyboard.press('s');
    await expect(page.getByText('Saved: 漠然とした気持ちを弄んでいる')).toBeVisible();
    await expect.poll(async () => (await saved(context)).length).toBe(1);
    const [card] = await saved(context);
    expect(card!.line).toBe('漠然とした気持ちを弄んでいる');
    expect(card!.word).toBe(card!.line); // a saved line is a notebook entry whose word is the line
    expect(card!.title.length).toBeGreaterThan(0);
  });

  // P2-S2
  test('Save in the dictionary card saves the word, its reading and meaning, and the line', async ({
    context,
    extensionId,
  }) => {
    const { page } = await setup(context, extensionId);
    await overlayIn(page).locator('.w', { hasText: '漠然' }).click();
    const card = page.getByRole('dialog', { name: 'Dictionary' });
    await card.getByRole('button', { name: 'Save word' }).click();
    await expect(card.getByRole('button', { name: 'Save word' })).toHaveText('Saved');
    // Words harder than your level are logged by themselves too; the save must not duplicate 漠然.
    await expect.poll(async () => (await saved(context)).filter((r) => r.word === '漠然').length).toBe(1);
    const w = (await saved(context)).find((r) => r.word === '漠然');
    expect(w).toMatchObject({ word: '漠然', reading: 'ばくぜん', line: '漠然とした気持ちを弄んでいる' });
    expect(w!.meaning).toMatch(/vague/i);
  });

  // P2-S3
  test('works when the key is pressed on the page and the player is in an iframe', async ({ context, extensionId }) => {
    const { page } = await setup(context, extensionId, '/embed-talk');
    const player = page.frameLocator(`iframe[src^="${PLAYER}"]`);
    await expect(overlayIn(player)).toHaveText('漠然とした気持ちを弄んでいる');
    await page.locator('h1').click();
    await page.keyboard.press('s');
    await expect.poll(async () => (await saved(context)).length).toBe(1);
  });

  // P2-S4
  test('saved items from before the notebook are moved into it, once', async ({ context }) => {
    await setLocal(context, {
      savedCards: [
        { id: 'a', line: '行こう', source: 'Show Ep. 1', time: 65, savedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'b', line: '本を読む', word: '本', reading: 'ほん', meaning: 'book', source: 'Show Ep. 1', time: 70, savedAt: '2026-01-02T00:00:00.000Z' },
      ],
    });
    await expect.poll(async () => (await saved(context)).length).toBe(2);
    const rows = await saved(context);
    expect(rows.find((r) => r.word === '本')).toMatchObject({ line: '本を読む', reading: 'ほん', meaning: 'book', title: 'Show Ep. 1', time: 70 });
    const sw = context.serviceWorkers()[0]!;
    await expect
      .poll(() => sw.evaluate(async () => ((await (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<{ savedCards: unknown[] }> } } } }).chrome.storage.local.get('savedCards')).savedCards ?? []).length))
      .toBe(0);
  });

  // P2-S6
  test('current-line maths', () => {
    const cues = [
      { start: 1, end: 3, text: 'a' },
      { start: 5, end: 7, text: 'b' },
      { start: 6, end: 9, text: 'c', partial: true },
    ];
    expect(currentCue(cues, 0.5, 0)).toBeNull();
    expect(currentCue(cues, 2, 0)?.text).toBe('a');
    expect(currentCue(cues, 4, 0)?.text).toBe('a'); // between lines: the last one
    expect(currentCue(cues, 6.5, 0)?.text).toBe('b'); // drafts ignored
    expect(currentCue(cues, 6.5, 2)?.text).toBe('a'); // offset +2: b shows from 7
  });
});
