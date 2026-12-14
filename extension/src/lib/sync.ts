import type { Cue } from './cue';

/**
 * One audio measurement at a wall-clock moment (ms since epoch): speech-band loudness in dB
 * (`energy` mode) or voice probability 0–1 from the VAD model (`vad` mode).
 */
export interface EnergyFrame {
  at: number;
  db: number;
}

/** `vad`: voice probabilities (robust to music). `energy`: loudness fallback. */
export type SyncMode = 'vad' | 'energy';

/** The video's currentTime observed at a wall-clock moment. */
export interface TimeSample {
  at: number;
  t: number;
  playing: boolean;
  rate: number;
  /** Which video reported it (a page can have several, e.g. a muted background clip). */
  source?: string;
  /** On-screen area in px², and whether the video is silent. */
  area?: number;
  muted?: boolean;
}

/**
 * Keeps only the clock of the video the audio comes from: playing and audible, then the largest.
 * Mixing two videos' clocks scrambles the alignment.
 */
export function pickClock(samples: TimeSample[]): { samples: TimeSample[]; sources: number } {
  const groups = new Map<string, TimeSample[]>();
  for (const s of samples) {
    const key = s.source ?? '';
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const score = (g: TimeSample[]) => {
    const audible = g.some((s) => s.playing && !s.muted) ? 1 : 0;
    const area = Math.max(...g.map((s) => s.area ?? 0));
    return [audible, area, g.length];
  };
  const best = [...groups.values()].sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!;
  })[0];
  return { samples: best ?? [], sources: groups.size };
}

export interface SyncResult {
  /** Offset to apply (positive = subtitles later), or null when no clear match. */
  offset: number | null;
  /** Best shift found even when not confident enough to apply (diagnostics). */
  bestGuess: number | null;
  confidence: number;
  /** Confidence required for the signal used. */
  needed?: number;
  speechSeconds: number;
}

const BIN = 0.05; // seconds per bin
const MAX_SAMPLE_GAP_MS = 1000;
export const SEARCH_RANGE = 60; // ± seconds (TV and streaming cuts can differ by tens of seconds)
export const MIN_CONFIDENCE = 4;
/** Caption-start matching scores higher on noise (wrong episode reached 5.3; right one 9.4). */
export const MIN_CONFIDENCE_GAPLESS = 7;
const MIN_SPEECH_SECONDS = 8;
/** Above this share of time covered by cues, subtitles are treated as gapless (TV captions). */
const GAPLESS_COVERAGE = 0.7;

/** Maps audio frames onto video time using the latest time sample; drops paused or stale stretches. */
export function toVideoTime(frames: EnergyFrame[], samples: TimeSample[]): { t: number; db: number }[] {
  const sorted = [...samples].sort((a, b) => a.at - b.at);
  const out: { t: number; db: number }[] = [];
  let i = -1;
  for (const f of [...frames].sort((a, b) => a.at - b.at)) {
    while (i + 1 < sorted.length && sorted[i + 1]!.at <= f.at) i++;
    const s = sorted[i];
    if (!s || !s.playing || f.at - s.at > MAX_SAMPLE_GAP_MS) continue;
    out.push({ t: s.t + ((f.at - s.at) / 1000) * s.rate, db: f.db });
  }
  return out;
}

const LOCAL_WINDOW_S = 3;

/**
 * Speech activity per 50 ms bin of video time: loudness above the local average (3 s window),
 * clamped at 0. Subtracting the local average cancels steady background music, which would
 * otherwise make every bin look like speech.
 */
export function speechMask(
  points: readonly { t: number; db: number }[],
  mode: SyncMode = 'energy',
): { start: number; bins: Float32Array; speechAbove: number } {
  if (points.length === 0) return { start: 0, bins: new Float32Array(), speechAbove: 0 };
  let start = Infinity;
  let end = -Infinity;
  for (const p of points) {
    start = Math.min(start, p.t);
    end = Math.max(end, p.t);
  }
  const n = Math.floor((end - start) / BIN) + 1;
  const sum = new Float64Array(n);
  const count = new Float64Array(n);
  for (const p of points) {
    const i = Math.floor((p.t - start) / BIN);
    sum[i]! += p.db;
    count[i]! += 1;
  }
  const level = Array.from(sum, (v, i) => (count[i] ? v / count[i]! : Number.NaN));
  // The VAD already separates voice from music: use its probability as is.
  if (mode === 'vad') return { start, bins: Float32Array.from(level), speechAbove: 0.5 };
  const half = Math.round(LOCAL_WINDOW_S / BIN / 2);
  const bins = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(level[i]!)) {
      bins[i] = Number.NaN;
      continue;
    }
    let total = 0;
    let k = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) {
      if (!Number.isNaN(level[j]!)) {
        total += level[j]!;
        k++;
      }
    }
    bins[i] = Math.max(0, level[i]! - total / k);
  }
  return { start, bins, speechAbove: 3 };
}

/**
 * Finds the shift that best lines cue intervals up with detected speech.
 * A cue at time T shows at video time T + offset.
 */
/** With a remembered offset for the show, a clear peak within ±PRIOR_WINDOW of it is enough. */
export const PRIOR_WINDOW_S = 1.5;
export const PRIOR_MIN_CONFIDENCE = 3;

export function bestOffset(
  mask: { start: number; bins: Float32Array; speechAbove: number },
  cues: readonly Cue[],
  prior?: number,
): SyncResult {
  const valid = [...mask.bins.keys()].filter((i) => !Number.isNaN(mask.bins[i]!));
  // Bins clearly above their surroundings count as speech for the "heard enough" check.
  const speechSeconds = valid.filter((i) => mask.bins[i]! > mask.speechAbove).length * BIN;
  const none = { offset: null, bestGuess: null, confidence: 0, speechSeconds };
  if (valid.length === 0 || speechSeconds < MIN_SPEECH_SECONDS) return none;

  const steps = Math.round(SEARCH_RANGE / BIN);
  const n = mask.bins.length + 2 * steps;
  const firstT = mask.start - SEARCH_RANGE;

  // Signal 1 (gappy subtitle files): speech overlaps cue intervals.
  const coverage = new Float32Array(n);
  // Signal 2 (back-to-back TV captions, where intervals cover ~90% of the time): speech starts
  // line up with cue starts. Each start is a ±0.25 s triangle.
  const starts = new Float32Array(n);
  const spread = Math.round(0.25 / BIN);
  for (const c of cues) {
    const from = Math.max(0, Math.ceil((c.start - firstT) / BIN));
    const to = Math.min(n, Math.ceil((c.end - firstT) / BIN));
    for (let k = from; k < to; k++) coverage[k] = 1;
    const k0 = Math.round((c.start - firstT) / BIN);
    for (let d = -spread; d <= spread; d++) {
      const k = k0 + d;
      if (k >= 0 && k < n) starts[k] = Math.max(starts[k]!, 1 - Math.abs(d) / (spread + 1));
    }
  }
  // Speech onsets: how much speech rose over the previous 0.3 s.
  const lookback = Math.round(0.3 / BIN);
  const onset = new Float32Array(mask.bins.length);
  for (const i of valid) {
    let prev = 0;
    let k = 0;
    for (let j = Math.max(0, i - lookback); j < i; j++) {
      if (!Number.isNaN(mask.bins[j]!)) {
        prev += mask.bins[j]!;
        k++;
      }
    }
    onset[i] = Math.max(0, mask.bins[i]! - (k ? prev / k : 0));
  }

  const mean = valid.reduce((sum, i) => sum + mask.bins[i]!, 0) / valid.length;
  const onsetMean = valid.reduce((sum, i) => sum + onset[i]!, 0) / valid.length;
  const overlapScores: number[] = [];
  const startScores: number[] = [];
  for (let s = -steps; s <= steps; s++) {
    let overlap = 0;
    let start = 0;
    // speech at video time v pairs with the cue at v - offset
    for (const i of valid) {
      const k = i + steps - s;
      overlap += (mask.bins[i]! - mean) * coverage[k]!;
      start += (onset[i]! - onsetMean) * starts[k]!;
    }
    overlapScores.push(overlap);
    startScores.push(start);
  }
  // Back-to-back captions have no timing in their intervals, gappy files little in their starts:
  // use the signal that fits the file. (Taking the better of both doubles the false matches.)
  const covered = coverage.reduce((a, b) => a + b, 0) / n;
  const gapless = covered > GAPLESS_COVERAGE;
  const toOffset = (k: number) => Math.round((k - steps) * BIN * 10) / 10 || 0;
  const evaluate = (scores: number[], needed: number) => {
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const sd = Math.sqrt(scores.reduce((a, v) => a + (v - avg) ** 2, 0) / scores.length) || 1;
    const z = (k: number) => (scores[k]! - avg) / sd;
    const best = scores.reduce((b, v, k) => (v > scores[b]! ? k : b), 0);
    let local: { offset: number; confidence: number } | null = null;
    if (prior !== undefined) {
      const centre = Math.round(prior / BIN) + steps;
      const reach = Math.round(PRIOR_WINDOW_S / BIN);
      let k0 = -1;
      for (let k = Math.max(0, centre - reach); k <= Math.min(scores.length - 1, centre + reach); k++) {
        if (k0 < 0 || scores[k]! > scores[k0]!) k0 = k;
      }
      if (k0 >= 0) local = { offset: toOffset(k0), confidence: z(k0) };
    }
    return { offset: toOffset(best), confidence: z(best), needed, local };
  };
  const top = gapless
    ? evaluate(startScores, MIN_CONFIDENCE_GAPLESS)
    : evaluate(overlapScores, MIN_CONFIDENCE);
  if (top.confidence >= top.needed) {
    return { offset: top.offset, bestGuess: top.offset, confidence: top.confidence, needed: top.needed, speechSeconds };
  }
  // The show's remembered offset narrows the search: a clear peak right there is enough.
  const nearPrior = top.local;
  if (nearPrior && nearPrior.confidence >= PRIOR_MIN_CONFIDENCE) {
    return { offset: nearPrior.offset, bestGuess: nearPrior.offset, confidence: nearPrior.confidence, needed: PRIOR_MIN_CONFIDENCE, speechSeconds };
  }
  return { offset: null, bestGuess: top.offset, confidence: top.confidence, needed: top.needed, speechSeconds };
}

export const AGREE_CHECKS = 3;
export const AGREE_WITHIN_S = 0.2;
export const AGREE_MIN_CONFIDENCE = 4;

/**
 * An answer repeated across successive checks (each on more audio) is strong evidence even when
 * no single check clears the bar. Returns the agreed offset, or null.
 */
export function agreedOffset(history: SyncResult[]): number | null {
  const last = history.slice(-AGREE_CHECKS);
  if (last.length < AGREE_CHECKS) return null;
  if (last.some((r) => r.bestGuess === null || r.confidence < AGREE_MIN_CONFIDENCE)) return null;
  const guesses = last.map((r) => r.bestGuess!);
  if (Math.max(...guesses) - Math.min(...guesses) > AGREE_WITHIN_S) return null;
  return guesses.at(-1)!;
}

/** Moving a show's established offset by more than this needs the answer repeated on more audio. */
export const CHANGE_NEEDS_PROOF_S = 0.5;

/**
 * The offset to apply after the latest check, or null to keep listening. Close to the show's
 * remembered offset (`prior`), one confident check is enough; a bigger change must be found again
 * on the next check (5 s more audio), so a short stretch of music or chatter can't move a show
 * that was right from −0.7 s to −1.8 s.
 */
export function settledOffset(history: SyncResult[], prior?: number): number | null {
  const last = history.at(-1);
  if (!last) return null;
  if (last.offset === null) return agreedOffset(history); // already repeated across checks
  if (prior === undefined || Math.abs(last.offset - prior) <= CHANGE_NEEDS_PROOF_S + 1e-9) return last.offset;
  const prev = history.at(-2);
  const again = prev?.offset ?? null;
  return again !== null && Math.abs(again - last.offset) <= AGREE_WITHIN_S + 1e-9 ? last.offset : null;
}

/** A re-check must move the offset at least this much to matter (smaller is measurement noise). */
export const REFINE_MOVE_MIN_S = 0.3;

/**
 * One re-check of an offset already in place (`current`), on everything heard so far. A different
 * answer is only applied when the next re-check finds it again (`pending` carries it between
 * checks), so a stretch of music or chatter can't move a good offset, while a first answer that
 * was fooled (e.g. by an opening song) is replaced once enough dialogue has played.
 */
export function refineStep(
  result: SyncResult,
  current: number,
  pending: number | null,
  minMove = REFINE_MOVE_MIN_S,
): { apply: number | null; pending: number | null } {
  const found = result.offset;
  if (found === null || Math.abs(found - current) < minMove) return { apply: null, pending: null };
  if (pending !== null && Math.abs(pending - found) <= AGREE_WITHIN_S + 1e-9) return { apply: found, pending: null };
  return { apply: null, pending: found };
}

/** Fine-tune: this many consecutive re-checks within FINE_WITHIN_S of each other end the sync. */
export const FINE_RUNS = 3;
export const FINE_WITHIN_S = 0.1;

/**
 * Adds one re-check's raw offset (null: no answer) to the recent run. When the last FINE_RUNS
 * agree within FINE_WITHIN_S, returns their mean as the settled offset.
 */
export function fineStep(runs: number[], found: number | null): { runs: number[]; settled: number | null } {
  if (found === null) return { runs: [], settled: null };
  const next = [...runs, found].slice(-FINE_RUNS);
  const agree = next.length === FINE_RUNS && Math.max(...next) - Math.min(...next) <= FINE_WITHIN_S + 1e-9;
  return { runs: next, settled: agree ? next.reduce((a, b) => a + b, 0) / FINE_RUNS : null };
}

/** Window for judging how unbroken the voice is around each moment. */
const SONG_WINDOW_S = 20;
/** Share of that window with voice above which it sounds like singing, not dialogue. */
const SONG_VOICED_SHARE = 0.85;
/** Unbroken voice must last this long to count as a song (openings and endings run ~90 s). */
const SONG_MIN_S = 30;
/** Longer than this is more likely rapid dialogue than one song: kept. */
const SONG_MAX_S = 180;
/** A song may run this much longer than the gap the subtitle file leaves for it. */
const SONG_GAP_SLACK_S = 15;

/** The longest stretch without a line (from 0 to the first line, or between lines), in seconds. */
export function longestCueGap(cues: readonly Cue[]): number {
  let gap = cues.length ? cues[0]!.start : 0;
  let end = cues.length ? cues[0]!.end : 0;
  for (const c of cues) {
    gap = Math.max(gap, c.start - end);
    end = Math.max(end, c.end);
  }
  return gap;
}

/**
 * Removes stretches that sound like a song (voice almost without a break for 30 s or more) from a
 * voice-probability mask. Dialogue pauses between lines; an opening or ending song doesn't, and
 * subtitle files usually have no lines for it, so lining dialogue up against the singing is the
 * most common wrong answer. Only songs that fit a gap the file leaves are removed: a file with
 * lyric lines, or with rapid dialogue and no long gap, is left alone.
 */
export function maskSongs(
  mask: { start: number; bins: Float32Array; speechAbove: number },
  cues: readonly Cue[],
): { start: number; bins: Float32Array; speechAbove: number } {
  const gap = longestCueGap(cues);
  if (gap < SONG_MIN_S) return mask;
  const n = mask.bins.length;
  const half = Math.round(SONG_WINDOW_S / BIN / 2);
  const voiced = new Float64Array(n + 1);
  const valid = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = mask.bins[i]!;
    voiced[i + 1] = voiced[i]! + (!Number.isNaN(v) && v > mask.speechAbove ? 1 : 0);
    valid[i + 1] = valid[i]! + (Number.isNaN(v) ? 0 : 1);
  }
  const singing = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    const k = valid[b]! - valid[a]!;
    // Only judge with most of a window heard, so the edges of what was heard aren't guessed at.
    if (k >= half && (voiced[b]! - voiced[a]!) / k >= SONG_VOICED_SHARE) singing[i] = 1;
  }
  const bins = Float32Array.from(mask.bins);
  const minRun = Math.round(SONG_MIN_S / BIN);
  const maxRun = Math.round(Math.min(SONG_MAX_S, gap + SONG_GAP_SLACK_S) / BIN);
  for (let i = 0; i < n; ) {
    if (!singing[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && singing[j]) j++;
    // The window centre trails the song's edges by up to half a window: take those too.
    if (j - i >= minRun && j - i <= maxRun) bins.fill(Number.NaN, Math.max(0, i - half), Math.min(n, j + half));
    i = j;
  }
  return { start: mask.start, bins, speechAbove: mask.speechAbove };
}

/**
 * Offsets by part of the episode: `offset` applies from video time `from` until the next piece.
 * A stream cut differently from the subtitle file (a recap, an ad break, a longer opening) needs
 * a different offset after the cut. The first piece starts at -Infinity.
 */
export interface OffsetPiece {
  from: number;
  offset: number;
}

/** Index of the piece playing at video time `t`. */
export function pieceAt(pieces: readonly OffsetPiece[], t: number): number {
  let i = 0;
  while (i + 1 < pieces.length && pieces[i + 1]!.from <= t) i++;
  return i;
}

/**
 * The pieces with a new one from `from` on, until the next piece that was already there (a cut
 * found earlier in the episode than one already known doesn't undo that one).
 */
export function splitAt(pieces: readonly OffsetPiece[], from: number, offset: number): OffsetPiece[] {
  return [...pieces.filter((p) => p.from !== from), { from, offset }].sort((a, b) => a.from - b.from);
}

/** Recent audio (since the last seek) checked on its own for a cut. */
export const CUT_WINDOW_S = 90;
/** A cut moves the offset at least this much; less is left to the ordinary re-checks. */
export const CUT_MIN_S = 1;
/** Successive recent-window checks that must agree (they overlap, so more than two). */
export const CUT_CHECKS = 3;

/**
 * One check of the recent audio for a cut: a different offset (≥ 1 s away) found confidently on
 * CUT_CHECKS successive checks. `pending` carries the candidate and how often it was found.
 */
export function cutStep(
  recent: SyncResult,
  current: number,
  pending: { offset: number; count: number } | null,
  checks = CUT_CHECKS,
): { apply: number | null; pending: { offset: number; count: number } | null } {
  const found = recent.offset;
  if (found === null || Math.abs(found - current) < CUT_MIN_S) return { apply: null, pending: null };
  const count = pending && Math.abs(pending.offset - found) <= AGREE_WITHIN_S + 1e-9 ? pending.count + 1 : 1;
  if (count >= checks) return { apply: found, pending: null };
  return { apply: null, pending: { offset: found, count } };
}

/** A jump at least this far is a big seek (skipping ahead, not replaying a line). */
export const BIG_SEEK_S = 30;
/** After a big seek, the audio since it is checked on its own once there's this much. */
export const SEEK_CHECK_S = 30;
/** Checks in a row that must agree on that audio (it doesn't overlap a cut's start: fewer). */
export const SEEK_CHECKS = 2;

/**
 * The recent audio to check for a cut, and how many checks must agree: the last CUT_WINDOW_S since
 * the last seek; or, sooner after a big seek, everything since it (the stretch you jumped over may
 * hold a cut, so where you landed is checked straight away). Null while there's too little.
 */
export function recentFor(
  points: readonly { t: number; db: number }[],
  sinceSeek: number,
  bigSeek: boolean,
  frameS: number,
): { recent: { t: number; db: number }[]; checks: number } | null {
  const window = Math.round(CUT_WINDOW_S / frameS);
  if (sinceSeek >= window) return { recent: points.slice(-window), checks: CUT_CHECKS };
  if (bigSeek && sinceSeek >= Math.round(SEEK_CHECK_S / frameS)) return { recent: points.slice(-sinceSeek), checks: SEEK_CHECKS };
  return null;
}

/** Re-check state carried between checks (see `refineCheck`). */
export interface RefineState {
  pieces: OffsetPiece[];
  /** A re-check's different answer for piece `pendingPiece`, waiting to be found again. */
  pending: number | null;
  pendingPiece: number;
  cutPending: { offset: number; count: number } | null;
}

/**
 * One re-check of an offset in place, at playhead `t`:
 * 1. re-align the piece playing now on everything heard in it (see `refineStep`);
 * 2. otherwise check `recent` (the last CUT_WINDOW_S of audio since the last seek, or null when
 *    there isn't that much) on its own: a confident different offset on several checks in a row
 *    means the video is cut differently from there on, so a new piece starts where that audio
 *    began (see `cutStep`). Needs earlier audio in the same piece to compare with.
 * Updates `st`; returns the offset to apply now, if any, and where a cut starts.
 */
export function refineCheck(
  st: RefineState,
  points: readonly { t: number; db: number }[],
  recent: readonly { t: number; db: number }[] | null,
  cues: readonly Cue[],
  t: number,
  cutChecks = CUT_CHECKS,
): { apply: number | null; result: SyncResult | null; cutAt?: number } {
  const i = pieceAt(st.pieces, t);
  const piece = st.pieces[i]!;
  const until = st.pieces[i + 1]?.from ?? Infinity;
  const inPiece = points.filter((p) => p.t >= piece.from && p.t < until);
  if (st.pendingPiece !== i) st.pending = null;
  st.pendingPiece = i;
  const result = alignPoints(inPiece, cues, 'vad', piece.offset);
  const step = refineStep(result, piece.offset, st.pending);
  st.pending = step.pending;
  if (step.apply !== null) {
    piece.offset = step.apply;
    st.cutPending = null;
    return { apply: step.apply, result };
  }
  if (!recent || recent.length === 0 || inPiece.length < 2 * recent.length) return { apply: null, result };
  const found = alignPoints(recent, cues, 'vad');
  const cut = cutStep(found, piece.offset, st.cutPending, cutChecks);
  st.cutPending = cut.pending;
  if (cut.apply === null) return { apply: null, result };
  const from = recent[0]!.t;
  st.pieces = splitAt(st.pieces, from, cut.apply);
  st.pending = null;
  return { apply: cut.apply, result: found, cutAt: from };
}

/** Aligns measurements already in video time (e.g. captured in the video's own frame). */
export function alignPoints(
  points: readonly { t: number; db: number }[],
  cues: readonly Cue[],
  mode: SyncMode = 'vad',
  prior?: number,
): SyncResult {
  const mask = speechMask(points, mode);
  return bestOffset(mode === 'vad' ? maskSongs(mask, cues) : mask, cues, prior);
}

export function computeSync(
  frames: EnergyFrame[],
  samples: TimeSample[],
  cues: readonly Cue[],
  mode: SyncMode = 'energy',
): SyncResult {
  const mask = speechMask(toVideoTime(frames, pickClock(samples).samples), mode);
  return bestOffset(mode === 'vad' ? maskSongs(mask, cues) : mask, cues);
}
