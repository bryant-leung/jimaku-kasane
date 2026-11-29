/**
 * After a big seek (skipping ahead), auto-sync checks the timing where you landed within about a
 * minute, instead of waiting for 90 s of audio and three agreeing checks: the stretch you jumped
 * over may hold a cut. Small seeks (replaying a line) change nothing.
 *
 * Run: npm run test:e2e -- e2e/pr-56-sync-after-seek.spec.ts
 */
import { test as unit } from '@playwright/test';
import type { Cue } from '../extension/src/lib/cue';
import { BIG_SEEK_S, CUT_CHECKS, SEEK_CHECKS, SEEK_CHECK_S, recentFor, refineCheck, type RefineState } from '../extension/src/lib/sync';
import { expect } from './fixtures/extension';

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const FRAME = 0.032;
const REFINE_EVERY_S = 20;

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
 * Plays the given stretches of video time one after another (a seek between each), with the
 * offscreen session's timing: a re-check every 20 s of audio, 300 s kept, and after a big seek
 * the next check 30 s after landing. `bigSeeks: false` acts as before this change.
 */
function play(
  cues: Cue[],
  offsetAt: (t: number) => number | null,
  stretches: [number, number][],
  seed: number,
  bigSeeks = true,
) {
  const rand = rng(seed);
  const st: RefineState = { pieces: [{ from: -Infinity, offset: 2 }], pending: null, pendingPiece: 0, cutPending: null };
  const points: { t: number; db: number }[] = [];
  const applied: { at: number; offset: number; cutAt?: number }[] = [];
  let heard = 0;
  let lastCheck = 0;
  let sinceSeek = 0;
  let bigSeek = false;
  let lastT: number | null = null;
  for (const [from, to] of stretches) {
    for (let t = from; t < to; t += FRAME) {
      if (lastT !== null && Math.abs(t - lastT - FRAME) > 0.5) {
        sinceSeek = 0;
        st.cutPending = null;
        bigSeek = bigSeeks && Math.abs(t - lastT) >= BIG_SEEK_S;
        if (bigSeek) lastCheck = heard + SEEK_CHECK_S - REFINE_EVERY_S;
      }
      lastT = t;
      sinceSeek++;
      heard += FRAME;
      const off = offsetAt(t);
      const talking = off === null ? rand() < 0.6 : cues.some((c) => c.start + off <= t && t < c.end + off);
      points.push({ t, db: talking ? 0.75 + rand() * 0.25 : rand() * 0.15 });
      if (points.length > 300 / FRAME) points.shift();
      if (heard - lastCheck >= REFINE_EVERY_S) {
        lastCheck = heard;
        const recent = recentFor(points, sinceSeek, bigSeek, FRAME);
        const r = refineCheck(st, points, recent?.recent ?? null, cues, t, recent?.checks);
        if (r.apply !== null) applied.push({ at: Math.round(t), offset: r.apply, ...(r.cutAt !== undefined ? { cutAt: r.cutAt } : {}) });
      }
    }
  }
  return { st, applied };
}

unit.describe('which recent audio is checked', () => {
  const points = Array.from({ length: 4000 }, (_, i) => ({ t: i * FRAME, db: 0 }));
  const n = (s: number) => Math.round(s / FRAME);
  unit(`after a big seek: everything since it once there's ${SEEK_CHECK_S} s, with ${SEEK_CHECKS} agreeing checks`, () => {
    expect(recentFor(points, n(29), true, FRAME)).toBeNull();
    const r = recentFor(points, n(40), true, FRAME)!;
    expect(r.recent).toHaveLength(n(40));
    expect(r.checks).toBe(SEEK_CHECKS);
  });
  unit(`otherwise: the last 90 s since the last seek, with ${CUT_CHECKS} agreeing checks`, () => {
    expect(recentFor(points, n(60), false, FRAME)).toBeNull();
    const r = recentFor(points, n(100), false, FRAME)!;
    expect(r.recent).toHaveLength(n(90));
    expect(r.checks).toBe(CUT_CHECKS);
    expect(recentFor(points, n(100), true, FRAME)!.checks).toBe(CUT_CHECKS); // a full window wins
  });
});

unit.describe('skipping over a cut', () => {
  // +2 s until a 30 s recap at 400 s, +32 s after it. You watch 100–300 s, then jump to 11:40.
  const offsetAt = (t: number) => (t < 400 ? 2 : t < 430 ? null : 32);
  for (const seed of [1, 2, 3]) {
    unit(`the new timing is found within a minute of landing (seed ${seed})`, () => {
      const cues = dialogue(1000, rng(seed));
      const { st, applied } = play(cues, offsetAt, [[100, 300], [700, 830]], seed + 20);
      expect(applied).toHaveLength(1);
      expect(Math.abs(applied[0]!.offset - 32)).toBeLessThanOrEqual(0.1);
      expect(applied[0]!.cutAt).toBeGreaterThanOrEqual(700);
      expect(applied[0]!.cutAt).toBeLessThan(701); // the piece starts where you landed
      expect(applied[0]!.at).toBeLessThanOrEqual(760);
      expect(st.pieces[0]!.offset).toBe(2); // before the jump: unchanged
    });

    unit(`before this change it took longer (seed ${seed})`, () => {
      const cues = dialogue(1000, rng(seed));
      const { applied } = play(cues, offsetAt, [[100, 300], [700, 830]], seed + 20, false);
      expect(applied.filter((a) => a.at <= 760)).toEqual([]);
    });
  }
});

unit.describe('nothing changes', () => {
  for (const seed of [4, 5]) {
    unit(`a big seek within an uncut episode (seed ${seed})`, () => {
      const cues = dialogue(1500, rng(seed));
      const { applied, st } = play(cues, () => 2, [[100, 300], [800, 1000]], seed + 20);
      expect(applied).toEqual([]);
      expect(st.pieces).toHaveLength(1);
    });
  }

  unit('replaying lines (small seeks back) every 30 s', () => {
    const cues = dialogue(1500, rng(6));
    const stretches: [number, number][] = [];
    for (let t = 100; t < 700; t += 30) stretches.push([t - 3, t + 30]);
    expect(play(cues, () => 2, stretches, 26).applied).toEqual([]);
  });
});
