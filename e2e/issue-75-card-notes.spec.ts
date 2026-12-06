/**
 * Your own note per word on the notebook page (#75): saved as you type, keyed by dictionary form,
 * searchable, in the Anki export and in Back up / Restore.
 *
 * Run: npm run test:e2e -- e2e/issue-75-card-notes.spec.ts
 */
import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { test as unit } from '@playwright/test';
import initSqlJs from 'sql.js';
import { buildApkg } from '../extension/src/lib/apkg';
import { parseBackup } from '../extension/src/lib/backup';
import type { NotebookEntry } from '../extension/src/lib/notebook';
import { expect, extensionWorker, setLocal, test } from './fixtures/extension';

const base = { start: 0, length: 2, at: 1, source: 'auto' as const, time: 65, episode: 'eu3', fileName: 'eu03.srt', title: 'Hibike! Euphonium - Episode 3' };
const BAKU = { ...base, word: '漠然', reading: 'ばくぜん', meaning: 'vague', level: 'N1', line: '漠然とした気持ち' };
const AKI = { ...base, word: '諦める', reading: 'あきらめる', meaning: 'to give up', level: 'N2', line: 'あきらめないで' };
const HOSTILE = '<img src=x onerror="window.pwned=1"> & <b>bold</b>\nsecond line';

async function seed(context: BrowserContext, rows: object[] = [BAKU, AKI]) {
  const sw = await extensionWorker(context);
  await sw.evaluate(async (rows) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('jimaku-kasane-notebook', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('entries', { keyPath: 'id', autoIncrement: true }).createIndex('episode', 'episode');
        r.result.createObjectStore('shots', { autoIncrement: true });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction('entries', 'readwrite');
    for (const row of rows) tx.objectStore('entries').add(row);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, rows);
}

async function stored(context: BrowserContext): Promise<unknown> {
  const sw = await extensionWorker(context);
  return sw.evaluate(async () => {
    const chrome = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome;
    return (await chrome.storage.local.get('notebookNotes')).notebookNotes;
  });
}

async function notebook(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/notebook.html`);
  await expect(page.getByRole('heading', { name: 'Notebook', level: 1 })).toBeVisible();
  return page;
}

async function seeded(context: BrowserContext, extensionId: string, notes?: Record<string, string>): Promise<Page> {
  await seed(context);
  if (notes) await setLocal(context, { notebookNotes: notes });
  return notebook(context, extensionId);
}

const note = (page: Page, word: string) => page.getByRole('textbox', { name: `Note for ${word}` });

test('a note typed on a card is saved by itself, survives a reload, and clearing removes it', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  await note(page, '漠然').fill('my own note');
  await expect.poll(() => stored(context)).toEqual({ 漠然: 'my own note' });
  await page.reload();
  await expect(note(page, '漠然')).toHaveValue('my own note');
  await expect(note(page, '諦める')).toHaveValue('');
  await note(page, '漠然').fill('');
  await expect.poll(() => stored(context)).toEqual({});
});

test('a note with HTML in it stays text, on the card and in list view', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId, { 漠然: HOSTILE });
  await expect(note(page, '漠然')).toHaveValue(HOSTILE);
  await page.getByLabel('View').selectOption('list');
  await expect(page.getByRole('columnheader', { name: 'Note' })).toBeVisible();
  await expect(page.getByRole('row', { name: '漠然' })).toContainText('<img src=x onerror="window.pwned=1"> & <b>bold</b>');
  await expect(page.locator('#list img, #list b')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
});

test('a note belongs to the word: it comes back after the sightings are deleted and the word is met again', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  await note(page, '漠然').fill('keep me');
  await page.getByRole('article', { name: '漠然' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('article', { name: '漠然' })).toHaveCount(0);
  expect(await stored(context)).toEqual({ 漠然: 'keep me' });
  await seed(context, [{ ...BAKU, episode: 'eu4' }]);
  await expect(note(page, '漠然')).toHaveValue('keep me');
});

test('search finds a word by its note, kana-insensitive', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  await note(page, '諦める').fill('Heard in the きょうと arc');
  await page.getByLabel('Search').fill('キョウト');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article', { name: '諦める' })).toBeVisible();
});

test('a word shown in two groups keeps both boxes in step, and another tab sees the note', async ({ context, extensionId }) => {
  await seed(context, [BAKU, { ...BAKU, episode: 'ch1', title: 'Chitose-kun - Episode 1' }]);
  const page = await notebook(context, extensionId);
  const other = await notebook(context, extensionId);
  const boxes = note(page, '漠然');
  await expect(boxes).toHaveCount(2);
  await boxes.first().fill('both');
  await expect(boxes.last()).toHaveValue('both');
  await expect(note(other, '漠然').first()).toHaveValue('both');
});

test('a word logged while you type does not take the box away', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  await note(page, '漠然').click();
  await page.keyboard.type('half ');
  await seed(context, [{ ...BAKU, word: '弄ぶ', line: '弄んでいる' }]);
  await page.waitForTimeout(4500); // the page looks for new words every 3 s
  await expect(note(page, '漠然')).toBeFocused();
  await page.keyboard.type('done');
  await expect(note(page, '漠然')).toHaveValue('half done');
  await note(page, '漠然').blur();
  await expect(page.getByRole('article', { name: '弄ぶ' })).toBeVisible();
});

unit('the Anki deck carries the note, escaped, without changing the note type', async () => {
  const SQL = await initSqlJs();
  const entries: NotebookEntry[] = [{ ...BAKU, id: 1 }, { ...AKI, id: 2 }];
  const bytes = await buildApkg(SQL, entries, async () => undefined, 1_700_000_000_000, { 漠然: `${HOSTILE}\x1fx` });
  // The collection is the first file of the stored zip.
  const view = new DataView(bytes.buffer);
  const at = 30 + view.getUint16(26, true);
  const db = new SQL.Database(bytes.subarray(at, at + view.getUint32(18, true)));
  const fields = db.exec('SELECT flds FROM notes ORDER BY id')[0]!.values.map(([f]) => (f as string).split('\x1f'));
  expect(fields.map((f) => f.length)).toEqual([7, 7]);
  expect(fields[0]![2]).toBe('vague<div class="note">&lt;img src=x onerror=&quot;window.pwned=1&quot;&gt; &amp; &lt;b&gt;bold&lt;/b&gt;<br>second linex</div>');
  expect(fields[1]![2]).toBe('to give up');
});

test('Export for Anki on the page includes the note', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId, { 漠然: 'note-in-deck <x>' });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export for Anki (.apkg)' }).click()]);
  expect(readFileSync(await download.path()).toString('utf8')).toContain('note-in-deck &lt;x&gt;');
});

unit('a backup with a note that is not short text is refused', () => {
  const file = (notebookNotes: unknown) => JSON.stringify({ app: 'jimaku-kasane', version: 1, entries: [], shots: [], storage: { notebookNotes } });
  expect(parseBackup(file({ 漠然: 'ok' })).storage.notebookNotes).toEqual({ 漠然: 'ok' });
  for (const bad of [{ 漠然: 1 }, { 漠然: 'x'.repeat(10_001) }, ['x'], 'x']) expect(() => parseBackup(file(bad))).toThrow();
});

test('notes round trip through Back up and Restore; restore never overwrites yours', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  await note(page, '漠然').fill('from backup');
  await note(page, '諦める').fill('second');
  await expect(note(page, '漠然')).toHaveAttribute('maxlength', '10000');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Back up' }).click()]);
  const text = readFileSync(await download.path(), 'utf8');
  expect(JSON.parse(text).storage.notebookNotes).toEqual({ 漠然: 'from backup', 諦める: 'second' });
  const restore = () => page.getByLabel('Restore').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await setLocal(context, { notebookNotes: {} });
  await expect(note(page, '漠然')).toHaveValue('');
  await restore();
  await expect(note(page, '漠然')).toHaveValue('from backup');
  await setLocal(context, { notebookNotes: { 漠然: 'mine' } });
  await expect(note(page, '漠然')).toHaveValue('mine');
  await restore();
  await expect(page.getByRole('status')).toContainText('Restored 0 sightings and 1 setting');
  await expect(note(page, '漠然')).toHaveValue('mine');
  await expect(note(page, '諦める')).toHaveValue('second');
  expect(await stored(context)).toEqual({ 漠然: 'mine', 諦める: 'second' });
});
