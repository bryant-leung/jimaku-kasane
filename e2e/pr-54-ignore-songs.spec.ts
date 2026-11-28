/**
 * Opening and ending songs don't skew sync: stretches of almost unbroken voice that fit a gap the
 * subtitle file leaves (no lines for the song) are left out of the alignment. Files with lyric
 * lines, or with rapid dialogue and no long gap, are left alone.
 *
 * Run: npm run test:e2e -- e2e/pr-54-ignore-songs.spec.ts
 */
import { test as unit } from '@playwright/test';
import type { Cue } from '../extension/src/lib/cue';
import { alignPoints, bestOffset, longestCueGap, maskSongs, speechMask } from '../extension/src/lib/sync';
import { expect } from './fixtures/extension';

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
/** Lines of `len` (+ up to `lenR`) seconds with `gap` (+ up to `gapR`) between them. */
function lines(from: number, until: number, rand: () => number, len = 0.8, lenR = 2.2, gap = 0.3, gapR = 2.2): Cue[] {
  const cues: Cue[] = [];
  for (let t = from; t < until; ) {
    const l = len + rand() * lenR;
    cues.push({ start: t, end: t + l, text: 'x' });
    t += l + gap + rand() * gapR;
  }
  return cues;
}
/** Voice probabilities (32 ms frames): high while a line (shifted by `offset`) or the song plays. */
function voice(cues: Cue[], offset: number, to: number, song: [number, number] | null, rand: () => number) {
  const points: { t: number; db: number }[] = [];
  for (let t = 0; t < to; t += 0.032) {
    const singing = song !== null && t >= song[0] && t < song[1] && rand() > 0.08;
    const talking = cues.some((c) => c.start + offset <= t && t < c.end + offset);
    points.push({ t, db: singing || talking ? 0.75 + rand() * 0.25 : rand() * 0.15 });
  }
  return points;
}
const removedSeconds = (points: { t: number; db: number }[], cues: Cue[]) => {
  const before = speechMask(points, 'vad');
  const after = maskSongs(before, cues);
  return (after.bins.filter(Number.isNaN).length - before.bins.filter(Number.isNaN).length) * 0.05;
};

unit.describe('longest gap in a subtitle file', () => {
  unit('counts the stretch before the first line and between lines', () => {
    const cue = (start: number, end: number) => ({ start, end, text: 'x' });
    expect(longestCueGap([cue(5, 7), cue(8, 9)])).toBe(5);
    expect(longestCueGap([cue(1, 3), cue(4, 6), cue(96, 98)])).toBe(90);
    expect(longestCueGap([cue(1, 10), cue(2, 4), cue(12, 13)])).toBe(2); // overlapping lines
    expect(longestCueGap([])).toBe(0);
  });
});

unit.describe('opening song', () => {
  const offset = 2.0;
  for (const seed of [1, 2, 3, 4, 5]) {
    unit(`a 90 s song after a cold open: synced at 90 s heard, where it wasn't before (seed ${seed})`, () => {
      const rand = rng(seed);
      // A 25 s cold open, the song with no lines (25–115 s), then the episode.
      const cues = [...lines(0, 25, rand), ...lines(115, 400, rand)];
      const points = voice(cues, offset, 90, [25 + offset, 115 + offset], rng(seed + 50));
      expect(bestOffset(speechMask(points, 'vad'), cues).offset).toBeNull(); // the singing drowns it out
      const r = alignPoints(points, cues, 'vad');
      expect(r.offset).toBe(offset);
      expect(r.confidence).toBeGreaterThan(6);
    });
  }

  unit('removes the song, not the dialogue around it', () => {
    const rand = rng(9);
    const cues = [...lines(0, 25, rand), ...lines(115, 400, rand)];
    const points = voice(cues, offset, 200, [25 + offset, 115 + offset], rng(59));
    const removed = removedSeconds(points, cues);
    expect(removed).toBeGreaterThan(85);
    expect(removed).toBeLessThan(115); // the song plus at most half a window on each side
  });
});

unit.describe('left alone', () => {
  unit('ordinary dialogue', () => {
    const rand = rng(3);
    const cues = [...lines(0, 25, rand), ...lines(115, 400, rand)]; // the file does have a gap
    expect(removedSeconds(voice(cues, 0, 300, null, rng(4)).filter((p) => p.t > 120), cues)).toBe(0);
  });

  unit('rapid dialogue in a file with no long gap (e.g. lyric lines for the song)', () => {
    const rand = rng(5);
    const cues = lines(0, 400, rand, 2, 3, 0.1, 0.4);
    const points = voice(cues, 2, 120, null, rng(6));
    expect(removedSeconds(points, cues)).toBe(0);
    expect(alignPoints(points, cues, 'vad').offset).toBe(2);
  });

  unit('a song with lyric lines (no gap to fit): nothing removed', () => {
    const rand = rng(7);
    const lyrics = lines(25, 115, rand, 3, 2, 0.2, 0.3);
    const cues = [...lines(0, 25, rand), ...lyrics, ...lines(115, 400, rand)];
    expect(removedSeconds(voice(cues, 2, 200, [27, 117], rng(8)), cues)).toBe(0);
  });
});
