/**
 * Continuous auto-sync: once an offset is in place, auto-sync keeps re-checking it on everything
 * heard and replaces it only when a different answer is found twice in a row. A first answer
 * fooled by an opening song is corrected; a good offset survives a noisy stretch; a file synced
 * earlier is re-checked when it is opened again; switching subtitles off and on doesn't stop it
 * listening.
 *
 * Run: npm run test:e2e -- e2e/pr-53-continuous-sync.spec.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test as unit } from '@playwright/test';
import type { Cue } from '../extension/src/lib/cue';
import { alignPoints, refineStep, type SyncResult } from '../extension/src/lib/sync';
import { FIXTURES, SITE, expect, loadFile, openPopup, test } from './fixtures/extension';

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const result = (offset: number | null): SyncResult => ({ offset, bestGuess: offset, confidence: 5, speechSeconds: 30 });

/** Dialogue cues from `from` to `until`, 0.8–3 s lines with 0.3–2.5 s gaps. */
function dialogue(from: number, until: number, rand: () => number): Cue[] {
  const cues: Cue[] = [];
  for (let t = from; t < until; ) {
    const len = 0.8 + rand() * 2.2;
    cues.push({ start: t, end: t + len, text: 'x' });
    t += len + 0.3 + rand() * 2.2;
  }
  return cues;
}

/**
 * Voice probabilities (32 ms frames) from video time `from` to `to`: high where a cue shifted by
 * `offset` is active, and almost unbroken during the opening song (`song`, video time), which has
 * no cues, as in most subtitle files.
 */
function voice(cues: Cue[], offset: number, from: number, to: number, song: [number, number], rand: () => number) {
  const points: { t: number; db: number }[] = [];
  for (let t = from; t < to; t += 0.032) {
    const singing = t >= song[0] && t < song[1] && rand() > 0.08;
    const talking = cues.some((c) => c.start + offset <= t && t < c.end + offset);
    points.push({ t, db: singing || talking ? 0.75 + rand() * 0.25 : rand() * 0.15 });
  }
  return points;
}

unit.describe('re-check rule', () => {
  unit('ignores answers within 0.3 s of the offset in place', () => {
    expect(refineStep(result(1.2), 1.0, null)).toEqual({ apply: null, pending: null });
    expect(refineStep(result(null), 1.0, 2.0)).toEqual({ apply: null, pending: null });
  });

  unit('a different answer must be found twice in a row before it is applied', () => {
    const first = refineStep(result(-3.1), 1.0, null);
    expect(first).toEqual({ apply: null, pending: -3.1 });
    expect(refineStep(result(-3.0), 1.0, first.pending)).toEqual({ apply: -3.0, pending: null });
    // A second answer somewhere else only replaces the waiting one.
    expect(refineStep(result(5.0), 1.0, first.pending)).toEqual({ apply: null, pending: 5.0 });
  });
});

unit.describe('re-checking on more audio', () => {
  const rand = rng(11);
  const offset = 2.0;
  // A cold open, a 90 s opening song with no lines, then the episode.
  const cues = [...dialogue(0, 8, rand), ...dialogue(100, 400, rand)];
  const song: [number, number] = [8 + offset, 98 + offset];
  const points = voice(cues, offset, 0, 300, song, rng(5));

  unit('corrects a first answer fooled by the opening song', () => {
    let current = -30; // e.g. dialogue lined up against the singing
    let pending: number | null = null;
    const applied: number[] = [];
    for (let heard = 120; heard <= 300; heard += 20) {
      const step = refineStep(alignPoints(points.filter((p) => p.t < heard), cues, 'vad', current), current, pending);
      pending = step.pending;
      if (step.apply !== null) applied.push((current = step.apply));
    }
    expect(applied.length).toBe(1);
    expect(Math.abs(current - offset)).toBeLessThanOrEqual(0.1);
  });

  unit('leaves a correct offset alone through a noisy stretch', () => {
    const noisy = points.map((p) => (p.t > 150 && p.t < 190 ? { t: p.t, db: rand() } : p));
    let current = offset;
    let pending: number | null = null;
    for (let heard = 120; heard <= 300; heard += 20) {
      const step = refineStep(alignPoints(noisy.filter((p) => p.t < heard), cues, 'vad', current), current, pending);
      pending = step.pending;
      if (step.apply !== null) current = step.apply;
    }
    expect(current).toBe(offset);
  });
});

test.describe('in the browser', () => {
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

  test('a wrong earlier sync is corrected by re-checks when the episode is opened again', async ({ context, extensionId }) => {
    test.setTimeout(180_000);
    const file = { name: 'early.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) };
    const first = await context.newPage();
    await first.goto(`${SITE}/talk-loop`);
    let popup = await openPopup(context, extensionId, first);
    await loadFile(popup, file);
    await first.bringToFront();
    await expect(popup.getByText(/^Auto-synced: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 90_000 });
    await first.close();
    await popup.close();

    // As if that sync had been fooled: offset and sync record both say 0.
    const sw = context.serviceWorkers()[0]!;
    await sw.evaluate(async () => {
      type Local = { get(k: null): Promise<Record<string, unknown>>; set(v: object): Promise<void> };
      const local = (globalThis as unknown as { chrome: { storage: { local: Local } } }).chrome.storage.local;
      const all = await local.get(null);
      const fileKey = Object.keys(all).find((k) => k.startsWith('synced:'))!.slice('synced:'.length);
      await local.set({ [`offset:${fileKey}`]: 0, [`synced:${fileKey}`]: 0 });
    });

    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file);
    await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.0s');
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-sync re-checked on more audio: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 120_000 });
    await expect(popup.getByLabel('Subtitle offset')).toHaveText(/^\+3\.[0-4]s$/);
  });

  test('switching subtitles off and on while auto-sync listens does not leave it deaf', async ({ context, extensionId }) => {
    test.setTimeout(150_000);
    const page = await context.newPage();
    await page.goto(`${SITE}/talk-loop`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, { name: 'early.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
    await expect(popup.getByText(/^Auto-sync: (checking|listening)/)).toBeVisible({ timeout: 30_000 });
    const box = popup.getByLabel('Show Japanese subtitles');
    await box.uncheck();
    await box.check();
    await page.bringToFront();
    await expect(popup.getByText(/^Auto-synced: offset \+3\.[0-4]s$/)).toBeVisible({ timeout: 120_000 });
  });
});
