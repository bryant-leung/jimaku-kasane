/**
 * Fine-tune: after auto-sync is in place, it keeps re-checking until 3 consecutive re-checks agree
 * within 0.1 s, applies their mean (even a 0.1–0.3 s move the old dead band ignored), then stops.
 *
 * Run: npm run test:e2e -- e2e/pr-98-fine-tune-sync.spec.ts
 */
import { expect, test } from '@playwright/test';
import { fineStep } from '../extension/src/lib/sync';

const feed = (xs: (number | null)[]) => {
  let runs: number[] = [];
  return xs.map((x) => {
    const r = fineStep(runs, x);
    runs = r.runs;
    return r.settled;
  });
};

test('settles on the mean once 3 in a row agree within 0.1 s', () => {
  const out = feed([0.3, 0.4, 0.35]);
  expect(out.slice(0, 2)).toEqual([null, null]);
  expect(out[2]).toBeCloseTo(0.35, 5);
});

test('a run that disagrees keeps it going; the window slides', () => {
  expect(feed([0.1, 0.5, 0.3, 0.3, 0.3])).toEqual([null, null, null, null, 0.3]);
});

test('a re-check with no answer breaks the streak', () => {
  expect(feed([0.2, 0.2, null, 0.2, 0.2])).toEqual([null, null, null, null, null]);
});

test('a spread of exactly 0.1 s counts; 0.2 s does not', () => {
  expect(feed([0.2, 0.3, 0.2])[2]).not.toBeNull();
  expect(feed([0.2, 0.4, 0.2])[2]).toBeNull();
});
