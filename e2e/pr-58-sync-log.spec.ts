/**
 * The popup lists the timing changes made for you (auto-sync, re-checks, cuts, the Sync button;
 * not switches between parts of an episode) with how sure each was and an Undo button; Undo isn't
 * learned as your usual correction; Undo puts the offset back and pauses auto-sync for
 * the file, and "Resume auto-sync" hands it back (also after a manual nudge).
 *
 * Run: npm run test:e2e -- e2e/pr-58-sync-log.spec.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test as unit } from '@playwright/test';
import { appendSyncLog, confidenceLabel, describeChange, SYNC_LOG_MAX, type SyncLogEntry } from '../extension/src/lib/subs';
import { FIXTURES, SITE, expect, loadFile, openPopup, test } from './fixtures/extension';

const entry = (o: Partial<SyncLogEntry>): SyncLogEntry => ({ fileKey: 'f', at: 0, from: 0, to: 3.1, why: 'auto', ...o });

unit.describe('wording', () => {
  unit('how sure: twice the bar or more is sure, over it fairly sure, else unsure', () => {
    expect(confidenceLabel(8, 4)).toBe('sure');
    expect(confidenceLabel(5, 4)).toBe('fairly sure');
    expect(confidenceLabel(3.5, 4)).toBe('unsure');
    expect(confidenceLabel(0, 4)).toBeNull();
    expect(confidenceLabel(undefined, undefined)).toBeNull();
  });

  unit('one line per change', () => {
    expect(describeChange(entry({ confidence: 8, needed: 4 }))).toBe('Auto-sync: +0.0s → +3.1s (sure)');
    expect(describeChange(entry({ why: 're-check', from: 0.4, confidence: 5, needed: 4 }))).toBe('Re-check: +0.4s → +3.1s (fairly sure)');
    expect(describeChange(entry({ why: 'cut', from: 2, to: 32, cutAt: 410, confidence: 9, needed: 4 }))).toBe(
      'Cut found: +2.0s → +32.0s from 6:50 (sure)',
    );
    expect(describeChange(entry({ why: 'button', to: -1.2, confidence: 4.5, needed: 4 }))).toBe('Sync button: +0.0s → -1.2s (fairly sure)');
  });

  unit(`keeps the newest ${SYNC_LOG_MAX}`, () => {
    let log: SyncLogEntry[] = [];
    for (let i = 0; i < SYNC_LOG_MAX + 3; i++) log = appendSyncLog(log, entry({ at: i }));
    expect(log).toHaveLength(SYNC_LOG_MAX);
    expect(log[0]!.at).toBe(3);
    expect(log.at(-1)!.at).toBe(SYNC_LOG_MAX + 2);
  });
});

test.describe('in the popup', () => {
  test.describe.configure({ mode: 'serial' });
  const meta = JSON.parse(readFileSync(path.join(FIXTURES, 'speech-music.json'), 'utf8')) as {
    speech: { start: number; end: number }[];
  };
  const ts = (s: number) => {
    const ms = Math.round(Math.max(0, s) * 1000);
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `00:${p(Math.floor(ms / 60000))}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  const srt = meta.speech.map((s, i) => `${i + 1}\n${ts(s.start - 3.2)} --> ${ts(s.end - 3.2)}\nline ${i + 1}\n`).join('\n');
  const file = { name: 'early.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) };

  test('an auto-sync change is listed with how sure it was; Undo puts it back and pauses; Resume hands it back', async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(180_000);
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file);
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-synced: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 90_000 });

    const log = popup.getByRole('region', { name: 'Timing changes made for you' });
    await expect(log.getByRole('listitem')).toHaveCount(1);
    await expect(log.getByRole('listitem')).toContainText(/Auto-sync: \+0\.0s → \+3\.[0-4]s \((sure|fairly sure)\)/);
    const resume = popup.getByRole('button', { name: 'Resume auto-sync' });
    await expect(resume).toBeHidden();

    await log.getByRole('button', { name: 'Undo: back to +0.0s' }).click();
    await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.0s');
    await expect(popup.getByText(/^Undone: offset \+0\.0s\. Auto-sync is paused/)).toBeVisible();
    await expect(resume).toBeVisible();
    await page.waitForTimeout(45_000); // paused: no re-check moves it
    await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.0s');
    // Going back to an earlier answer isn't learned as your usual correction.
    const biasLog = await context.serviceWorkers()[0]!.evaluate(() =>
      (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome.storage.local
        .get('syncBiasLog')
        .then((s) => s.syncBiasLog ?? {}),
    );
    expect(biasLog).toEqual({});

    await resume.click();
    await expect(resume).toBeHidden();
    await expect(popup.getByText(/^Auto-sync re-checked on more audio: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 90_000 });
    await expect(log.getByRole('listitem').first()).toContainText(/Re-check: \+0\.0s → \+3\.[0-4]s/);
    // That re-check's write is the extension's, not yours: auto-sync isn't paused again.
    await page.waitForTimeout(3000);
    await expect(resume).toBeHidden();
  });

  test('a manual nudge while auto-sync listens offers Resume auto-sync', async ({ context, extensionId }) => {
    test.setTimeout(90_000);
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file);
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-sync: (checking|listening)/)).toBeVisible({ timeout: 30_000 });
    await popup.getByRole('button', { name: '+0.1s' }).click();
    await expect(popup.getByRole('button', { name: 'Resume auto-sync' })).toBeVisible();
  });
});
