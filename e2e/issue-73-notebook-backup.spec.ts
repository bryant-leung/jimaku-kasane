/**
 * Notebook backup and restore (#73): one file with the notebook, screenshots and your settings,
 * never the Jimaku key; restoring merges, and a bad file changes nothing.
 *
 * Run: npm run test:e2e -- e2e/issue-73-notebook-backup.spec.ts
 */
import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { test as unit } from '@playwright/test';
import { parseBackup } from '../extension/src/lib/backup';
import { expect, extensionWorker, setLocal, test } from './fixtures/extension';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString('base64');
const entry = { word: '漠然', level: 'N1', line: '漠然とした気持ち', start: 0, length: 2, episode: 'eu3', fileName: 'eu03.srt', time: 65, at: 3, source: 'auto', url: 'https://anime-site.test/watch' };
const good = () => ({
  app: 'jimaku-kasane',
  version: 1,
  entries: [{ ...entry, shot: 1 }] as Record<string, unknown>[],
  shots: [{ id: 1, type: 'image/jpeg', data: JPEG }] as Record<string, unknown>[],
  storage: { notebookLearned: ['弄ぶ'] } as Record<string, unknown>,
});
type File = ReturnType<typeof good>;

/** Each makes a good file bad in one way. */
const BAD: [string, (f: File) => unknown][] = [
  ['another app', (f) => ({ ...f, app: 'other' })],
  ['a newer version', (f) => ({ ...f, version: 2 })],
  ['no entries list', (f) => ({ ...f, entries: {} })],
  ['a wrong field type', (f) => (f.entries.push({ ...entry, time: '65' }), f)],
  ['a javascript: entry url', (f) => (f.entries.push({ ...entry, url: 'javascript:alert(1)' }), f)],
  ['a data: history url', (f) => ((f.storage.history = [{ key: 'k', title: 't', source: 'file', fileName: 'f', fileKey: 'f', at: 'x', url: 'data:text/html,x' }]), f)],
  ['the Jimaku key', (f) => ((f.storage.jimakuKey = 'theirs'), f)],
  ['an unknown storage key', (f) => ((f.storage['show:x'] = {}), f)],
  ['a wrong setting type', (f) => ((f.storage.markAbove = 'all'), f)],
  ['a wrong offset type', (f) => ((f.storage['offset:a'] = '1'), f)],
  ['a PNG screenshot', (f) => ((f.shots[0]!.type = 'image/png'), f)],
  ['a screenshot that is not a JPEG inside', (f) => ((f.shots[0]!.data = Buffer.from('<svg/>').toString('base64')), f)],
  ['broken base64', (f) => ((f.shots[0]!.data = '/9j/!!!'), f)],
  ['an oversized screenshot', (f) => ((f.shots[0]!.data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3 * 1024 * 1024)]).toString('base64')), f)],
  ['a missing screenshot', (f) => ((f.shots = []), f)],
  ['too many entries', (f) => ((f.entries = Array.from({ length: 50_001 }, () => entry)), f)],
  ['an oversized text field', (f) => (f.entries.push({ ...entry, line: 'x'.repeat(10_001) }), f)],
];

unit.describe('backup file checks', () => {
  unit('a good file is accepted; every bad variant is rejected', () => {
    expect(parseBackup(JSON.stringify(good())).entries).toHaveLength(1);
    for (const text of ['', 'not json', 'null', '[]']) expect(() => parseBackup(text), text).toThrow();
    for (const [name, spoil] of BAD) expect(() => parseBackup(JSON.stringify(spoil(good()))), name).toThrow();
  });
});

const BASE = { start: 0, length: 2, at: 1, source: 'auto', time: 65, episode: 'eu3', fileName: 'eu03.srt', title: 'Hibike! Euphonium - Episode 3' };
const ROWS = [
  { ...BASE, word: '漠然', level: 'N1', line: '漠然とした気持ち', url: 'https://anime-site.test/watch' },
  { ...BASE, word: '気持ち', level: 'N3', line: '漠然とした気持ち', start: 5, length: 3 },
  { ...BASE, word: '諦める', level: 'N2', line: 'あきらめないで', time: 90 },
];
const DATA = {
  notebookLearned: ['弄ぶ'],
  notebookLearnedAt: { 弄ぶ: 5 },
  history: [{ key: 'eu|3', title: 'eu ep 3', source: 'jimaku', fileName: 'eu03.srt', fileKey: 'f1', url: 'https://anime-site.test/watch', at: '2026-01-01T00:00:00.000Z' }],
  'offset:f1': 1.5,
  'showOffset:anilist:7': 1.5,
  'filePick:eu|3': 'https://jimaku.cc/f/eu03.srt',
  'synced:f1': 1.5,
  'syncedShow:f1': 7,
  'syncAt:f1': 100,
  'autoOff:f2': true,
  syncBiasLog: { f1: { show: 7, d: 0.3, at: 4 } },
  compareReports: { f1: { fileName: 'eu03.srt', at: '2026-01-01T00:00:00.000Z', stats: { lines: 1, refChars: 5, cer: 0.1, cerRaw: 0.2, timingMedian: null, timingPairs: 0 } } },
  markAbove: 3,
  notebookLogAbove: 2,
  notebookPerEpisode: 20,
  subStyle: { scale: 120, raise: 5, box: true, furigana: 'hard' },
  listenMode: true,
  studyMode: true,
  showSubs: false,
  prepareAhead: false,
  liveDrafts: true,
  disabledSites: ['example.com'],
  syncBias: 0.2,
};
const CACHES = { jimakuKey: 'secret-key-123', 'show:eu': { at: 1, f: {} }, showGenres: { 7: ['Music'] } };

/** Rows 0 and 1 share one screenshot; row 2 has its own. */
async function seed(context: BrowserContext, rows: object[] = ROWS) {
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
    const canvas = new OffscreenCanvas(64, 36);
    canvas.getContext('2d')!.fillRect(0, 0, 64, 36);
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg' });
    const tx = db.transaction(['entries', 'shots'], 'readwrite');
    const add = (blob: Blob) => new Promise<IDBValidKey>((resolve) => (tx.objectStore('shots').add(blob).onsuccess = (e) => resolve((e.target as IDBRequest).result)));
    let shot: IDBValidKey = 0;
    for (const [i, row] of rows.entries()) {
      if (i !== 1) shot = await add(jpeg);
      tx.objectStore('entries').add({ ...row, shot });
    }
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, rows);
}

/** Everything the extension has stored. */
async function dump(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => (indexedDB.open('jimaku-kasane-notebook').onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result)));
    const all = <T>(r: IDBRequest<T>) => new Promise<T>((resolve) => (r.onsuccess = () => resolve(r.result)));
    const entries = await all(db.transaction('entries').objectStore('entries').getAll());
    const shots = await all(db.transaction('shots').objectStore('shots').count());
    db.close();
    const chrome = (globalThis as unknown as { chrome: { storage: { local: { get(k: null): Promise<Record<string, unknown>> } } } }).chrome;
    return { entries: entries as Record<string, unknown>[], shots, local: await chrome.storage.local.get(null) };
  });
}

async function clear(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => (indexedDB.open('jimaku-kasane-notebook').onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result)));
    const tx = db.transaction(['entries', 'shots'], 'readwrite');
    tx.objectStore('entries').clear();
    tx.objectStore('shots').clear();
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    await (globalThis as unknown as { chrome: { storage: { local: { clear(): Promise<void> } } } }).chrome.storage.local.clear();
  });
}

async function notebook(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/notebook.html`);
  await expect(page.getByRole('heading', { name: 'Notebook', level: 1 })).toBeVisible();
  return page;
}

async function seeded(context: BrowserContext, extensionId: string): Promise<Page> {
  await extensionWorker(context);
  await seed(context);
  await setLocal(context, { ...DATA, ...CACHES });
  return notebook(context, extensionId);
}

async function backUp(page: Page): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Back up' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^jimaku-kasane-backup-\d{4}-\d{2}-\d{2}\.json$/);
  return readFileSync(await download.path(), 'utf8');
}

const status = (page: Page) => page.getByRole('status');
const restore = (page: Page, text: string) =>
  page.getByLabel('Restore').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });

test('Back up downloads one versioned file, without the Jimaku key or caches', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const text = await backUp(page);
  const file = JSON.parse(text);
  expect(file).toMatchObject({ app: 'jimaku-kasane', version: 1 });
  expect(file.entries).toHaveLength(3);
  expect(file.shots).toHaveLength(2);
  expect(file.storage).toEqual(DATA);
  expect(text).not.toContain('jimakuKey');
  expect(text).not.toContain('secret-key-123');
  await expect(status(page)).toContainText('Backed up 3 sightings');
});

test('round trip after clearing brings everything back; a second restore adds nothing', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const before = await dump(page);
  const text = await backUp(page);
  await clear(page);
  await restore(page, text);
  await expect(status(page)).toContainText('Restored 3 sightings');
  const after = await dump(page);
  const bare = (es: Record<string, unknown>[]) => es.map((e) => ({ ...e, id: 0, shot: 0 }));
  expect(bare(after.entries)).toEqual(bare(before.entries));
  expect(after.shots).toBe(2);
  expect(after.entries[0]!.shot).toBe(after.entries[1]!.shot); // still one shared frame
  expect(after.local).toEqual(DATA);
  // The page shows it, with the screenshot, without a reload.
  const img = page.getByRole('img', { name: 'Frame where 漠然 came up' });
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(64);
  await restore(page, text);
  await expect(status(page)).toContainText('Restored 0 sightings and 0 settings');
  expect(await dump(page)).toEqual(after);
});

test('restore merges: nothing is deleted, your settings and offsets win, missing ones are filled', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const text = await backUp(page);
  await clear(page);
  await seed(context, [ROWS[0]!, { ...BASE, word: '弄ぶ', level: 'rare', line: '弄んでいる', time: 10 }]);
  const mine = { jimakuKey: 'mine', notebookLearned: ['猫'], notebookLearnedAt: { 猫: 9 }, markAbove: 1, 'offset:f1': -2 };
  await setLocal(context, mine);
  await restore(page, text);
  await expect(status(page)).toContainText('Restored 2 sightings');
  const after = await dump(page);
  expect(after.entries.map((e) => e.word).sort()).toEqual(['弄ぶ', '気持ち', '漠然', '諦める'].sort());
  expect(after.local).toMatchObject({ jimakuKey: 'mine', markAbove: 1, 'offset:f1': -2, studyMode: true, 'showOffset:anilist:7': 1.5, 'autoOff:f2': true });
  // The backup's sync marks describe its offset, not yours.
  for (const k of ['synced:f1', 'syncedShow:f1', 'syncAt:f1']) expect(after.local, k).not.toHaveProperty([k]);
  expect(after.local.notebookLearned).toEqual(['猫', '弄ぶ']);
  expect(after.local.notebookLearnedAt).toEqual({ 猫: 9, 弄ぶ: 5 });
});

test('an offset restored next to your synced: mark is not learned as your nudge', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const text = await backUp(page);
  await clear(page);
  await setLocal(context, { 'synced:f1': 1, 'syncAt:f1': 50 });
  await restore(page, text);
  await expect(status(page)).toContainText('Restored 3 sightings');
  // A real nudge on another file: background handles them in order, so once it's logged, f1 was handled.
  await setLocal(context, { 'synced:zz': 0 });
  await setLocal(context, { 'offset:zz': 0.2 });
  const log = async () => (await dump(page)).local.syncBiasLog as Record<string, unknown>;
  await expect.poll(async () => Object.keys(await log())).toContain('zz');
  expect((await log()).f1).toEqual(DATA.syncBiasLog.f1);
  const { local } = await dump(page);
  expect(local).toMatchObject({ 'offset:f1': 1.5, 'synced:f1': 1 });
  expect(local['syncAt:f1']).toBeGreaterThan(100);
});

test('overlong page titles and addresses do not block a backup, and it restores', async ({ context, extensionId }) => {
  const long = 'x'.repeat(10_001);
  const url = `https://anime-site.test/${long}`;
  await extensionWorker(context);
  await seed(context, [{ ...ROWS[0]!, title: long, url }]);
  await setLocal(context, { history: [{ ...DATA.history[0], title: long, url }] });
  const page = await notebook(context, extensionId);
  const text = await backUp(page);
  const file = JSON.parse(text);
  expect(file.entries[0].title).toHaveLength(10_000);
  expect(file.entries[0]).not.toHaveProperty('url');
  expect(file.storage.history[0].title).toHaveLength(10_000);
  expect(file.storage.history[0]).not.toHaveProperty('url');
  await clear(page);
  await restore(page, text);
  await expect(status(page)).toContainText('Restored 1 sighting');
});

test('a malformed or hostile file changes nothing and shows an error', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const before = await dump(page);
  // Each bad file also carries good new data, which must not get in.
  const fresh = () => {
    const f = good();
    f.entries[0]!.word = '新しい';
    f.storage['offset:new'] = 1;
    return f;
  };
  for (const [name, text] of [['not JSON', '{"app":'], ...BAD.filter(([n]) => !n.startsWith('too many')).map(([n, spoil]) => [n, JSON.stringify(spoil(fresh()))])] as [string, string][]) {
    await page.evaluate(() => (document.querySelector('#export-status')!.textContent = ''));
    await restore(page, text);
    await expect(status(page), name).toContainText('Not restored, nothing was changed');
  }
  expect(await dump(page)).toEqual(before);
});

test('a javascript: url already in the notebook can never be opened', async ({ context, extensionId }) => {
  await extensionWorker(context);
  await seed(context, [{ ...ROWS[0]!, url: 'javascript:alert(1)' }]);
  const page = await notebook(context, extensionId);
  await expect(page.getByRole('article', { name: '漠然' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Jump to scene' })).toHaveCount(0);
  const pages = context.pages().length;
  await page.evaluate(() =>
    (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime.sendMessage({ type: 'open-scene', url: 'data:text/html,x', time: 1 }),
  );
  expect(context.pages()).toHaveLength(pages);
});

test('a backup from before the notebook took over saved items restores them into the notebook', async ({ context, extensionId }) => {
  const page = await seeded(context, extensionId);
  const file = JSON.parse(await backUp(page));
  file.storage.savedCards = [{ id: 'c1', line: '行こう', source: 'ep 1', time: 3, savedAt: '2026-01-01T00:00:00.000Z' }];
  await clear(page);
  await restore(page, JSON.stringify(file));
  await expect(status(page)).toContainText('Restored');
  await expect.poll(async () => (await dump(page)).entries.map((e) => e.word)).toContain('行こう');
  expect((await dump(page)).local.savedCards).toEqual([]);
});
