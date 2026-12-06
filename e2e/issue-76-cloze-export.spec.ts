/**
 * Cloze cards in the Anki export (#76): an optional second card per entry, its line with the word
 * blanked, in its own note type so the main one never changes.
 *
 * Run: npm run test:e2e -- e2e/issue-76-cloze-export.spec.ts
 */
import { readFileSync } from 'node:fs';
import { test as unit } from '@playwright/test';
import initSqlJs from 'sql.js';
import { buildApkg } from '../extension/src/lib/apkg';
import type { NotebookEntry } from '../extension/src/lib/notebook';
import { expect, extensionWorker, test } from './fixtures/extension';

const base = { at: 1, source: 'auto' as const, time: 65, episode: 'eu3', fileName: 'eu03.srt', title: 'Hibike! Euphonium - Episode 3' };
const BAKU: NotebookEntry = { ...base, id: 1, word: '漠然', reading: 'ばくぜん', meaning: 'vague', level: 'N1', line: '漠然とした気持ち', start: 0, length: 2 };
const MID: NotebookEntry = { ...base, id: 2, word: '諦める', reading: 'あきらめる', meaning: 'to give up', level: 'N2', line: '{{絶対}}に諦めるな}}', start: 7, length: 3 };
const COLON: NotebookEntry = { ...base, id: 3, word: 'a::b', meaning: 'x', level: 'N3', line: 'say a::b now', start: 4, length: 4 };

/** The collection of a stored (uncompressed) .apkg, opened with sql.js. */
async function open(bytes: Uint8Array) {
  const SQL = await initSqlJs();
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const at = 30 + view.getUint16(26, true);
  return new SQL.Database(bytes.subarray(at, at + view.getUint32(18, true)));
}
const build = async (entries: NotebookEntry[], cloze?: boolean) =>
  open(await buildApkg(await initSqlJs(), entries, async () => undefined, 1_700_000_000_000, { 漠然: 'my <note>' }, cloze));

unit('without the option the deck is the same as before: one note type, one card per word', async () => {
  const db = await build([BAKU, MID]);
  expect(db.exec('SELECT count(*) FROM notes')[0]!.values[0]![0]).toBe(2);
  expect(db.exec('SELECT count(*) FROM cards')[0]!.values[0]![0]).toBe(2);
  const models = JSON.parse(db.exec('SELECT models FROM col')[0]!.values[0]![0] as string) as Record<string, { name: string }>;
  expect(Object.values(models).map((m) => m.name)).toEqual(['JimakuKasane notebook']);
});

unit('with the option each word gets a cloze note of its own type; the main notes stay put', async () => {
  const plain = await build([BAKU, MID]);
  const db = await build([BAKU, MID], true);
  const models = JSON.parse(db.exec('SELECT models FROM col')[0]!.values[0]![0] as string) as Record<string, { name: string; type: number; flds: { name: string }[] }>;
  const cloze = Object.values(models).find((m) => m.name === 'JimakuKasane cloze')!;
  expect([cloze.type, cloze.flds.map((f) => f.name)]).toEqual([1, ['Text', 'Extra']]);
  expect(db.exec('SELECT count(*) FROM notes')[0]!.values[0]![0]).toBe(4);
  expect(db.exec('SELECT count(*) FROM cards')[0]!.values[0]![0]).toBe(4);
  // Main notes: same guids and fields as without the option, so a re-import still updates them.
  const main = (d: typeof db) => d.exec(`SELECT guid, flds FROM notes WHERE mid = ${Object.keys(models).find((k) => models[k]!.name === 'JimakuKasane notebook')} ORDER BY guid`)[0]!.values;
  expect(main(db)).toEqual(main(plain));
  const guids = db.exec('SELECT guid FROM notes')[0]!.values.map(([g]) => g);
  expect(new Set(guids).size).toBe(4);
});

unit('the blank is exactly the word in its line; the answer side carries reading, meaning and your note', async () => {
  const db = await build([BAKU], true);
  const [text, extra] = (db.exec(`SELECT flds FROM notes WHERE flds LIKE '%c1::%'`)[0]!.values[0]![0] as string).split('\x1f');
  expect(text).toBe('{{c1::漠然}}とした気持ち');
  expect(extra).toContain('ばくぜん');
  expect(extra).toContain('vague<div class="note">my &lt;note&gt;</div>');
});

unit('cloze syntax inside a line cannot end the blank early', async () => {
  const db = await build([MID, COLON], true);
  const texts = db.exec(`SELECT flds FROM notes WHERE flds LIKE '%c1::%' ORDER BY id`)[0]!.values.map(([f]) => (f as string).split('\x1f')[0]!);
  // Exactly one opening and one closing bracket pair is left: the real blank.
  for (const t of texts) {
    expect(t.match(/\{\{/g)).toHaveLength(1);
    expect(t.match(/\}\}/g)).toHaveLength(1);
  }
  expect(texts[0]!.replace(/\u200b/g, '')).toBe('{{絶対}}に{{c1::諦める}}な}}');
  expect(texts[1]!.replace(/\u200b/g, '')).toBe('say {{c1::a::b}} now');
  // The blank holds no "::" other than the one after c1, which would turn the rest into a hint.
  expect(texts[1]!.match(/::/g)).toHaveLength(1);
});

async function seed(context: Parameters<typeof extensionWorker>[0], rows: object[]) {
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

test('the notebook page: the box is off by default, and ticking it adds the cloze cards', async ({ context, extensionId }) => {
  const { id: _a, ...a } = BAKU;
  const { id: _b, ...b } = MID;
  await seed(context, [a, b]);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/notebook.html`);
  const box = page.getByRole('checkbox', { name: 'Also make cloze cards' });
  await expect(box).not.toBeChecked();

  const deck = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export for Anki (.apkg)' }).click()]);
    return open(readFileSync(await download.path()));
  };
  expect((await deck()).exec('SELECT count(*) FROM cards')[0]!.values[0]![0]).toBe(2);

  await box.check();
  expect((await deck()).exec('SELECT count(*) FROM cards')[0]!.values[0]![0]).toBe(4);
  await expect(page.locator('#export-status')).toContainText('each with a cloze card');
});
