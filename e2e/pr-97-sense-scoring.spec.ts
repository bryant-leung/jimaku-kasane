/**
 * Word-sense scoring: for an ambiguous word (ほれた: 惚れる "fall for" or 掘る "dig") the local server
 * scores each candidate entry against the line, its neighbours and the show; the best fit decides
 * the entry (and so the level), and a word that fits nothing well is not logged. With the server
 * down, logging works as before.
 * Test IDs: S1 judge, S2 pinned entry, S3 request, S4 right word, S5 scores kept, S6 poor fit, S7 server down.
 *
 * Run: npm run test:e2e -- e2e/pr-97-sense-scoring.spec.ts
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { test as unit } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import { Dictionary, isMarked } from '../extension/src/lib/dict';
import { FIT_MIN, judge } from '../extension/src/lib/senses';
import { loadTokenizer } from '../extension/src/lib/tokenizer';
import { groupWords } from '../extension/src/lib/words';
import { SITE, expect, loadFile, openPopup, overlayIn, setJimakuKey, test } from './fixtures/extension';

const LINE = '自分のことをしてるナツにほれたから';
const SERVER = 'http://127.0.0.1:8765';
const KUROMOJI = path.join(path.dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')), 'dict');
const gz = (file: string) => {
  const b = gunzipSync(readFileSync(file));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const entry = (id: number, level: number) => ({ id, k: ['x'], r: ['x'], p: [], s: [['', 'gloss']] as [string, string][], l: level, c: 0 as const });

unit.describe('choosing an entry from scores', () => {
  // S1
  unit('the best fit wins, best first; incomplete scores are no judgement', () => {
    const j = judge([entry(1, 2), entry(2, 0)], { '1': 0.05, '2': 0.93 });
    expect(j).toMatchObject({ pin: 2, fit: 0.93 });
    expect(j!.senses.map((s) => s.id)).toEqual([2, 1]);
    expect(judge([entry(1, 2), entry(2, 0)], { '1': 0.5 })).toBeNull();
    expect(FIT_MIN).toBe(0.5);
  });

  // S2
  unit('a pinned entry goes first and sets the level', async () => {
    const morph = await loadTokenizer(async (f) => gz(path.join(KUROMOJI, f)));
    const dict = new Dictionary(async (kind, b) => JSON.parse(gunzipSync(readFileSync(`extension/public/dict/${kind}/${b}.json.gz`)).toString()));
    const g = groupWords(morph.tokenize(LINE)).find((x) => x.surface === 'ほれた')!;
    const ids = (await dict.lookupWord(g)).entries.map((e) => e.k[0]);
    expect(ids).toContain('惚れる');
    const fall = (await dict.lookupWord(g)).entries.find((e) => e.k[0] === '惚れる')!;
    expect((await dict.lookupWord(g, fall.id)).entries[0]!.k[0]).toBe('惚れる');
    const [t] = await dict.tokensFor([g], new Map([[g.start, fall.id]]));
    expect(t!.level).toBe(fall.l); // its own level, not the commoner 掘る's
    expect(isMarked(t!, LINE, 3)).toBe(fall.l > 0 && fall.l < 3);
  });
});

interface SenseBody {
  line: string;
  before: string[];
  after: string[];
  words: { surface: string; candidates: { id: number; term: string; gloss: string }[] }[];
}

/** Fake server: scores each candidate by its term (default 0), or answers 503. */
async function mockSense(context: BrowserContext, fits: Record<string, number> | 503) {
  const requests: SenseBody[] = [];
  await context.route(`${SERVER}/**`, async (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname !== '/sense') return route.fulfill({ json: { status: 'ok' }, headers: cors });
    const body = route.request().postDataJSON() as SenseBody;
    requests.push(body);
    if (fits === 503) return route.fulfill({ status: 503, json: { detail: 'no judgement' }, headers: cors });
    const words = body.words.map((w) => Object.fromEntries(w.candidates.map((c) => [String(c.id), fits[c.term] ?? 0])));
    return route.fulfill({ json: { words }, headers: cors });
  });
  return requests;
}

interface Row { word: string; senses?: { word: string; fit: number }[] }
async function rows(context: BrowserContext): Promise<Row[]> {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('jimaku-kasane-notebook');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    if (!db.objectStoreNames.contains('entries')) return [];
    const all = await new Promise<Row[]>((resolve) => {
      const r = db.transaction('entries').objectStore('entries').getAll();
      r.onsuccess = () => resolve(r.result as Row[]);
    });
    db.close();
    return all.map(({ word, senses }) => ({ word, senses }));
  });
}

async function play(context: BrowserContext, extensionId: string) {
  await setJimakuKey(context, 'unused');
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'ep.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(`1\n00:00:00,000 --> 00:00:20,000\n${LINE}\n`) });
  await page.bringToFront();
  await expect(overlayIn(page)).toHaveText(LINE);
  return page;
}

test.describe('scoring ambiguous words while logging', () => {
  // S3
  test('the server gets the line and every candidate with its meaning', async ({ context, extensionId }) => {
    const requests = await mockSense(context, { 惚れる: 0.9 });
    await play(context, extensionId);
    await expect.poll(() => requests.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const w = requests[0]!.words.find((x) => x.surface === 'ほれた')!;
    expect(requests[0]!.line).toBe(LINE);
    expect(w.candidates.map((c) => c.term)).toEqual(expect.arrayContaining(['掘る', '惚れる']));
    expect(w.candidates.every((c) => c.gloss.length > 0)).toBe(true);
  });

  // S4
  test('when the scene says fall for, dig is not logged', async ({ context, extensionId }) => {
    const requests = await mockSense(context, { 惚れる: 0.95, 掘る: 0.03 });
    await play(context, extensionId);
    await expect.poll(() => requests.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 2000));
    expect((await rows(context)).map((r) => r.word)).not.toContain('掘る');
  });

  // S5
  test('a word that fits is logged with every candidate score, shown on its notebook card', async ({ context, extensionId }) => {
    await mockSense(context, { 掘る: 0.9, 惚れる: 0.1 });
    await play(context, extensionId);
    await expect.poll(async () => (await rows(context)).map((r) => r.word), { timeout: 15_000 }).toEqual(['掘る']);
    const senses = (await rows(context))[0]!.senses!;
    expect(senses.map((s) => s.word)[0]).toBe('掘る'); // best first
    expect(senses.find((s) => s.word === '惚れる')!.fit).toBe(0.1);
    const nb = await context.newPage();
    await nb.goto(`chrome-extension://${extensionId}/notebook.html`);
    await expect(nb.getByText('Fit to the scene: 掘る 0.90')).toBeVisible();
  });

  // S6
  test('a word that fits no candidate well is not logged', async ({ context, extensionId }) => {
    const requests = await mockSense(context, { 掘る: 0.3, 惚れる: 0.2 });
    await play(context, extensionId);
    await expect.poll(() => requests.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 2000));
    expect(await rows(context)).toEqual([]);
  });

  // S7
  test('with no judgement from the server, logging is as before', async ({ context, extensionId }) => {
    const requests = await mockSense(context, 503);
    await play(context, extensionId);
    await expect.poll(async () => (await rows(context)).map((r) => r.word), { timeout: 15_000 }).toEqual(['掘る']);
    expect(requests.length).toBe(1);
    expect((await rows(context))[0]!.senses).toBeUndefined();
  });
});
