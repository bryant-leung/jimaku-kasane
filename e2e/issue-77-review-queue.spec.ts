/**
 * Daily review in the notebook: a spaced schedule (1 day, then about 2, 4, 8; Again returns in 10
 * minutes), a per-day cap on new words, a different sighting each review, and the review state in
 * the backup. It is kept in storage.local, so no database upgrade is involved.
 *
 * Run: npm run test:e2e -- e2e/issue-77-review-queue.spec.ts
 */
import { readFile } from 'node:fs/promises';
import { test as unit } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import type { WordCard } from '../extension/src/lib/notebook-view';
import { grade, reviewQueue, sightingFor, type ReviewState } from '../extension/src/lib/review';
import { expect, extensionWorker, setLocal, test } from './fixtures/extension';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();
const card = (word: string, lines: string[]): WordCard =>
  ({ key: word, word, level: 'N2', meaning: `meaning of ${word}`, reading: 'よみ', seen: lines.map((line, i) => ({ word, line, start: 0, length: word.length, at: i, time: i })) }) as unknown as WordCard;

unit.describe('review schedule', () => {
  unit('Good doubles the interval, Easy triples it (at least 4 days), Again returns in 10 minutes', () => {
    const first = grade(undefined, 'good', NOW);
    expect(first).toMatchObject({ interval: 1, reps: 1, first: NOW, due: NOW + DAY });
    const second = grade(first, 'good', NOW + DAY);
    expect(second).toMatchObject({ interval: 2, reps: 2, first: NOW });
    expect(grade(second, 'good', NOW).interval).toBe(4);
    expect(grade(undefined, 'easy', NOW).interval).toBe(4);
    expect(grade(second, 'easy', NOW).interval).toBe(6);
    const again = grade(second, 'again', NOW);
    expect(again).toMatchObject({ interval: 1, due: NOW + 10 * 60_000 });
  });

  unit('the queue is the due words, then new ones up to what is left of the day\'s cap; learned and ignored are left out', () => {
    const cards = ['a', 'b', 'c', 'd', 'e'].map((w) => card(w, [w]));
    const states: Record<string, ReviewState> = {
      a: { due: NOW - 2 * DAY, interval: 1, reps: 1, first: NOW - 9 * DAY },
      b: { due: NOW + DAY, interval: 1, reps: 1, first: NOW - 9 * DAY }, // not due
      c: { due: NOW - DAY, interval: 1, reps: 1, first: NOW - 5 * DAY },
    };
    expect(reviewQueue(cards, states, new Set(), NOW, 1).map((c) => c.word)).toEqual(['a', 'c', 'd']);
    expect(reviewQueue(cards, states, new Set(['c', 'd']), NOW, 5).map((c) => c.word)).toEqual(['a', 'e']);
    expect(reviewQueue(cards, states, new Set(), NOW, 0).map((c) => c.word)).toEqual(['a', 'c']);
    // Two words first reviewed today use up a cap of 2.
    const today = { ...states, d: { due: NOW + DAY, interval: 1, reps: 1, first: NOW - 60_000 }, e: { due: NOW + DAY, interval: 1, reps: 1, first: NOW - 30_000 } };
    expect(reviewQueue(cards, today, new Set(), NOW, 2).map((c) => c.word)).toEqual(['a', 'c']);
  });

  unit('each review shows a different sighting, cycling through them', () => {
    const c = card('x', ['one', 'two', 'three']);
    expect([0, 1, 2, 3].map((n) => sightingFor(c, n).line)).toEqual(['one', 'two', 'three', 'one']);
  });
});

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
    const row = { start: 0, length: 2, source: 'auto', time: 65, episode: 'eu3', fileName: 'eu03.srt', title: 'Show - Episode 3', level: 'N1' };
    const tx = db.transaction('entries', 'readwrite');
    const add = (r: object) => tx.objectStore('entries').add({ ...row, ...r });
    add({ word: '漠然', reading: 'ばくぜん', meaning: 'vague', line: '漠然とした気持ち', at: 1 });
    add({ word: '漠然', reading: 'ばくぜん', meaning: 'vague', line: '漠然と考える', at: 2 });
    add({ word: '曖昧', reading: 'あいまい', meaning: 'ambiguous', line: '曖昧な返事', at: 3 });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
}

const stored = async (context: BrowserContext, key: string) =>
  (await extensionWorker(context)).evaluate(async (k) => {
    const storage = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome.storage.local;
    return (await storage.get(k))[k];
  }, key);

test.describe('review in the notebook', () => {
  test('review the due words: show answer, grade, state saved, button reflects what is left', async ({ context, extensionId }) => {
    await seed(context);
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    const start = nb.getByRole('button', { name: /^Review/ });
    await expect(start).toHaveText('Review (2 due)');
    await start.click();
    const dialog = nb.getByRole('dialog', { name: 'Word practice' });
    await expect(dialog.getByText('2 left')).toBeVisible();
    await expect(dialog.locator('mark')).toHaveText('漠然'); // most sightings first
    await expect(dialog.getByText('vague', { exact: false })).toBeHidden();
    await dialog.getByRole('button', { name: 'Show answer' }).click();
    await expect(dialog.getByText('vague', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: 'Good' }).click();
    await dialog.getByRole('button', { name: 'Show answer' }).click();
    await dialog.getByRole('button', { name: 'Easy' }).click();
    await expect(dialog.getByText('Done: 2 reviews.')).toBeVisible();
    const saved = (await stored(context, 'notebookReviews')) as Record<string, { interval: number; reps: number }>;
    expect(saved['漠然']).toMatchObject({ interval: 1, reps: 1 });
    expect(saved['曖昧']).toMatchObject({ interval: 4, reps: 1 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(nb.getByRole('button', { name: 'Review', exact: true })).toBeDisabled();
  });

  test('the second review of a word shows a different sighting, and Again brings the word back in the session', async ({ context, extensionId }) => {
    await seed(context);
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    await nb.getByRole('button', { name: /^Review/ }).click();
    const dialog = nb.getByRole('dialog', { name: 'Word practice' });
    const first = await dialog.locator('.rv-line').innerText();
    await dialog.getByRole('button', { name: 'Show answer' }).click();
    await dialog.getByRole('button', { name: 'Again' }).click();
    await expect(dialog.getByText('2 left')).toBeVisible(); // 曖昧, then 漠然 again
    await dialog.getByRole('button', { name: 'Show answer' }).click();
    await dialog.getByRole('button', { name: 'Good' }).click();
    await expect(dialog.locator('mark')).toHaveText('漠然');
    expect(await dialog.locator('.rv-line').innerText()).not.toBe(first);
  });

  test('the new-words cap limits the queue, and review state and cap are in the backup', async ({ context, extensionId }) => {
    await seed(context);
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    await nb.getByLabel('New words a day').fill('1');
    await nb.getByLabel('New words a day').press('Enter');
    await expect(nb.getByRole('button', { name: /^Review/ })).toHaveText('Review (1 due)');
    expect(await stored(context, 'notebookReviewNew')).toBe(1);
    await setLocal(context, { notebookReviews: { 漠然: { due: Date.now() + DAY, interval: 1, reps: 1, first: Date.now() } } });
    const download = nb.waitForEvent('download');
    await nb.getByRole('button', { name: 'Back up' }).click();
    const text = await readFile((await (await download).path())!, 'utf8');
    expect(text).toContain('"notebookReviews"');
    expect(text).toContain('"notebookReviewNew"');
  });
});
