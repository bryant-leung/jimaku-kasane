/**
 * Sentence audio (#79): opt-in. A logged line's own sound is kept with its words (in the `shots`
 * store, as a WAV), played from the notebook, put in the Anki deck and in Back up / Restore.
 *
 * Run: npm run test:e2e -- e2e/issue-79-sentence-audio.spec.ts
 */
import { test as unit } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import initSqlJs from 'sql.js';
import { buildApkg } from '../extension/src/lib/apkg';
import { parseBackup } from '../extension/src/lib/backup';
import { base64ToBytes, bytesToBase64, isWav, MAX_CLIP_BYTES, toWav } from '../extension/src/lib/clip';
import type { NotebookEntry } from '../extension/src/lib/notebook';
import { SITE, expect, extensionWorker, loadFile, openPopup, overlayIn, setLocal, test } from './fixtures/extension';

const LINE = '漠然とした気持ちを弄んでいる';
const srt = `1\n00:00:00,000 --> 00:00:04,000\n${LINE}\n`;

const wav = (seconds: number) => toWav([new Int16Array(16_000 * seconds).fill(1000)]);

unit('a clip is a 16 kHz mono 16-bit WAV, and only that is accepted', () => {
  const bytes = wav(2);
  expect(bytes.length).toBe(44 + 16_000 * 2 * 2);
  expect(isWav(bytes)).toBe(true);
  expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  expect(isWav(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.padEnd(100, ' ')))).toBe(false);
  expect(isWav(bytes.subarray(0, 40))).toBe(false); // header cut short
  expect(isWav(new Uint8Array(MAX_CLIP_BYTES + 1))).toBe(false);
});

const ENTRY = { start: 0, length: 2, at: 1, source: 'auto', time: 0, episode: 'eu3', fileName: 'eu03.srt', word: '漠然', level: 'N1', line: LINE };
const backup = (clips: unknown[], clip?: number) =>
  JSON.stringify({ app: 'jimaku-kasane', version: 1, entries: [{ ...ENTRY, ...(clip === undefined ? {} : { clip }) }], shots: [], clips, storage: { sentenceAudio: true } });
const good = { id: 7, type: 'audio/wav', data: bytesToBase64(wav(1)) };

unit('Back up carries clips; a bad clip, or one that is missing, refuses the whole file', () => {
  const ok = parseBackup(backup([good], 7));
  expect([ok.entries[0]!.clip, ok.clips.get(7)!.type, ok.clips.get(7)!.size]).toEqual([7, 'audio/wav', 44 + 32_000]);
  expect(parseBackup(JSON.stringify({ app: 'jimaku-kasane', version: 1, entries: [], shots: [], storage: {} })).clips.size).toBe(0); // older files
  const bad: [string, string][] = [
    ['a PNG as a clip', backup([{ ...good, type: 'image/png' }], 7)],
    ['not a WAV inside', backup([{ ...good, data: Buffer.from('<svg/>'.padEnd(100)).toString('base64') }], 7)],
    ['an oversized clip', backup([{ ...good, data: Buffer.alloc(MAX_CLIP_BYTES + 3).toString('base64') }], 7)],
    ['a clip that is missing', backup([], 7)],
    ['clips that are not a list', backup([], undefined).replace('"clips":[]', '"clips":{}')],
  ];
  for (const [name, text] of bad) expect(() => parseBackup(text), name).toThrow();
});

unit('the Anki deck carries the clip as a sound on the card and as a media file', async () => {
  const SQL = await initSqlJs();
  const entry = { ...ENTRY, id: 1, clip: 5, reading: 'ばくぜん', start: 0, length: 2 } as NotebookEntry;
  const bytes = await buildApkg(SQL, [entry], async (id) => (id === 5 ? wav(1) : undefined), 1_700_000_000_000, {}, true);
  const text = Buffer.from(bytes).toString('latin1');
  expect(text).toContain('jimaku-kasane-5.wav'); // in the media list and as a file name in the zip
  const view = new DataView(bytes.buffer);
  const at = 30 + view.getUint16(26, true);
  const db = new SQL.Database(bytes.subarray(at, at + view.getUint32(18, true)));
  const flds = db.exec('SELECT flds FROM notes ORDER BY id')[0]!.values.map(([f]) => (f as string).split('\x1f'));
  expect(flds[0]![4]!.endsWith('[sound:jimaku-kasane-5.wav]')).toBe(true); // Sentence field of the main note
  expect(flds[1]![1]!.endsWith('[sound:jimaku-kasane-5.wav]')).toBe(true); // Extra field of the cloze note
  expect(flds[0]).toHaveLength(7); // the note type has not changed
});

async function stored(context: BrowserContext) {
  const sw = await extensionWorker(context);
  return sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('jimaku-kasane-notebook');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    if (!db.objectStoreNames.contains('entries')) return { rows: [], blobs: [] as { id: number; type: string; size: number }[] };
    const all = <T,>(store: string, keys = false) =>
      new Promise<T[]>((resolve) => {
        const s = db.transaction(store).objectStore(store);
        const r = keys ? s.getAllKeys() : s.getAll();
        r.onsuccess = () => resolve(r.result as T[]);
      });
    const rows = await all<{ word: string; shot?: number; clip?: number }>('entries');
    const ids = await all<number>('shots', true);
    const blobs = (await all<Blob>('shots')).map((b, i) => ({ id: ids[i]!, type: b.type, size: b.size }));
    db.close();
    return { rows, blobs };
  });
}

async function watch(context: BrowserContext, extensionId: string) {
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'ep.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await page.bringToFront();
  await expect(overlayIn(page)).toHaveText(LINE);
  return page;
}

test('off by default: a logged line keeps no sound', async ({ context, extensionId }) => {
  const page = await watch(context, extensionId);
  await expect.poll(async () => (await stored(context)).rows.length, { timeout: 15_000 }).toBe(2);
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 5);
  const { rows, blobs } = await stored(context);
  expect(rows.every((r) => r.clip === undefined)).toBe(true);
  expect(blobs.some((b) => b.type === 'audio/wav')).toBe(false);
});

test('on: the line is kept as a WAV once it has played, one clip for the words of that line, and playable and deletable in the notebook', async ({ context, extensionId }) => {
  await setLocal(context, { sentenceAudio: true });
  await watch(context, extensionId);
  await expect.poll(async () => (await stored(context)).rows.filter((r) => r.clip !== undefined).length, { timeout: 25_000 }).toBe(2);
  const { rows, blobs } = await stored(context);
  expect(rows[0]!.clip).toBe(rows[1]!.clip);
  const clip = blobs.find((b) => b.id === rows[0]!.clip)!;
  expect(clip.type).toBe('audio/wav');
  expect(clip.size).toBeGreaterThan(44 + 16_000 * 2); // more than a second of the 4 s line
  expect(clip.size).toBeLessThanOrEqual(44 + 16_000 * 2 * 5); // and no more than the line

  const nb = await context.newPage();
  await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
  const card = nb.getByRole('article', { name: '弄ぶ' });
  await expect(card.getByRole('button', { name: 'Play line' })).toBeVisible();
  await card.getByRole('button', { name: 'Delete' }).click();
  await expect(nb.getByRole('article', { name: '弄ぶ' })).toHaveCount(0);
  // The other word of the line still uses the clip and the screenshot.
  expect((await stored(context)).blobs.map((b) => b.id)).toContain(rows[0]!.clip);
  await nb.getByRole('article', { name: '漠然' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await stored(context)).blobs.length).toBe(0);
});
