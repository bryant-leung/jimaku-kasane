import type { SavedCard } from './cards';
import type { JimakuFile } from './autosubs';
import type { CompareStats, HypLine } from './compare';
import type { Cue } from './cue';
import type { EpisodeInfo } from './episode';
import type { SyncResult, TimeSample } from './sync';

/** Subtitles loaded for one tab. */
export interface SubsState {
  fileName: string;
  /** Identifies the subtitle release; the offset is stored per key. */
  fileKey: string;
  cues: Cue[];
  /** Set when loaded automatically for this episode. */
  episodeKey?: string;
  /** AniList season of an auto-loaded file; the show's last offset is stored under it. */
  anilistId?: number;
  /** Lines transcribed live by the local Whisper server, added as they arrive. */
  live?: boolean;
  /** The page's own Japanese subtitle track (official, timed to this stream). */
  pageTrack?: boolean;
}

export type AutoState = 'searching' | 'loaded' | 'not-found' | 'no-key' | 'error';

/** Automatic lookup status for a tab (storage.session `auto:<tabId>`). */
export interface AutoStatus {
  key: string;
  state: AutoState;
  message: string;
  /** Jimaku has no file for this episode: the only case that switches the tab's subtitles off. */
  noFile?: boolean;
  /** HTTP status behind an 'error' (401 bad key, 429 rate limit). */
  httpStatus?: number;
  /** When it was set (ms); a "not found" goes stale so new uploads get picked up. */
  at?: number;
  /** Jimaku files for this episode, best first; set only when there was more than one to choose from. */
  files?: JimakuFile[];
  /** URL of the file in `files` that is loaded now. */
  chosen?: string;
}

/** Re-check Jimaku for an episode it didn't have after this long. */
export const NOT_FOUND_RETRY_MS = 30 * 60 * 1000;

export type ExtRequest =
  | { type: 'load-subs'; tabId: number; fileName: string; cues: Cue[] }
  /** Popup → background: load another of the episode's Jimaku files (a URL from AutoStatus.files). */
  | { type: 'pick-file'; tabId: number; url: string }
  | { type: 'get-subs'; tabId?: number }
  | { type: 'page-episode'; info: EpisodeInfo | null; title: string }
  | { type: 'video-found' }
  | { type: 'retry-auto'; tabId: number }
  /** Popup → background: let auto-sync manage this tab's file again after you set it yourself. */
  | { type: 'auto-sync-resume'; tabId: number }
  /** Popup → background: put the offset back to `to` (undo a change in the log); pauses auto-sync. */
  | { type: 'sync-undo'; tabId: number; to: number }
  | { type: 'sync-start'; tabId: number; streamId: string }
  | { type: 'prep-stop'; tabId: number }
  /** Content → background: split a line into dictionary words / look up the word at `start`. */
  | { type: 'dict-segment'; text: string }
  | { type: 'dict-lookup'; text: string; start: number; time?: number }
  /**
   * Content → background: this finished line has been on screen ~1 s (video time `time`): log its
   * hard words. `frame`: a JPEG data URL of the video's own picture (preferred). Without one,
   * `clean`: the player's control bar is hidden, so a tab screenshot can be taken.
   */
  | { type: 'notebook-line'; text: string; time: number; clean?: boolean; frame?: string }
  /** Content → background: the sound of the line logged at video time `time` (base64 WAV), once it has played. */
  | { type: 'line-clip'; text: string; time: number; wav: string }
  /** Top frame → background: where the video is in the tab (CSS px + viewport width), null in fullscreen. */
  | { type: 'video-rect'; rect: { x: number; y: number; w: number; h: number; vw: number } | null }
  /** Notebook → background: open the episode page and jump to video time `time` once its video appears. */
  | { type: 'open-scene'; url: string; time: number }
  /** Content (a frame with a video) → background: a jump waiting for this tab, if any (one-shot). */
  | { type: 'take-seek' }
  /** Popup → background: this tab's episode plan (most useful words picked of how many). */
  | { type: 'notebook-plan'; tabId: number }
  /** Popup → background: how many words the notebook holds. */
  | { type: 'notebook-count' }
  /** The video's frame found a Japanese subtitle track on the video itself (cues so far). */
  | { type: 'page-track'; label: string; cues: Cue[] }
  /** A frame without the video: replay the current line in the frame that has it. */
  | { type: 'replay-line' }
  /** Same, for looping the current line. */
  | { type: 'loop-line' }
  /** Same, for saving the current line. */
  | { type: 'save-line' }
  /** H held / released in a frame without the video. */
  | { type: 'reveal'; on: boolean }
  /** The video's frame → background: store a line/word for review (source + id added there). */
  | { type: 'save-card'; card: Omit<SavedCard, 'id' | 'source' | 'savedAt'> }
  /** Popup: score Whisper against the loaded subtitle file while you watch (or stop). */
  | { type: 'compare-start'; tabId: number }
  | { type: 'compare-stop'; tabId: number }
  /** Your tab: you jumped to `t` (e.g. skipped the opening); the prepare-ahead copy follows. */
  | { type: 'viewer-seeked'; t: number };

export type LoadResult = { ok: true; count: number; fileKey: string } | { ok: false; error: string };

export interface SubsUpdated {
  type: 'subs-updated';
  state: SubsState | null;
}

export function fileKeyFor(fileName: string, cues: readonly Cue[]): string {
  const first = cues[0]?.start ?? 0;
  const last = cues.at(-1)?.end ?? 0;
  return `${fileName}|${cues.length}|${first}|${last}`;
}

/** Storage key for the offset of one subtitle release (storage.local). */
export const offsetKey = (fileKey: string) => `offset:${fileKey}`;

/**
 * Last offset used for a show (storage.local). Releases from the same TV station sit the same
 * distance from the stream, so the next episode starts from it.
 */
export const showOffsetKey = (anilistId: number) => `showOffset:anilist:${anilistId}`;

/** Storage writes for a new offset: the file's, plus the show's when it was auto-loaded. */
export function offsetWrites(
  state: Pick<SubsState, 'fileKey' | 'anilistId' | 'live'>,
  offset: number,
): Record<string, number> {
  // Transcribed lines have their own timing: their offset says nothing about the show's subtitle files.
  const remember = state.anilistId !== undefined && !state.live;
  return {
    [offsetKey(state.fileKey)]: offset,
    ...(remember ? { [showOffsetKey(state.anilistId!)]: offset } : {}),
  };
}

/** Rounds to 0.1 s so repeated ±0.1 steps don't drift (0.1 + 0.2 ≠ 0.3). */
export const roundOffset = (s: number) => Math.round(s * 10) / 10 || 0;

/** `+0.1s`, `-1.5s`. Positive offset = subtitles shown later. */
export const formatOffset = (s: number) => `${s < 0 ? '-' : '+'}${Math.abs(s).toFixed(1)}s`;

export const autoKey = (tabId: number) => `auto:${tabId}`;
/** The Jimaku file you picked for an episode (storage.local, by episodeKey): loaded first next time. */
export const filePickKey = (episodeKey: string) => `filePick:${episodeKey}`;
export const JIMAKU_KEY = 'jimakuKey';

/** On/off switches (storage.local): everything, or per site (hostname of the page, not the player). */
// Not 'enabled': older versions wrote false there on any failed lookup, and it never came back on.
export const ENABLED_KEY = 'showSubs';
/** Transcribe a minimized copy running ahead (default) instead of your tab live. */
export const PREPARE_AHEAD_KEY = 'prepareAhead';
/** Underline words harder than this JLPT level (storage.local): 3 = N2 and up, 2 = N1 and rare (default), 1 = rare only, 0 = off. */
export const MARK_ABOVE_KEY = 'markAbove';
export const DEFAULT_MARK_ABOVE = 2;
/** Look of the Japanese line (storage.local). */
export interface SubStyle {
  /** Text size, % of the automatic size. */
  scale: number;
  /** Lift the line above its usual spot, % of the video height. */
  raise: number;
  /** Dark box behind the text. */
  box: boolean;
  /** Readings above kanji: none, on words underlined as above your level, or on every word with kanji. */
  furigana: 'off' | 'hard' | 'all';
}
export const SUB_STYLE_KEY = 'subStyle';
export const DEFAULT_SUB_STYLE: SubStyle = { scale: 100, raise: 0, box: false, furigana: 'off' };
/** Listening practice: the Japanese line stays hidden until you hold H (storage.local, default off). */
export const LISTEN_MODE_KEY = 'listenMode';
/** Pause after each Japanese line (storage.local, default off). */
export const STUDY_MODE_KEY = 'studyMode';
/** Keep each logged line's own sound in the notebook (storage.local, default off). */
export const SENTENCE_AUDIO_KEY = 'sentenceAudio';
export const DISABLED_SITES_KEY = 'disabledSites';

/** The page's hostname, also from inside a cross-origin player iframe. */
export function topHostname(): string {
  if (window === window.top) return location.hostname;
  const origins = location.ancestorOrigins;
  const top = origins?.[origins.length - 1];
  return top ? new URL(top).hostname : location.hostname;
}

/** Audio auto-sync messages between popup, background, offscreen page and content scripts. */
export type SyncMessage =
  | { type: 'sync-capture'; tabId: number; streamId: string; cues: Cue[] }
  | { type: 'sync-time-start'; tabId: number; seconds: number }
  | { type: 'sync-time-stop' }
  | { type: 'sync-time'; tabId: number; sample: TimeSample }
  | {
      type: 'sync-result';
      tabId: number;
      result: SyncResult;
      error?: string;
      mode?: 'vad' | 'energy';
      /** Diagnostics: videos that reported a clock, audio frames analysed, clock samples used. */
      clocks?: number;
      frames?: number;
      samples?: number;
    };

/**
 * Automatic sync without a click: the frame playing the video reads its audio with
 * `video.captureStream()` and streams 16 kHz frames, tagged with video time, to the offscreen page.
 */
export interface AudioFrame {
  /** Video time at the frame's centre, seconds. */
  t: number;
  /** 512 samples, 16-bit. */
  pcm: number[];
}
export type AutoSyncMessage =
  /**
   * `prior`: the show's remembered offset, if any; narrows the search. `current`: a speech offset
   * already in place (an earlier sync); the session starts refining it straight away.
   */
  | { type: 'auto-sync-begin'; tabId: number; fileKey: string; cues: Cue[]; prior?: number; current?: number }
  | { type: 'auto-sync-cancel'; tabId: number }
  /** Background → offscreen: the page reloaded, so its audio comes from a new source. */
  | { type: 'auto-sync-relisten'; tabId: number }
  /** Background → offscreen: anything running there (sync, transcription)? Answers a boolean. */
  | { type: 'offscreen-busy' }
  | { type: 'auto-listen-start'; tabId: number; fileKey: string }
  | { type: 'auto-listen-stop'; tabId: number }
  /**
   * `source` identifies the video (a page may have a muted copy, e.g. an ambient glow). `from`: the
   * background copy ("prep", transcription only) or your own tab ("viewer").
   */
  | {
      type: 'auto-audio';
      tabId: number;
      fileKey: string;
      source: string;
      from: 'prep' | 'viewer';
      frames: AudioFrame[];
    }
  /**
   * `keep`: the session goes on listening and may send a better answer later. `refined`: this
   * answer replaces one auto-sync already applied. `cutAt`: the video is cut differently from
   * this video time on, and the offset changes there. `piece`: playback moved into a part of the
   * episode with its own offset.
   */
  | {
      type: 'auto-sync-result';
      tabId: number;
      fileKey: string;
      result: SyncResult;
      error?: string;
      keep?: boolean;
      refined?: boolean;
      cutAt?: number;
      piece?: boolean;
      /** Three re-checks in a row agreed within 0.1 s: this is the final, fine-tuned offset. */
      settled?: boolean;
    }
  /** Background → offscreen: more lines for a running sync (prepared lines keep arriving). */
  | { type: 'auto-sync-cues'; tabId: number; fileKey: string; cues: Cue[] }
  /** Offscreen → background: live progress for the popup. */
  | {
      type: 'auto-sync-progress';
      tabId: number;
      fileKey: string;
      heard: number;
      speech: number;
      bestGuess?: number | null;
      confidence?: number;
      needed?: number;
    }
  /** Content → background: the video's audio can't be read (e.g. cross-origin media). */
  | { type: 'auto-audio-error'; tabId: number; fileKey: string; error: string }
  /** Background → offscreen: transcribe this tab's speech with the local server. */
  | {
      type: 'live-begin';
      tabId: number;
      fileKey: string;
      anilistId?: number;
      title: string;
      drafts?: boolean;
      /** Whose audio to transcribe: your tab (default) or the prepare-ahead copy. */
      from?: 'viewer' | 'prep';
    }
  | { type: 'live-end'; tabId: number }
  /** Offscreen → background: one speech segment to transcribe (the background calls the server). */
  | {
      type: 'live-segment';
      tabId: number;
      fileKey: string;
      start: number;
      audio: string;
      anilistId?: number;
      title: string;
      /** Segment id; drafts and the finished line share it. */
      segId: number;
      partial: boolean;
    }
  /** Background → content: newly transcribed lines. */
  /** `prepared`: from the background copy running ahead, so already correctly timed. */
  | { type: 'subs-append'; fileKey: string; cues: Cue[]; segId?: number; prepared?: boolean }
  /** Background → the minimized copy: play muted and fast, send audio as the viewer's tab. */
  | { type: 'prep-start'; viewerTabId: number; fileKey: string }
  /** The minimized copy reached the end. */
  | { type: 'prep-done'; viewerTabId: number }
  /** The minimized copy reports whether it is really playing (some players need their own button). */
  | { type: 'prep-status'; viewerTabId: number; playing: boolean; t: number }
  /** Popup → background: stop preparing ahead, fall back to live. */
  | { type: 'prep-stop'; tabId: number }
  /** Background → every frame: the one with the video replays / saves / loops the current line. */
  | { type: 'replay-line' }
  | { type: 'save-line' }
  | { type: 'loop-line' }
  | { type: 'reveal'; on: boolean }
  /** Background → the copy: you jumped to `t`; prepare from there. */
  | { type: 'prep-seek'; t: number }
  /** Background → content: draft of the line being spoken (not stored). */
  | { type: 'subs-partial'; fileKey: string; cues: Cue[]; segId: number };

/** The local transcription server (server/README.md). */
export const SERVER_URL = 'http://127.0.0.1:8765';

/**
 * Live transcription: show Whisper's rough draft while a line is spoken (storage.local). Off by
 * default: drafts change as more audio arrives; only the finished line is shown, once.
 */
export const LIVE_DRAFTS_KEY = 'liveDrafts';

/** Offset found automatically for a subtitle file (storage.local); present = don't listen again. */
export const syncedKey = (fileKey: string) => `synced:${fileKey}`;
/** The show (AniList id) of a file auto-sync handled, so your corrections are learned per show. */
export const syncedShowKey = (fileKey: string) => `syncedShow:${fileKey}`;
/**
 * When the extension last set a file's offset for you (ms). Written with every such change, so it
 * always shows up in the change event: a change without it is yours (a nudge).
 */
export const syncAtKey = (fileKey: string) => `syncAt:${fileKey}`;

/**
 * Old single global correction (storage.local): still read as a fallback until a correction is
 * learned per show (see `sync-bias.ts`, `syncBiasLog`); no longer written.
 */
export const SYNC_BIAS_KEY = 'syncBias';

export type SyncState = 'listening' | 'done' | 'failed';
export interface SyncStatus {
  state: SyncState;
  message: string;
  /** Set by the automatic (no-click) sync; the manual button stays usable meanwhile. */
  auto?: boolean;
}
export const syncKey = (tabId: number) => `sync:${tabId}`;

/** Set (storage.local) when you set a file's timing yourself: auto-sync leaves that file alone. */
export const autoOffKey = (fileKey: string) => `autoOff:${fileKey}`;

/** A timing change made for you, shown in the popup with Undo (storage.session, oldest first). */
export interface SyncLogEntry {
  fileKey: string;
  /** ms since epoch */
  at: number;
  from: number;
  to: number;
  why: 'auto' | 're-check' | 'cut' | 'button';
  confidence?: number;
  needed?: number;
  /** Video time a cut starts (why = 'cut'). */
  cutAt?: number;
}
export const syncLogKey = (tabId: number) => `syncLog:${tabId}`;
export const SYNC_LOG_MAX = 8;

/** The log with `entry` added, keeping the newest SYNC_LOG_MAX. */
export function appendSyncLog(log: readonly SyncLogEntry[] | undefined, entry: SyncLogEntry): SyncLogEntry[] {
  return [...(log ?? []), entry].slice(-SYNC_LOG_MAX);
}

/**
 * How sure a sync answer is, in words: its confidence against the bar it had to clear (twice the
 * bar or more: sure; over it: fairly sure). Null when there's nothing to judge.
 */
export function confidenceLabel(confidence: number | undefined, needed: number | undefined): string | null {
  if (confidence === undefined || needed === undefined || needed <= 0 || confidence <= 0) return null;
  const r = confidence / needed;
  return r >= 2 ? 'sure' : r >= 1 ? 'fairly sure' : 'unsure';
}

const WHY_LABEL: Record<SyncLogEntry['why'], string> = {
  auto: 'Auto-sync',
  're-check': 'Re-check',
  cut: 'Cut found',
  button: 'Sync button',
};

/** One line for the popup's log, e.g. "Re-check: +0.4s → +3.1s (sure)". */
export function describeChange(e: SyncLogEntry): string {
  const sure = confidenceLabel(e.confidence, e.needed);
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const where = e.cutAt !== undefined ? ` from ${clock(e.cutAt)}` : '';
  return `${WHY_LABEL[e.why]}: ${formatOffset(e.from)} → ${formatOffset(e.to)}${where}${sure ? ` (${sure})` : ''}`;
}

/** Compare mode (storage.session): Whisper's lines for the loaded file and the running score. */
export interface CompareState {
  fileKey: string;
  lines: HypLine[];
  stats: CompareStats | null;
  /** Set when it couldn't start (e.g. server not running). */
  error?: string;
}
export const compareKey = (tabId: number) => `compare:${tabId}`;
/** Finished scores per subtitle file (storage.local), for the evaluation report. */
export interface CompareReport {
  fileName: string;
  anilistId?: number;
  at: string;
  stats: CompareStats;
}
export const COMPARE_REPORTS_KEY = 'compareReports';
