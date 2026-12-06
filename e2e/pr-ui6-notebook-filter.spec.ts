/**
 * Notebook level filter: N4, N5 and Unlisted can be picked, unlisted words aren't "Names",
 * and filters that match nothing say so.
 *
 * Run: npm run test:e2e -- e2e/pr-ui6-notebook-filter.spec.ts
 */
import { test as unit } from '@playwright/test';
import { filterEntries, type NotebookEntry } from '../extension/src/lib/notebook';
import { SITE, expect, openPopup, setLocal, test } from './fixtures/extension';

const base = { start: 0, length: 1, at: 1, source: 'auto' as const, time: 1, episode: 'e', fileName: 'e.srt', line: 'x' };
const rows: NotebookEntry[] = ['N4', 'N5', 'unlisted', 'Place'].map((level) => ({ ...base, word: level, level }));

unit('level filter: N4, N5 and unlisted match their own words; Names leaves unlisted out', () => {
  const words = (level: string) => filterEntries(rows, { query: '', level, show: '', hideLearned: false }, []).map((r) => r.word);
  for (const level of ['N4', 'N5', 'unlisted']) expect(words(level)).toEqual([level]);
  expect(words('Name')).toEqual(['Place']);
});

test('filters that match nothing say so; an empty notebook keeps its own message', async ({ context, extensionId }) => {
  await setLocal(context, {}); // service worker up
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  const [nb] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Open notebook' }).click()]);
  const noMatch = nb.getByText('No words match these filters.');
  await expect(nb.getByText('Nothing here yet.', { exact: false })).toBeVisible();
  await expect(noMatch).toBeHidden();
  await context.serviceWorkers()[0]!.evaluate(async (row) => {
    const db = await new Promise<IDBDatabase>((resolve) => (indexedDB.open('jimaku-kasane-notebook').onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result)));
    const tx = db.transaction('entries', 'readwrite');
    tx.objectStore('entries').add(row);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, rows[2]!);
  await expect(nb.getByRole('article')).toHaveCount(1); // the page polls for new entries
  await expect(noMatch).toBeHidden();
  await nb.getByLabel('Level').selectOption('N5');
  await expect(noMatch).toBeVisible();
  await expect(nb.getByRole('article')).toHaveCount(0);
  await nb.getByLabel('Level').selectOption('unlisted');
  await expect(nb.getByRole('article')).toHaveCount(1);
  await expect(noMatch).toBeHidden();
});
