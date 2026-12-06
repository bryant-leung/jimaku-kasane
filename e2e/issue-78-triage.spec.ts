/**
 * Episode comprehension and triage: before an episode the popup says how much of its vocabulary you
 * likely know and how many words are worth learning; afterwards each word is Known (Learned),
 * Learning (neither) or Ignored, and an ignored word is no longer logged.
 *
 * Run: npm run test:e2e -- e2e/issue-78-triage.spec.ts
 */
import type { BrowserContext } from '@playwright/test';
import { SITE, expect, extensionWorker, loadFile, openPopup, setLocal, test } from './fixtures/extension';

const srt = [
  ['00:00:00,500', '00:00:04,000', '漠然とした気持ち'],
  ['00:00:04,000', '00:00:08,000', '弄んでいる'],
  ['00:00:08,000', '00:00:12,000', '曖昧な返事'],
  ['00:00:12,000', '00:00:16,000', '漠然と考える'],
]
  .map(([a, b, t], i) => `${i + 1}\n${a} --> ${b}\n${t}\n`)
  .join('\n');
const file = { name: 'ep.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) };

async function loggedWords(context: BrowserContext): Promise<string[]> {
  const sw = await extensionWorker(context);
  return sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => (indexedDB.open('jimaku-kasane-notebook').onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result)));
    if (!db.objectStoreNames.contains('entries')) return [];
    const all = await new Promise<{ word: string }[]>((resolve) => (db.transaction('entries').objectStore('entries').getAll().onsuccess = (e) => resolve((e.target as IDBRequest).result)));
    db.close();
    return [...new Set(all.map((r) => r.word))].sort();
  });
}

async function seed(context: BrowserContext): Promise<void> {
  const sw = await extensionWorker(context);
  await sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('jimaku-kasane-notebook', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('entries', { keyPath: 'id', autoIncrement: true }).createIndex('episode', 'episode');
        r.result.createObjectStore('shots', { autoIncrement: true });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const row = { start: 0, length: 2, at: 1, source: 'auto', time: 65, episode: 'eu3', fileName: 'eu03.srt', title: 'Show - Episode 3' };
    const tx = db.transaction('entries', 'readwrite');
    tx.objectStore('entries').add({ ...row, word: '漠然', reading: 'ばくぜん', meaning: 'vague', level: 'N1', line: '漠然とした気持ち' });
    tx.objectStore('entries').add({ ...row, word: '曖昧', reading: 'あいまい', meaning: 'vague', level: 'N2', line: '曖昧な返事' });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
}

const ignoredWords = async (context: BrowserContext): Promise<string[]> =>
  (await extensionWorker(context)).evaluate(async () => {
    const storage = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, string[]>> } } } }).chrome.storage.local;
    return (await storage.get('notebookIgnored')).notebookIgnored ?? [];
  });

test.describe('episode comprehension and triage', () => {
  test('the popup says how much of the episode you likely know, and what is left to learn', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file);
    const note = popup.locator('#notebook-plan');
    await expect(note).toContainText('all 3 hard words', { timeout: 15_000 });
    await expect(note).toHaveText(/you likely know about \d+% of its \d+ words, 3 worth learning/);
    await setLocal(context, { notebookLearned: ['漠然'], notebookIgnored: ['弄ぶ'] });
    await expect(note).toHaveText(/, 1 worth learning/, { timeout: 15_000 });
  });

  test('an ignored word is not logged again; known and unmarked ones behave as before', async ({ context, extensionId }) => {
    test.setTimeout(90_000);
    await setLocal(context, { notebookIgnored: ['漠然'] });
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file);
    await page.bringToFront();
    await page.waitForFunction(() => document.querySelector('video')!.currentTime > 14);
    await expect.poll(() => loggedWords(context), { timeout: 20_000 }).toEqual(['弄ぶ', '曖昧']);
  });

  test('the notebook card has Ignore: it hides the word, and Not ignored brings it back', async ({ context, extensionId }) => {
    await seed(context);
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    await expect(nb.getByRole('article')).toHaveCount(2);
    await nb.getByRole('article', { name: '漠然' }).getByRole('button', { name: 'Ignore' }).click();
    await expect(nb.getByRole('article')).toHaveCount(1);
    expect(await ignoredWords(context)).toEqual(['漠然']);
    await nb.getByLabel('Hide learned').uncheck();
    const card = nb.getByRole('article', { name: '漠然' });
    await expect(card.getByRole('button', { name: 'Not ignored' })).toHaveAttribute('aria-pressed', 'true');
    await card.getByRole('button', { name: 'Not ignored' }).click();
    expect(await ignoredWords(context)).toEqual([]);
  });
});
