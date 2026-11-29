/**
 * Videos cut differently from the subtitle file (a recap, an ad break, a longer opening): auto-sync
 * notices the timing change in the recent audio and keeps an offset per part of the episode, so
 * the lines are right after the cut, and before it again when you seek back.
 *
 * Run: npm run test:e2e -- e2e/pr-55-sync-cuts.spec.ts
 */
import { test as unit } from '@playwright/test';
import type { Cue } from '../extension/src/lib/cue';
import {
  CUT_CHECKS,
  CUT_WINDOW_S,
  cutStep,
  pieceAt,
  refineCheck,
  splitAt,
  type RefineState,
  type SyncResult,
} from '../extension/src/lib/sync';
import { expect } from './fixtures/extension';

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const found = (offset: number | null): SyncResult => ({ offset, bestGuess: offset, confidence: 6, speechSeconds: 40 });
const FRAME = 0.032;

function dialogue(until: number, rand: () => number): Cue[] {
  const cues: Cue[] = [];
  for (let t = 1; t < until; ) {
    const len = 0.8 + rand() * 2.2;
    cues.push({ start: t, end: t + len, text: 'x' });
    t += len + 0.3 + rand() * 2.2;
  }
  return cues;
}

/**
 * Plays video time `from`→`to` and runs a re-check every 20 s, like the offscreen session (300 s of
 * audio kept; the recent window is the last 90 s). `offsetAt(t)` is the real offset at video time
 * t (null: voice that matches no line, e.g. a recap). Returns what was applied, and when.
 */
function play(cues: Cue[], offsetAt: (t: number) => number | null, from: number, to: number, start: number, seed: number) {
  const rand = rng(seed);
  const st: RefineState = { pieces: [{ from: -Infinity, offset: start }], pending: null, pendingPiece: 0, cutPending: null };
  const points: { t: number; db: number }[] = [];
  const applied: { at: number; offset: number; cutAt?: number }[] = [];
  const window = Math.round(CUT_WINDOW_S / FRAME);
  let next = from + 20;
  for (let t = from; t < to; t += FRAME) {
    const off = offsetAt(t);
    const talking = off === null ? rand() < 0.6 : cues.some((c) => c.start + off <= t && t < c.end + off);
    points.push({ t, db: talking ? 0.75 + rand() * 0.25 : rand() * 0.15 });
    if (points.length > 300 / FRAME) points.shift();
    if (t >= next) {
      next += 20;
      const recent = points.length >= window ? points.slice(-window) : null;
      const r = refineCheck(st, points, recent, cues, t);
      if (r.apply !== null) applied.push({ at: Math.round(t), offset: r.apply, ...(r.cutAt !== undefined ? { cutAt: r.cutAt } : {}) });
    }
  }
  return { st, applied };
}

unit.describe('pieces', () => {
  unit('the piece playing at a time, and splitting at a cut', () => {
    const pieces = [{ from: -Infinity, offset: 2 }];
    expect(pieceAt(pieces, 100)).toBe(0);
    const cut = splitAt(pieces, 400, 32);
    expect(cut).toEqual([{ from: -Infinity, offset: 2 }, { from: 400, offset: 32 }]);
    expect(pieceAt(cut, 399.9)).toBe(0);
    expect(pieceAt(cut, 400)).toBe(1);
    // A cut found earlier than one already known keeps that one (it used to drop it).
    expect(splitAt(cut, 300, 10)).toEqual([
      { from: -Infinity, offset: 2 },
      { from: 300, offset: 10 },
      { from: 400, offset: 32 },
    ]);
  });
});

unit.describe('cut rule', () => {
  unit(`a cut needs the same offset (≥ 1 s away) on ${CUT_CHECKS} recent checks in a row`, () => {
    expect(cutStep(found(2.5), 2, null)).toEqual({ apply: null, pending: null }); // < 1 s: not a cut
    let p = cutStep(found(32), 2, null);
    expect(p).toEqual({ apply: null, pending: { offset: 32, count: 1 } });
    p = cutStep(found(32.1), 2, p.pending);
    expect(p.apply).toBeNull();
    expect(cutStep(found(32.1), 2, p.pending).apply).toBe(32.1);
    // A different answer starts over.
    expect(cutStep(found(10), 2, p.pending)).toEqual({ apply: null, pending: { offset: 10, count: 1 } });
    expect(cutStep(found(null), 2, p.pending)).toEqual({ apply: null, pending: null });
  });
});

unit.describe('a 30 s recap inserted at 6:40 (stream cut differently from the subtitles)', () => {
  for (const seed of [1, 2, 3]) {
    unit(`the offset changes once, from around the cut (seed ${seed})`, () => {
      const cues = dialogue(1000, rng(seed));
      // +2 s before the recap; the recap (400–430 s) matches no line; +32 s after it.
      const offsetAt = (t: number) => (t < 400 ? 2 : t < 430 ? null : 32);
      const { st, applied } = play(cues, offsetAt, 100, 800, 2, seed + 10);
      expect(applied).toHaveLength(1);
      const [cut] = applied;
      expect(Math.abs(cut!.offset - 32)).toBeLessThanOrEqual(0.1);
      expect(cut!.cutAt).toBeGreaterThanOrEqual(400);
      expect(cut!.cutAt).toBeLessThanOrEqual(520); // the recent window starts after the cut
      expect(cut!.at).toBeLessThanOrEqual(640); // noticed within ~4 min of the cut
      // Seeking back before the cut plays with the old offset again.
      expect(st.pieces[pieceAt(st.pieces, 200)]!.offset).toBe(2);
      expect(st.pieces[pieceAt(st.pieces, 700)]!.offset).toBe(cut!.offset);
    });
  }
});

unit.describe('no cut', () => {
  for (const seed of [4, 5, 6]) {
    unit(`a whole episode at one offset is left alone (seed ${seed})`, () => {
      const cues = dialogue(1500, rng(seed));
      const { st, applied } = play(cues, () => 2, 100, 1400, 2, seed + 10);
      expect(applied).toEqual([]);
      expect(st.pieces).toHaveLength(1);
    });
  }

  unit('a minute of chatter that matches no line is not a cut', () => {
    const cues = dialogue(1200, rng(7));
    const offsetAt = (t: number) => (t > 500 && t < 560 ? null : 2);
    const { applied } = play(cues, offsetAt, 100, 1000, 2, 17);
    expect(applied).toEqual([]);
  });
});
