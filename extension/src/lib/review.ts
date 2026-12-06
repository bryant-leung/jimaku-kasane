/**
 * Daily review in the notebook: a word comes back after 1 day, then about 2, 4, 8… if you answer
 * Good (Easy: ×3, at least 4 days); Again brings it back in 10 minutes and restarts at 1 day.
 * New words are capped per day. Each review shows a different sighting of the word.
 */
import type { WordCard } from './notebook-view';

/** word → state. Lives in storage.local, so the backup covers it and no database upgrade is needed. */
export const REVIEWS_KEY = 'notebookReviews';
/** Setting: new words introduced per day (0 = none). */
export const REVIEW_NEW_KEY = 'notebookReviewNew';
export const DEFAULT_REVIEW_NEW = 10;

const DAY = 86_400_000;
const AGAIN_MS = 10 * 60_000;

export interface ReviewState {
  /** When it is next due (ms). */
  due: number;
  /** Days until the next review after a correct answer. */
  interval: number;
  /** Reviews so far: picks which sighting to show next. */
  reps: number;
  /** When it was first reviewed (ms): counts against the day's new-word cap. */
  first: number;
}
export type Grade = 'again' | 'good' | 'easy';

export function grade(state: ReviewState | undefined, g: Grade, now: number): ReviewState {
  const prev = state?.interval ?? 0;
  const base = { reps: (state?.reps ?? 0) + 1, first: state?.first ?? now };
  if (g === 'again') return { ...base, interval: 1, due: now + AGAIN_MS };
  const interval = g === 'easy' ? Math.max(4, Math.ceil(prev * 3)) : Math.max(1, Math.ceil(prev * 2));
  return { ...base, interval, due: now + interval * DAY };
}

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** Words due now (oldest first), then new ones (most sightings first) up to what is left of today's cap. */
export function reviewQueue(
  cards: readonly WordCard[],
  states: Readonly<Record<string, ReviewState>>,
  skip: ReadonlySet<string>,
  now: number,
  newCap: number,
): WordCard[] {
  const live = cards.filter((c) => !skip.has(c.word));
  const due = live.filter((c) => states[c.word] && states[c.word]!.due <= now).sort((a, b) => states[a.word]!.due - states[b.word]!.due);
  const today = startOfDay(now);
  const startedToday = Object.values(states).filter((s) => s.first >= today).length;
  const fresh = live
    .filter((c) => !states[c.word])
    .sort((a, b) => b.seen.length - a.seen.length || a.word.localeCompare(b.word))
    .slice(0, Math.max(0, newCap - startedToday));
  return [...due, ...fresh];
}

/** A different sighting each review, oldest cycle first. */
export const sightingFor = (card: WordCard, reps: number) => card.seen[reps % card.seen.length]!;
