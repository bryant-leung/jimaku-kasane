import type { DictEntry, WordMatch } from './dict';

/** A word is logged only when its best entry fits the scene at least this well (0..1). */
export const FIT_MIN = 0.5;
const MAX_CANDIDATES = 4;

/** One entry of an ambiguous word with how well the model thinks it fits the line. */
export interface Sense {
  id: number;
  word: string;
  meaning: string;
  fit: number;
}

/** The judged word: the entry to use, and every candidate's score (best first). */
export interface Judged {
  pin: number;
  fit: number;
  senses: Sense[];
}

export interface SenseWordRequest {
  surface: string;
  candidates: { id: number; term: string; gloss: string }[];
}

const termOf = (e: DictEntry) => e.k[0] ?? e.r[0] ?? '';
const glossOf = (e: DictEntry) => e.s.slice(0, 2).map(([, g]) => g).join(' / ').slice(0, 200);

/** The entries a word could mean (the part-of-speech fits first, as `lookupWord` orders them); under two is not ambiguous. */
export function candidatesOf(m: WordMatch): DictEntry[] {
  return m.entries.slice(0, MAX_CANDIDATES);
}

export function wordRequest(surface: string, entries: readonly DictEntry[]): SenseWordRequest {
  return { surface, candidates: entries.map((e) => ({ id: e.id, term: termOf(e), gloss: glossOf(e) })) };
}

/** Best candidate by fit; ties keep the dictionary's own order. Null if the scores don't cover the entries. */
export function judge(entries: readonly DictEntry[], scores: Record<string, number>): Judged | null {
  const senses: Sense[] = [];
  for (const e of entries) {
    const fit = scores[String(e.id)];
    if (typeof fit !== 'number' || Number.isNaN(fit)) return null;
    senses.push({ id: e.id, word: termOf(e), meaning: glossOf(e), fit });
  }
  senses.sort((a, b) => b.fit - a.fit);
  return senses[0] ? { pin: senses[0].id, fit: senses[0].fit, senses } : null;
}
