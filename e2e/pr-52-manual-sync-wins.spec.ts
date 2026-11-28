/**
 * A manual offset change stops the background auto-sync for that file, so its late answer
 * can't overwrite the timing you set.
 *
 * Run: npm run test:e2e -- e2e/pr-52-manual-sync-wins.spec.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES, SITE, expect, loadFile, openPopup, test } from './fixtures/extension';

const meta = JSON.parse(readFileSync(path.join(FIXTURES, 'speech-music.json'), 'utf8')) as {
  speech: { start: number; end: number }[];
};
const ts = (s: number) => {
  const ms = Math.round(Math.max(0, s) * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `00:${p(Math.floor(ms / 60000))}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const srt = meta.speech.map((s, i) => `${i + 1}\n${ts(s.start - 3.2)} --> ${ts(s.end - 3.2)}\nline ${i + 1}\n`).join('\n');

test('nudging the offset while auto-sync listens stops it from overwriting yours', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  await page.goto(`${SITE}/talk`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'early.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await page.bringToFront();
  await expect(popup.getByText(/^Auto-sync: listening while you watch/)).toBeVisible({ timeout: 30_000 });

  await popup.getByRole('button', { name: '+0.1s' }).click();
  await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.1s');

  // Without the fix, auto-sync lands on about +3.2 s within ~40 s of audio.
  await page.waitForTimeout(45_000);
  await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.1s');
  await expect(popup.getByText(/^Auto-synced/)).toHaveCount(0);
});
