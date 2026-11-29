/**
 * Fixes from the review of the sync work (#52–#58): a reload keeps auto-sync hearing the page; a
 * new file in the tab stops the old file's session; pressing Sync hands the timing back to
 * auto-sync (also when the button finds nothing); the Sync button no longer closes the offscreen
 * page under other work; a cut found earlier than a known one keeps it.
 *
 * Run: npm run test:e2e -- e2e/pr-60-sync-audit.spec.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test as unit, type BrowserContext, type Page } from '@playwright/test';
import { pieceAt, splitAt } from '../extension/src/lib/sync';
import { FIXTURES, SITE, expect, loadFile, openPopup, test } from './fixtures/extension';

const meta = JSON.parse(readFileSync(path.join(FIXTURES, 'speech-music.json'), 'utf8')) as {
  speech: { start: number; end: number }[];
};
const ts = (s: number) => {
  const ms = Math.round(Math.max(0, s) * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `00:${p(Math.floor(ms / 60000))}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const srtFor = (early: number, tag = '') =>
  meta.speech.map((s, i) => `${i + 1}\n${ts(s.start - early)} --> ${ts(s.end - early)}\nline ${i + 1}${tag}\n`).join('\n');
const file = (name: string, body: string) => ({ name, mimeType: 'application/x-subrip', buffer: Buffer.from(body) });

/** Does the offscreen page have a sync or transcription session running? */
const busy = (popup: Page) =>
  popup.evaluate(() =>
    (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime
      .sendMessage({ type: 'offscreen-busy' })
      .catch(() => 'no offscreen page'),
  );
const localKeys = (context: BrowserContext, prefix: string) =>
  context.serviceWorkers()[0]!.evaluate(
    (p) =>
      (globalThis as unknown as { chrome: { storage: { local: { get(k: null): Promise<Record<string, unknown>> } } } }).chrome.storage.local
        .get(null)
        .then((all) => Object.keys(all).filter((k) => k.startsWith(p))),
    prefix,
  );

unit.describe('pieces', () => {
  unit('a cut found earlier than one already known keeps that one', () => {
    let pieces = splitAt([{ from: -Infinity, offset: 1 }], 1000, 25);
    pieces = splitAt(pieces, 500, 8);
    expect(pieces).toEqual([
      { from: -Infinity, offset: 1 },
      { from: 500, offset: 8 },
      { from: 1000, offset: 25 },
    ]);
    expect(pieces[pieceAt(pieces, 700)]!.offset).toBe(8);
    expect(pieces[pieceAt(pieces, 1200)]!.offset).toBe(25);
    // The same start again replaces it.
    expect(splitAt(pieces, 500, 9).filter((p) => p.from === 500)).toEqual([{ from: 500, offset: 9 }]);
  });
});

test.describe('sessions', () => {
  test('a new file in the tab stops the old file’s session, even when the new one is left alone', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    // File B, paused by a nudge.
    await loadFile(popup, file('b.srt', srtFor(0, ' b')));
    await expect.poll(() => busy(popup)).toBe(true);
    await popup.getByRole('button', { name: '+0.1s' }).click();
    await expect.poll(() => localKeys(context, 'autoOff:')).toHaveLength(1);
    await expect.poll(() => busy(popup)).toBe(false);
    // File A gets a session; going back to B (paused) must stop A's.
    await loadFile(popup, file('a.srt', srtFor(3.2, ' a')));
    await expect.poll(() => busy(popup)).toBe(true);
    await loadFile(popup, file('b.srt', srtFor(0, ' b')));
    await expect.poll(() => busy(popup)).toBe(false);
  });

  test('pressing Sync hands the timing back to auto-sync, also when the button finds nothing', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('b.srt', srtFor(0)));
    await popup.getByRole('button', { name: '+0.1s' }).click();
    await expect.poll(() => localKeys(context, 'autoOff:')).toHaveLength(1);
    await expect.poll(() => busy(popup)).toBe(false);
    // The button's capture fails here (no real tab audio stream in tests).
    const tabId = Number(new URL(popup.url()).searchParams.get('tabId'));
    await popup.evaluate(
      (id) =>
        (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime.sendMessage({
          type: 'sync-start',
          tabId: id,
          streamId: 'not-a-stream',
        }),
      tabId,
    );
    await expect(popup.getByText(/^Audio capture failed/)).toBeVisible({ timeout: 15_000 });
    expect(await localKeys(context, 'autoOff:')).toEqual([]); // no longer paused
    await expect.poll(() => busy(popup)).toBe(true); // auto-sync carries on
  });

  test('a page reload keeps auto-sync hearing the page', async ({ context, extensionId }) => {
    test.setTimeout(150_000);
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('early.srt', srtFor(3.2)));
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-sync: listening while you watch… [1-9]\d*s heard/)).toBeVisible({ timeout: 30_000 });
    await page.reload(); // a new page: its audio comes from a new source
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-synced: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 120_000 });
  });
});
