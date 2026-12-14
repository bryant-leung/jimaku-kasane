import { browser, type Browser } from 'wxt/browser';
import { downloadSubs, fetchHttp, resolveSubs, type Franchise } from '@/lib/autosubs';
import { MIN_CONFIDENCE } from '@/lib/sync';
import { base64ToBytes, isWav, MAX_CLIP_BYTES } from '@/lib/clip';
import { loadTokenizer, type Morph } from '@/lib/tokenizer';
import { groupWords, type WordGroup } from '@/lib/words';
import { GrammarMatcher, type GrammarMatch } from '@/lib/grammar';
import { DEFAULT_PER_EPISODE, episodeCandidates, PER_EPISODE_KEY, planEpisode, wordOf, type PlanReply } from '@/lib/episode-plan';
import {
  addClip,
  addEntries,
  allEntries,
  cardEntry,
  countEntries,
  cropBox,
  type VideoRect,
  DEFAULT_LOG_ABOVE,
  episodeEntries,
  IGNORED_KEY,
  LEARNED_KEY,
  LOG_ABOVE_KEY,
  pickNew,
  SHOT_WIDTH,
  type NotebookEntry,
  isWebUrl,
} from '@/lib/notebook';
import { BIAS_LOG_KEY, biasFor, recordCorrection, type BiasLog } from '@/lib/sync-bias';
import type { Cue } from '@/lib/cue';
import { compareLines } from '@/lib/compare';
import { badgeFor } from '@/lib/badge';
import { Dictionary, isMarked, type DictEntry, type Token, type WordMatch } from '@/lib/dict';
import { FIT_MIN, candidatesOf, judge, wordRequest, type Judged } from '@/lib/senses';
import { GENRES_KEY } from '@/lib/genres';
import { SAVED_CARDS_KEY, type SavedCard } from '@/lib/cards';
import { HISTORY_KEY, addToHistory, historyEntry, type HistoryEntry } from '@/lib/history';
import { episodeKey, type EpisodeInfo } from '@/lib/episode';
import {
  JIMAKU_KEY,
  NOT_FOUND_RETRY_MS,
  PREPARE_AHEAD_KEY,
  SERVER_URL,
  autoKey,
  filePickKey,
  fileKeyFor,
  formatOffset,
  roundOffset,
  offsetKey,
  offsetWrites,
  showOffsetKey,
  syncKey,
  syncedKey,
  syncAtKey,
  autoOffKey,
  appendSyncLog,
  syncLogKey,
  type SyncLogEntry,
  LIVE_DRAFTS_KEY,
  syncedShowKey,
  SYNC_BIAS_KEY,
  type AutoSyncMessage,
  type SyncMessage,
  type SyncStatus,
  type AutoStatus,
  type ExtRequest,
  type LoadResult,
  type SubsState,
  type SubsUpdated,
  COMPARE_REPORTS_KEY,
  ENABLED_KEY,
  compareKey,
  type CompareReport,
  type CompareState,
  SENTENCE_AUDIO_KEY,
} from '@/lib/subs';

// storage.session: survives SW restarts and page reloads, cleared when the browser quits.
const session = browser.storage.session;
const tabKey = (tabId: number) => `tab:${tabId}`;
const pageKey = (tabId: number) => `page:${tabId}`;
const videoKey = (tabId: number) => `video:${tabId}`;
const titleKey = (tabId: number) => `title:${tabId}`;
const urlKey = (tabId: number) => `url:${tabId}`;
/** The page has its own Japanese track: no Jimaku lookup, no Whisper. */
const pageTrackKey = (tabId: number) => `pagetrack:${tabId}`;

// --- Prepare ahead: a minimized copy of the episode plays muted at 1.5× and is transcribed, so
// lines reach your tab before they're spoken. prep tab id → your tab.
interface Prep {
  viewer: number;
  windowId: number;
  fileKey: string;
  /** The copy reported it is playing. */
  playing?: boolean;
}
/** No word from the copy by then → it didn't start: transcribe your tab live instead. */
const PREP_START_TIMEOUT_MS = 25_000;
const PREP_KEY = 'prepTabs';
const getPreps = async () => ((await session.get(PREP_KEY))[PREP_KEY] as Record<string, Prep> | undefined) ?? {};
const setPreps = (preps: Record<string, Prep>) => session.set({ [PREP_KEY]: preps });
async function prepOf(tabId: number): Promise<Prep | undefined> {
  return (await getPreps())[tabId];
}
async function prepForViewer(viewer: number): Promise<[number, Prep] | undefined> {
  const found = Object.entries(await getPreps()).find(([, p]) => p.viewer === viewer);
  return found ? [Number(found[0]), found[1]] : undefined;
}

async function startPrep(viewer: number, url: string, fileKey: string): Promise<boolean> {
  try {
    // Open blank, then load the episode: the window and its tab exist before any page loads.
    const win = await browser.windows.create({ url: 'about:blank', state: 'minimized', focused: false });
    const prepTab = win?.tabs?.[0]?.id;
    if (prepTab === undefined || win?.id === undefined) return false;
    await setPreps({ ...(await getPreps()), [prepTab]: { viewer, windowId: win.id, fileKey } });
    await browser.tabs.update(prepTab, { url });
    await browser.tabs.update(prepTab, { muted: true }).catch(() => {}); // Chrome-level mute, page unaware
    // Keep you on your episode: the copy shouldn't take focus (some setups open it as a tab).
    const viewerTab = await browser.tabs.get(viewer).catch(() => null);
    if (viewerTab) {
      await browser.tabs.update(viewer, { active: true }).catch(() => {});
      await browser.windows.update(viewerTab.windowId, { focused: true }).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

/** Ends preparing for `viewer`; with `fallBackToLive`, your tab transcribes live instead. */
async function stopPrep(viewer: number, fallBackToLive: boolean): Promise<void> {
  const found = await prepForViewer(viewer);
  if (found) {
    const [prepTab, prep] = found;
    const preps = await getPreps();
    delete preps[prepTab];
    await setPreps(preps);
    await browser.windows.remove(prep.windowId).catch(() => {});
  }
  const state = (await session.get(tabKey(viewer)))[tabKey(viewer)] as SubsState | undefined;
  if (!fallBackToLive || !state?.live) return;
  await ensureOffscreen();
  await browser.runtime.sendMessage({
    type: 'live-begin',
    tabId: viewer,
    fileKey: state.fileKey,
    anilistId: state.anilistId,
    title: state.fileName,
    drafts: await liveDrafts(),
    from: 'viewer',
  } satisfies AutoSyncMessage);
  await browser.tabs
    .sendMessage(viewer, { type: 'auto-listen-start', tabId: viewer, fileKey: state.fileKey } satisfies AutoSyncMessage)
    .catch(() => {});
  await updateAutoMessage(viewer, 'Transcribing live with Whisper: lines appear a few seconds after they\'re spoken.');
}

/** Replaces the part of the popup's "Auto:" line after the Jimaku result. */
async function updateAutoMessage(tabId: number, tail: string): Promise<void> {
  const cur = (await session.get(autoKey(tabId)))[autoKey(tabId)] as AutoStatus | undefined;
  if (!cur) return;
  const head = cur.message.split(' Transcribing')[0]!.split(' Preparing')[0]!;
  await session.set({ [autoKey(tabId)]: { ...cur, message: `${head} ${tail}` } satisfies AutoStatus });
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const SHOW_TTL_MS = 12 * 60 * 60 * 1000;

/** AniList franchise lookups cached per title (storage.local). */
const franchiseCache = {
  async get(title: string): Promise<Franchise | null> {
    const key = `show:${title.toLowerCase()}`;
    const hit = (await browser.storage.local.get(key))[key] as { at: number; f: Franchise } | undefined;
    return hit && Date.now() - hit.at < SHOW_TTL_MS ? hit.f : null;
  },
  async set(title: string, f: Franchise): Promise<void> {
    await browser.storage.local.set({ [`show:${title.toLowerCase()}`]: { at: Date.now(), f } });
  },
};

/** Only extension pages (the popup) may load subtitles, not content scripts. */
const fromExtensionPage = (sender: Browser.runtime.MessageSender) =>
  sender.url?.startsWith(browser.runtime.getURL('/')) ?? false;

async function stopLive(tabId: number): Promise<void> {
  await stopPrep(tabId, false);
  await browser.runtime.sendMessage({ type: 'live-end', tabId } satisfies AutoSyncMessage).catch(() => {});
  await browser.tabs.sendMessage(tabId, { type: 'auto-listen-stop', tabId } satisfies AutoSyncMessage).catch(() => {});
}

/** The tab moved to an episode with no file: the last episode's lines must not stay on it. */
async function dropOtherEpisodeSubs(tabId: number, episodeKey: string): Promise<void> {
  const current = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  // Your own file and the page's track carry no episode key: they stay.
  if (!current?.episodeKey || current.episodeKey === episodeKey) return;
  // Compare first: its Stop button goes away with the lines, and auto-sync then ends the listening.
  if (await compareOf(tabId)) await stopCompare(tabId);
  await stopAutoSession(tabId);
  if (current.live) await stopLive(tabId);
  // You may have loaded a file (or the page's track arrived) while those stopped.
  const now = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  if (now?.fileKey !== current.fileKey) return;
  await session.remove(tabKey(tabId));
  await browser.tabs.sendMessage(tabId, { type: 'subs-updated', state: null } satisfies SubsUpdated).catch(() => {});
}

/**
 * The page's own Japanese track: official and timed to this stream, so it beats Jimaku and Whisper.
 * Called again as the track grows (streamed subtitles arrive in pieces); the file key stays the same.
 */
async function usePageTrack(tabId: number, label: string, cues: Cue[]): Promise<void> {
  const current = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  const fileName = `Page subtitles (${label})`;
  if (!current?.pageTrack) {
    await session.set({ [pageTrackKey(tabId)]: true });
    // Stop transcribing: not needed any more.
    if (current?.live) await stopLive(tabId);
    const pageInfo = (await session.get(pageKey(tabId)))[pageKey(tabId)] as EpisodeInfo | undefined;
    await session.set({
      [autoKey(tabId)]: {
        key: pageInfo ? episodeKey(pageInfo) : `page|${label}`,
        at: Date.now(),
        state: 'loaded',
        message: `Using this page's own Japanese subtitles (${label}): official and already in time.`,
      } satisfies AutoStatus,
    });
  }
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const state: SubsState = { fileName, fileKey: `page|${label}`, cues: sorted, pageTrack: true };
  await session.set({ [tabKey(tabId)]: state });
  if (!current?.pageTrack) void recordHistory(tabId, state);
  await browser.tabs.sendMessage(tabId, { type: 'subs-updated', state } satisfies SubsUpdated).catch(() => {});
}

/** History writes one at a time (two tabs can load at once). */
let historyQueue: Promise<void> = Promise.resolve();
function recordHistory(tabId: number, state: SubsState): Promise<void> {
  historyQueue = historyQueue
    .then(async () => {
      const s = await session.get([titleKey(tabId), urlKey(tabId)]);
      const entry = historyEntry(state, s[titleKey(tabId)] as string | undefined, s[urlKey(tabId)] as string | undefined);
      const list = ((await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY] as HistoryEntry[] | undefined) ?? [];
      await browser.storage.local.set({ [HISTORY_KEY]: addToHistory(list, entry) });
    })
    .catch(() => {});
  return historyQueue;
}

async function setSubs(
  tabId: number,
  fileName: string,
  cues: Cue[],
  auto?: { episodeKey: string; anilistId?: number; live?: boolean },
): Promise<SubsState> {
  const state: SubsState = { fileName, fileKey: fileKeyFor(fileName, cues), cues, ...auto };
  await session.set({ [tabKey(tabId)]: state });
  void recordHistory(tabId, state);
  // Reaches every frame in the tab, including cross-origin player iframes.
  await browser.tabs
    .sendMessage(tabId, { type: 'subs-updated', state } satisfies SubsUpdated)
    .catch(() => {}); // no content script yet; frames fetch state when they start
  return state;
}

const HANDLED = new Set<string | undefined>([
  'load-subs',
  'pick-file',
  'get-subs',
  'page-episode',
  'video-found',
  'retry-auto',
  'auto-sync-resume',
  'sync-undo',
  'sync-start',
  'sync-result',
  'auto-sync-result',
  'auto-sync-progress',
  'auto-audio-error',
  'live-segment',
  'prep-done',
  'prep-status',
  'prep-stop',
  'viewer-seeked',
  'replay-line',
  'loop-line',
  'page-track',
  'save-line',
  'reveal',
  'save-card',
  'dict-segment',
  'dict-lookup',
  'notebook-line',
  'line-clip',
  'notebook-count',
  'notebook-plan',
  'video-rect',
  'open-scene',
  'take-seek',
  'compare-start',
  'compare-stop',
]);

async function serverUp(): Promise<boolean> {
  try {
    return (await fetch(`${SERVER_URL}/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

/**
 * Nothing on Jimaku: if the local Whisper server is running, transcribe the episode's audio as it
 * plays (lines appear a few seconds after they're spoken). Otherwise say how to start it.
 */
async function startLive(
  tabId: number,
  info: EpisodeInfo,
  episodeKey: string,
  anilistId: number | undefined,
  notFound: string,
  noFile: boolean | undefined,
  status: (st: Omit<AutoStatus, 'key'>) => Promise<void>,
): Promise<void> {
  if (!(await serverUp())) {
    if (noFile) await dropOtherEpisodeSubs(tabId, episodeKey);
    await status({
      noFile,
      state: 'not-found',
      message: `${notFound} To generate them from the audio, start the local server (server/README.md) and press "Check Jimaku again".`,
    });
    return;
  }
  const liveMessage = `${notFound} Transcribing live with Whisper: lines appear a few seconds after they're spoken.`;
  const prepMessage = `${notFound} Preparing ahead in a minimized window (muted, ${PREP_SPEED}×): lines are timed exactly.`;
  // Already transcribing this episode (e.g. "Check Jimaku again" pressed): keep its lines.
  const current = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  if (current?.live && current.episodeKey === episodeKey) {
    await status({ state: 'not-found', message: (await prepForViewer(tabId)) ? prepMessage : liveMessage });
    return;
  }
  const state = await setSubs(tabId, `Live transcription: ${info.title} ep ${info.episode}`, [], {
    episodeKey,
    anilistId,
    live: true,
  });
  // Prefer a copy that runs ahead (no delay); live transcription of your tab is the fallback.
  const url = (await session.get(urlKey(tabId)))[urlKey(tabId)] as string | undefined;
  const ahead = (await browser.storage.local.get(PREPARE_AHEAD_KEY))[PREPARE_AHEAD_KEY] !== false;
  const preparing = url && ahead ? await startPrep(tabId, url, state.fileKey) : false;
  await ensureOffscreen();
  await browser.runtime.sendMessage({
    type: 'live-begin',
    tabId,
    fileKey: state.fileKey,
    anilistId,
    title: info.title,
    drafts: !preparing && (await liveDrafts()),
    from: preparing ? 'prep' : 'viewer',
  } satisfies AutoSyncMessage);
  if (!preparing) {
    await browser.tabs
      .sendMessage(tabId, { type: 'auto-listen-start', tabId, fileKey: state.fileKey } satisfies AutoSyncMessage)
      .catch(() => {});
  }
  await status({ state: 'not-found', message: preparing ? prepMessage : liveMessage });
  if (preparing) {
    setTimeout(() => {
      void (async () => {
        const found = await prepForViewer(tabId);
        if (!found || found[1].playing) return;
        await stopPrep(tabId, true);
        await updateAutoMessage(
          tabId,
          "The background copy didn't start, so transcribing your tab live instead (lines a few seconds late).",
        );
      })();
    }, PREP_START_TIMEOUT_MS);
  }
}

const PREP_SPEED = 1.5;
/** Prepared lines needed before checking them against your tab's audio. */
const PREPARED_LINES_BEFORE_SYNC = 8;

/**
 * One lookup at a time per tab, so each sees the previous one's result (no duplicate downloads
 * from two triggers reading the same stale status).
 */
const queues = new Map<number, Promise<void>>();
function maybeAutoLoad(tabId: number, force = false): Promise<void> {
  const next = (queues.get(tabId) ?? Promise.resolve()).then(() => autoLoad(tabId, force));
  queues.set(tabId, next.catch(() => {}));
  return next;
}

/** Looks up subtitles once the tab has both an episode title and a video. */
async function autoLoad(tabId: number, force: boolean): Promise<void> {
  const s = await session.get([pageKey(tabId), videoKey(tabId), autoKey(tabId), titleKey(tabId), pageTrackKey(tabId)]);
  if (!s[videoKey(tabId)] || s[pageTrackKey(tabId)]) return;
  const info = s[pageKey(tabId)] as EpisodeInfo | undefined;
  const title = s[titleKey(tabId)] as string | undefined;
  if (!info) {
    if (title !== undefined) {
      const message = `No episode number in the page title “${title}”. Load a file manually.`;
      await session.set({ [autoKey(tabId)]: { key: `title|${title}`, state: 'not-found', message } satisfies AutoStatus });
    }
    return;
  }
  const key = episodeKey(info);
  const prev = s[autoKey(tabId)] as AutoStatus | undefined;
  // A finished result for this episode stands; a 'searching' left by an interrupted run doesn't.
  const stale = prev?.state === 'not-found' && Date.now() - (prev.at ?? 0) > NOT_FOUND_RETRY_MS;
  const settled = !stale && (prev?.state === 'loaded' || prev?.state === 'not-found' || prev?.state === 'no-key');
  if (!force && prev?.key === key && settled) return;

  const status = (st: Omit<AutoStatus, 'key'>) =>
    session.set({ [autoKey(tabId)]: { key, at: Date.now(), ...st } satisfies AutoStatus });
  {
    await status({ state: 'searching', message: `Looking up ${info.title} ep ${info.episode}…` });
    const apiKey = (await browser.storage.local.get(JIMAKU_KEY))[JIMAKU_KEY] as string | undefined;
    const prefer = (await browser.storage.local.get(filePickKey(key)))[filePickKey(key)] as string | undefined;
    const res = await resolveSubs(fetchHttp, apiKey, info, franchiseCache, prefer);

    const now = (await session.get(pageKey(tabId)))[pageKey(tabId)] as EpisodeInfo | undefined;
    // Drop the result only if another episode is open now. A reload mid-lookup clears the
    // page record briefly; the result still belongs to this tab.
    if (now && episodeKey(now) !== key) return;
    if ((await session.get(pageTrackKey(tabId)))[pageTrackKey(tabId)]) return; // the page's own track won
    if (res.ok) {
      const note = await useJimakuFile(tabId, key, res.fileName, res.cues, res.anilistId, true);
      await status({
        state: 'loaded',
        message: `Loaded ${res.show} from Jimaku${note}`,
        ...(res.files.length > 1 ? { files: res.files, chosen: res.fileUrl } : {}),
      });
      void maybeAutoSync(tabId);
    } else if (res.state === 'not-found') {
      await startLive(tabId, info, key, res.anilistId, res.message, res.noFile, status);
    } else {
      await status({ state: res.state, message: res.message, httpStatus: res.httpStatus });
    }
  }
}

/**
 * Shows a Jimaku file on the tab. With `inheritShow`, a new file for this show starts from the offset
 * used on its last episode. Returns the note to append to the status message.
 */
async function useJimakuFile(
  tabId: number,
  episodeKey: string,
  fileName: string,
  cues: Cue[],
  anilistId: number | undefined,
  inheritShow: boolean,
): Promise<string> {
  const fileKey = fileKeyFor(fileName, cues);
  let inherited: number | undefined;
  if (inheritShow && anilistId !== undefined) {
    const local = await browser.storage.local.get([offsetKey(fileKey), showOffsetKey(anilistId)]);
    if (local[offsetKey(fileKey)] === undefined) inherited = local[showOffsetKey(anilistId)] as number | undefined;
    if (inherited !== undefined) await browser.storage.local.set({ [offsetKey(fileKey)]: inherited });
  }
  await setSubs(tabId, fileName, cues, { episodeKey, anilistId });
  return inherited ? ` (offset ${formatOffset(inherited)} from your last episode)` : '';
}

/**
 * Switches to another Jimaku file for the loaded episode and remembers the choice. Only replaces
 * subtitles this episode's lookup loaded (never a manual file, the page's track or live lines).
 */
async function switchJimakuFile(tabId: number, url: string): Promise<void> {
  const s = await session.get([autoKey(tabId), tabKey(tabId)]);
  const status = s[autoKey(tabId)] as AutoStatus | undefined;
  const subs = s[tabKey(tabId)] as SubsState | undefined;
  const file = status?.files?.find((f) => f.url === url);
  if (!status || status.state !== 'loaded' || !file || url === status.chosen) return;
  if (!subs || subs.episodeKey !== status.key || subs.live || subs.pageTrack) return;
  const apiKey = (await browser.storage.local.get(JIMAKU_KEY))[JIMAKU_KEY] as string | undefined;
  if (!apiKey) {
    await session.set({ [autoKey(tabId)]: { ...status, at: Date.now(), message: 'Add your Jimaku API key in Settings.' } });
    return;
  }
  const res = await downloadSubs(fetchHttp, apiKey, file);
  // Drop it if something else took the tab meanwhile: another episode, your own file, the page's track.
  const now = await session.get([autoKey(tabId), tabKey(tabId), pageKey(tabId), pageTrackKey(tabId)]);
  const current = now[autoKey(tabId)] as AutoStatus | undefined;
  const page = now[pageKey(tabId)] as EpisodeInfo | undefined;
  const shown = now[tabKey(tabId)] as SubsState | undefined;
  if (!current || current.key !== status.key || (page && episodeKey(page) !== status.key)) return;
  if (now[pageTrackKey(tabId)] || shown?.fileKey !== subs.fileKey) return;
  if (res.ok) {
    // No show offset: it most likely came from this episode's other file, timed differently.
    const note = await useJimakuFile(tabId, status.key, file.name, res.cues, subs.anilistId, false);
    await browser.storage.local.set({ [filePickKey(status.key)]: url });
    await session.set({
      [autoKey(tabId)]: { ...current, at: Date.now(), chosen: url, message: `Loaded ${file.name} from Jimaku${note}` },
    });
    void maybeAutoSync(tabId);
  } else {
    await session.set({
      [autoKey(tabId)]: { ...current, at: Date.now(), message: `Couldn't load ${file.name}: ${res.message}` },
    });
  }
}

async function ensureOffscreen(): Promise<void> {
  const open = await browser.runtime.getContexts({ contextTypes: [browser.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (open.length) return;
  await browser.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [browser.offscreen.Reason.USER_MEDIA, browser.offscreen.Reason.WORKERS],
    justification: 'Run a voice-activity model on episode audio to line subtitles up with speech.',
  });
}

const syncStatus = (tabId: number, st: SyncStatus) => session.set({ [syncKey(tabId)]: st });

/**
 * Tabs with an automatic sync running (offscreen page must stay open for them). Mirrored in
 * storage.session (`autoSync:<tab>`), so a restarted service worker still knows them: the offscreen
 * page outlives it, and its results, a nudge's cancel and tab close must still reach the session.
 */
const autoSessions = new Map<number, string>();
const autoSessionKey = (tabId: number) => `autoSync:${tabId}`;
const autoSessionsReady = session
  .get(null)
  .then((all) => {
    for (const [k, v] of Object.entries(all)) {
      const m = /^autoSync:(\d+)$/.exec(k);
      if (m && typeof v === 'string' && !autoSessions.has(Number(m[1]))) autoSessions.set(Number(m[1]), v);
    }
  })
  .catch(() => {});
function setAutoSession(tabId: number, fileKey: string): void {
  autoSessions.set(tabId, fileKey);
  void session.set({ [autoSessionKey(tabId)]: fileKey });
}
function deleteAutoSession(tabId: number): boolean {
  if (!autoSessions.delete(tabId)) return false;
  void session.remove(autoSessionKey(tabId));
  return true;
}

/** Stops the tab's auto-sync session (listening and re-checks). */
async function stopAutoSession(tabId: number): Promise<void> {
  if (!deleteAutoSession(tabId)) return;
  await browser.runtime.sendMessage({ type: 'auto-sync-cancel', tabId } satisfies AutoSyncMessage).catch(() => {});
  if (!(await compareOf(tabId))) {
    await browser.tabs.sendMessage(tabId, { type: 'auto-listen-stop', tabId } satisfies AutoSyncMessage).catch(() => {});
  }
}

/**
 * You set this file's timing yourself ([ / ] / ±0.1s): auto-sync leaves it alone from now on, so a
 * late or re-checked answer can't overwrite yours. Kept across restarts.
 */
async function cancelAutoSync(tabId: number): Promise<void> {
  const fileKey = autoSessions.get(tabId);
  if (fileKey === undefined) return;
  await browser.storage.local.set({ [autoOffKey(fileKey)]: true });
  await stopAutoSession(tabId);
}
/** Adds a timing change made for you to the tab's log (the popup lists it with Undo). */
let syncLogQueue: Promise<void> = Promise.resolve();
function logSync(tabId: number, entry: SyncLogEntry): Promise<void> {
  // One at a time: two answers from one batch of audio must not drop each other's row.
  const next = syncLogQueue.then(async () => {
    const key = syncLogKey(tabId);
    const log = (await session.get(key))[key] as SyncLogEntry[] | undefined;
    await session.set({ [key]: appendSyncLog(log, entry) });
  });
  syncLogQueue = next.catch(() => {});
  return next;
}

/** Auto-sync results within this of the current offset leave it unchanged. */
const ALREADY_MATCHES_S = 0.25;

/**
 * Listens while the user watches: fixes the offset without a click, then keeps re-checking it for
 * the rest of the episode. `current`: a speech offset just found by the Sync button.
 */
async function maybeAutoSync(tabId: number, current?: number): Promise<boolean> {
  const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  // Live transcription of your own tab is timed from that audio: nothing to sync. Lines prepared by
  // the background copy can be offset (it may play another source of the episode), so sync those.
  if (!state) return false;
  if (autoSessions.get(tabId) === state.fileKey) {
    // Already running (e.g. the page reloaded): the reloaded page is a new audio source, so the
    // session forgets the old one, and the page is asked to send audio again.
    await browser.runtime.sendMessage({ type: 'auto-sync-relisten', tabId } satisfies AutoSyncMessage).catch(() => {});
    await browser.tabs
      .sendMessage(tabId, { type: 'auto-listen-start', tabId, fileKey: state.fileKey } satisfies AutoSyncMessage)
      .catch(() => {});
    return true;
  }
  // Another file's session (a new episode in this tab) stops, whatever happens next.
  if (autoSessions.has(tabId)) await stopAutoSession(tabId);
  // Registered before the checks below, so a nudge while they run finds it and pauses it.
  setAutoSession(tabId, state.fileKey);
  const skip =
    !!(await browser.storage.local.get(autoOffKey(state.fileKey)))[autoOffKey(state.fileKey)] || // you set it yourself
    !!state.pageTrack || // official track for this very stream: already in time
    (state.live && !(await prepForViewer(tabId))) ||
    (state.live && state.cues.length < PREPARED_LINES_BEFORE_SYNC);
  if (skip || autoSessions.get(tabId) !== state.fileKey) {
    if (autoSessions.get(tabId) === state.fileKey) deleteAutoSession(tabId);
    return false;
  }
  await ensureOffscreen();
  const showKey = state.anilistId !== undefined ? showOffsetKey(state.anilistId) : undefined;
  const key = offsetKey(state.fileKey);
  const stored = await browser.storage.local.get([
    ...(showKey ? [showKey] : []),
    SYNC_BIAS_KEY,
    BIAS_LOG_KEY,
    syncedKey(state.fileKey),
    key,
  ]);
  const bias = biasFor(stored[BIAS_LOG_KEY] as BiasLog | undefined, state.anilistId, stored[SYNC_BIAS_KEY] as number | undefined);
  const shown = showKey ? (stored[showKey] as number | undefined) : undefined;
  // The show's remembered offset includes your adjustment; the search needs the raw speech offset.
  const prior = shown === undefined ? undefined : shown - bias;
  // Synced before (e.g. a reload): re-check the offset in place rather than search from scratch.
  const synced = stored[syncedKey(state.fileKey)] !== undefined;
  const inPlace = current ?? (synced ? ((stored[key] as number | undefined) ?? 0) - bias : undefined);
  if (autoSessions.get(tabId) !== state.fileKey) return false; // paused (a nudge) or replaced meanwhile
  await browser.runtime.sendMessage({
    type: 'auto-sync-begin',
    tabId,
    fileKey: state.fileKey,
    cues: state.cues,
    prior,
    current: inPlace,
  } satisfies AutoSyncMessage);
  await browser.tabs
    .sendMessage(tabId, { type: 'auto-listen-start', tabId, fileKey: state.fileKey } satisfies AutoSyncMessage)
    .catch(() => {});
  if (inPlace === undefined) {
    await syncStatus(tabId, { state: 'listening', message: 'Auto-sync: checking the timing while you watch…', auto: true });
  }
  return true;
}

// --- Dictionary (built by scripts/build-dict.mjs): gzipped JSON buckets, loaded as needed ---
const getURL = browser.runtime.getURL as (path: string) => string;
const dictionary = new Dictionary(async (kind, bucket) => {
  const res = await fetch(getURL(`/dict/${kind}/${bucket}.json.gz`));
  if (!res.ok || !res.body) throw new Error(`dictionary ${kind}/${bucket}: ${res.status}`);
  return (await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json()) as Record<string, unknown>;
});

// --- Word splitter (kuromoji, IPADIC; files copied to /kuromoji/ at build): loaded on first use ---
let morph: Promise<Morph | null> | null = null;
const loadMorph = () =>
  (morph ??= loadTokenizer(async (file) => {
    const res = await fetch(getURL(`/kuromoji/${file}`));
    if (!res.ok || !res.body) throw new Error(`kuromoji ${file}: ${res.status}`);
    return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }).catch((e: unknown) => {
    console.warn('JimakuKasane: word splitter unavailable, using longest match', e);
    return null;
  }));
/** Recent lines' words: the card looks up the word you clicked in the same split. */
const wordCache = new Map<string, WordGroup[]>();
async function wordsIn(text: string): Promise<WordGroup[] | null> {
  const hit = wordCache.get(text);
  if (hit) return hit;
  const m = await loadMorph();
  if (!m) return null;
  const groups = await dictionary.mergeCompounds(groupWords(m.tokenize(text)));
  wordCache.set(text, groups);
  if (wordCache.size > 200) wordCache.delete(wordCache.keys().next().value!);
  return groups;
}

/** Up to 3 other lines of the tab's subtitle file with the same word (by dictionary form). */
async function episodeLines(tabId: number, line: string, g: WordGroup): Promise<{ text: string; start: number }[]> {
  const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  const m = await loadMorph();
  if (!state || !m || g.kind === 'particle') return [];
  // Cheap filter first: the word's kanji (or its kana if it has none) must appear in the line.
  const key = (g.base || g.surface).match(/[㐀-鿿々]+/)?.[0] ?? g.surface;
  const same = (w: WordGroup) => (g.base ? w.base === g.base : w.surface === g.surface) && w.kind === g.kind;
  const out: { text: string; start: number }[] = [];
  for (const c of state.cues) {
    if (out.length >= 3) break;
    const text = c.text.replace(/\n/g, ' ');
    if (text === line.replace(/\n/g, ' ') || !text.includes(key) || out.some((o) => o.text === text)) continue;
    if ((await dictionary.mergeCompounds(groupWords(m.tokenize(text)))).some(same)) out.push({ text, start: c.start });
  }
  return out;
}

// --- Study notebook: hard words logged with their line and a screenshot (lib/notebook.ts) ---

/** Each subtitle file's plan: its most useful hard words (lib/episode-plan.ts), by settings. */
const plans = new Map<string, Promise<{ chosen: Set<string>; candidates: number; words: PlanReply['words']; total: number; candidateWords: string[] } | null>>();
async function planFor(state: SubsState, logAbove: number) {
  const size = ((await browser.storage.local.get(PER_EPISODE_KEY))[PER_EPISODE_KEY] as number | undefined) ?? DEFAULT_PER_EPISODE;
  const key = `${state.fileKey}|${logAbove}|${size}`;
  if (!plans.has(key)) {
    plans.set(
      key,
      (async () => {
        const morph = await loadMorph();
        if (!morph) return null;
        const seen = new Set<string>();
        const real = await episodeCandidates(dictionary, morph, state.cues.filter((c) => !c.partial).map((c) => c.text), logAbove, seen);
        const chosen = planEpisode(real, size);
        const byWord = new Map(real.map((c) => [c.word, c]));
        const words = [...chosen].map((w) => byWord.get(w)!).map(({ word, reading, meaning, level }) => ({ word, reading, meaning, level }));
        return { chosen, candidates: real.length, words, total: seen.size, candidateWords: real.map((c) => c.word) };
      })(),
    );
    if (plans.size > 20) plans.delete(plans.keys().next().value!);
  }
  return plans.get(key)!;
}
let notebookQueue: Promise<void> = Promise.resolve();

/** Logs `groups` of `line` (not yet in this episode, not learned) with one screenshot of the tab. */
let grammar: Promise<GrammarMatcher | null> | null = null;
async function grammarIn(text: string): Promise<GrammarMatch[]> {
  grammar ??= loadMorph().then((m) => (m ? new GrammarMatcher(m) : null));
  return (await grammar)?.match(text) ?? [];
}

const SENSE_BACKOFF_MS = 60_000;
let senseDownUntil = 0;

/**
 * Asks the local server which dictionary entry of each ambiguous word fits the scene (the line, its
 * neighbours, the show and its genres). Keyed by the word's start in the line; empty when the server
 * or its model can't answer, which leaves the dictionary's own pick.
 */
async function judgeLine(tabId: number, line: string, groups: WordGroup[], tokens: Token[], logAbove: number): Promise<Map<number, Judged>> {
  const out = new Map<number, Judged>();
  if (Date.now() < senseDownUntil) return out;
  const asks: { g: WordGroup; entries: DictEntry[] }[] = [];
  for (const g of groups) {
    if (g.kind !== 'word') continue;
    const entries = candidatesOf(await dictionary.lookupWord(g));
    if (entries.length < 2) continue;
    const marked = tokens.some((t) => t.start === g.start && isMarked(t, line, logAbove));
    if (marked || entries.some((e) => e.l > 0 && e.l < logAbove)) asks.push({ g, entries });
  }
  if (!asks.length) return out;
  const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  const cues = state?.cues ?? [];
  const at = cues.findIndex((c) => c.text === line);
  const title = ((await session.get(titleKey(tabId)))[titleKey(tabId)] as string | undefined) ?? state?.fileName;
  const genres = state?.anilistId !== undefined ? (((await browser.storage.local.get(GENRES_KEY))[GENRES_KEY] as Record<number, string[]> | undefined)?.[state.anilistId] ?? []) : [];
  try {
    const res = await fetch(`${SERVER_URL}/sense`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(title ? { title } : {}),
        genres,
        before: at < 0 ? [] : cues.slice(Math.max(0, at - 2), at).map((c) => c.text),
        line,
        after: at < 0 ? [] : cues.slice(at + 1, at + 3).map((c) => c.text),
        words: asks.slice(0, 8).map((a) => wordRequest(a.g.surface, a.entries)),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const { words } = (await res.json()) as { words: Record<string, number>[] };
    asks.slice(0, 8).forEach((a, i) => {
      const j = words[i] ? judge(a.entries, words[i]) : null;
      if (j) out.set(a.g.start, j);
    });
  } catch {
    senseDownUntil = Date.now() + SENSE_BACKOFF_MS; // server or Ollama off: don't wait on every line
  }
  return out;
}

function noteWords(
  tabId: number,
  line: string,
  time: number,
  groups: WordGroup[],
  source: NotebookEntry['source'],
  url?: string,
  patterns: GrammarMatch[] = [],
  shot: Blob | null = null,
  allow?: (word: string, m: WordMatch) => boolean,
  judged: ReadonlyMap<number, Judged> = new Map(),
) {
  const next = notebookQueue.then(async () => {
    if (await prepOf(tabId)) return; // the minimized helper copy, not what you watch
    const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
    if (!state) return;
    const found = [];
    for (const g of groups) {
      if (g.kind === 'particle' || g.kind === 'symbol') continue;
      const m = await dictionary.lookupWord(g, judged.get(g.start)?.pin);
      const e = m.entries[0];
      const word = wordOf(g, m);
      if (allow && !allow(word, m)) continue;
      found.push({ g, m, e, word });
    }
    const points = patterns.map((p) => ({ p, word: p.point.pattern }));
    const already = (await episodeEntries(state.fileKey)).map((x) => x.word);
    const skip = await browser.storage.local.get([LEARNED_KEY, IGNORED_KEY]);
    const learned = [...((skip[LEARNED_KEY] as string[] | undefined) ?? []), ...((skip[IGNORED_KEY] as string[] | undefined) ?? [])];
    const pick = new Set(pickNew([...found.map((f) => f.word), ...points.map((p) => p.word)], already, learned));
    const chosen = found.filter((f) => pick.delete(f.word));
    const chosenPoints = points.filter((p) => pick.delete(p.word));
    if (!chosen.length && !chosenPoints.length) return;
    const title = (await session.get(titleKey(tabId)))[titleKey(tabId)] as string | undefined;
    await addEntries(
      chosen.map(({ g, m, e, word }) => ({
        word,
        ...(g.kind === 'name' ? { reading: g.reading } : e?.r[0] ? { reading: e.r[0] } : {}),
        ...(e ? { meaning: e.s.slice(0, 2).map(([, gl]) => gl).join(' / ') } : {}),
        level: m.name ? m.name.label : e?.l ? `N${e.l}` : 'unlisted',
        ...(e && !m.name ? { pos: e.p } : {}),
        ...(e?.t && !m.name ? { topics: e.t } : {}),
        ...(judged.get(g.start) ? { senses: judged.get(g.start)!.senses } : {}),
        line,
        start: g.start,
        length: g.length,
        episode: state.fileKey,
        ...(title ? { title } : {}),
        fileName: state.fileName,
        ...(state.anilistId !== undefined ? { anilistId: state.anilistId } : {}),
        ...(url ? { url } : {}),
        time,
        at: Date.now(),
        source,
      })).concat(
        chosenPoints.map(({ p, word }) => ({
          word,
          meaning: p.point.meaning,
          level: `N${p.point.level}`,
          line,
          start: p.start,
          length: p.length,
          episode: state.fileKey,
          ...(title ? { title } : {}),
          fileName: state.fileName,
          ...(state.anilistId !== undefined ? { anilistId: state.anilistId } : {}),
          ...(url ? { url } : {}),
          time,
          at: Date.now(),
          source,
          kind: 'grammar' as const,
        })),
      ),
      shot,
    );
  });
  notebookQueue = next.catch(() => {});
  return next;
}

/** Jump to a scene from the notebook: the tab's video seeks there when it appears (within 2 min). */
const seekKey = (tabId: number) => `seek:${tabId}`;
const SEEK_WAIT_MS = 120_000;

/** The last few lines' clean frames per tab (memory only), for words you click on them. */
const recentFrames = new Map<number, { line: string; time: number; shot: Promise<Blob | null> }[]>();
function rememberFrame(tabId: number, line: string, time: number, shot: Promise<Blob | null>): void {
  recentFrames.set(tabId, [{ line, time, shot }, ...(recentFrames.get(tabId) ?? [])].slice(0, 5));
}

/** Where each tab's video is (from its top frame), for cropping screenshots. */
const videoRects = new Map<number, VideoRect | null>();

/** The visible tab as a ~640 px JPEG, or null when it isn't on screen (background tab, minimized). */
async function screenshot(tabId: number): Promise<Blob | null> {
  const tab = await browser.tabs.get(tabId);
  if (!tab.active) return null;
  const win = await browser.windows.get(tab.windowId);
  if (win.state === 'minimized') return null;
  const dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 });
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  // Only the video (not the site around it), unless fullscreen.
  const box = cropBox(videoRects.get(tabId), bmp.width, bmp.height) ?? { sx: 0, sy: 0, sw: bmp.width, sh: bmp.height };
  const scale = Math.min(1, SHOT_WIDTH / box.sw);
  const canvas = new OffscreenCanvas(Math.round(box.sw * scale), Math.round(box.sh * scale));
  canvas.getContext('2d')!.drawImage(bmp, box.sx, box.sy, box.sw, box.sh, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
}
/** Offset key presses arrive quickly: one bias-log update at a time. */
let biasQueue: Promise<void> = Promise.resolve();

/** Show Whisper's drafts while a line is spoken? Off by default: only finished lines, once. */
const liveDrafts = async () => ((await browser.storage.local.get(LIVE_DRAFTS_KEY))[LIVE_DRAFTS_KEY] as boolean | undefined) === true;

/** Saves arrive concurrently (S pressed quickly): one write at a time. */
let saveQueue: Promise<void> = Promise.resolve();

/** Moves old "saved for review" items (and any a backup restore brings back) into the notebook, then empties the list. */
function migrateSavedCards(): void {
  saveQueue = saveQueue.then(async () => {
    const list = ((await browser.storage.local.get(SAVED_CARDS_KEY))[SAVED_CARDS_KEY] as SavedCard[] | undefined) ?? [];
    if (!list.length) return;
    const have = new Set((await allEntries()).map((e) => `${e.episode}|${e.word}|${e.time}`));
    const fresh = list.map((c) => cardEntry(c)).filter((e) => !have.has(`${e.episode}|${e.word}|${e.time}`));
    if (fresh.length) await addEntries(fresh, null);
    await browser.storage.local.set({ [SAVED_CARDS_KEY]: [] });
  }).catch(() => {}); // kept in storage; tried again next start
}

// --- Compare mode: Whisper runs alongside a real subtitle file and is scored against it ---
const compareOf = async (tabId: number) =>
  (await session.get(compareKey(tabId)))[compareKey(tabId)] as CompareState | undefined;
/** Lines arrive concurrently: one update at a time per tab. */
const compareQueues = new Map<number, Promise<void>>();

async function startCompare(tabId: number): Promise<void> {
  const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
  const fail = (error: string) =>
    session.set({ [compareKey(tabId)]: { fileKey: state?.fileKey ?? '', lines: [], stats: null, error } satisfies CompareState });
  if (!state || state.live) return void (await fail('Load a subtitle file first: Whisper is scored against it.'));
  if (!(await serverUp())) {
    return void (await fail('Start the local server first: cd server && uv run uvicorn app.main:app --port 8765'));
  }
  await session.set({ [compareKey(tabId)]: { fileKey: state.fileKey, lines: [], stats: null } satisfies CompareState });
  await ensureOffscreen();
  await browser.runtime.sendMessage({
    type: 'live-begin',
    tabId,
    fileKey: state.fileKey,
    anilistId: state.anilistId,
    title: state.fileName,
    drafts: false,
    from: 'viewer',
  } satisfies AutoSyncMessage);
  await browser.tabs
    .sendMessage(tabId, { type: 'auto-listen-start', tabId, fileKey: state.fileKey } satisfies AutoSyncMessage)
    .catch(() => {});
}

async function stopCompare(tabId: number): Promise<void> {
  await session.remove(compareKey(tabId));
  await browser.runtime.sendMessage({ type: 'live-end', tabId } satisfies AutoSyncMessage).catch(() => {});
  if (!autoSessions.has(tabId)) {
    await browser.tabs.sendMessage(tabId, { type: 'auto-listen-stop', tabId } satisfies AutoSyncMessage).catch(() => {});
  }
}

function addCompareLines(tabId: number, fileKey: string, cues: (Cue & { raw?: string })[]): Promise<void> {
  const next = (compareQueues.get(tabId) ?? Promise.resolve()).then(async () => {
    const cmp = await compareOf(tabId);
    const state = (await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined;
    if (!cmp || cmp.fileKey !== fileKey || !state || state.fileKey !== fileKey) return;
    cmp.lines = [...cmp.lines, ...cues.map((c) => ({ start: c.start, end: c.end, text: c.text, raw: c.raw ?? c.text }))];
    // The file as you see it: shifted by its offset.
    const key = offsetKey(fileKey);
    const offset = ((await browser.storage.local.get(key))[key] as number | undefined) ?? 0;
    const ref = state.cues.map((c) => ({ ...c, start: c.start + offset, end: c.end + offset }));
    cmp.stats = compareLines(cmp.lines, ref);
    await session.set({ [compareKey(tabId)]: cmp });
    const reports = ((await browser.storage.local.get(COMPARE_REPORTS_KEY))[COMPARE_REPORTS_KEY] ?? {}) as Record<string, CompareReport>;
    reports[fileKey] = { fileName: state.fileName, anilistId: state.anilistId, at: new Date().toISOString(), stats: cmp.stats };
    await browser.storage.local.set({ [COMPARE_REPORTS_KEY]: reports });
  });
  compareQueues.set(tabId, next.catch(() => {}));
  return next;
}

async function finishAutoSync(msg: Extract<AutoSyncMessage, { type: 'auto-sync-result' }>): Promise<void> {
  const ours = () => autoSessions.get(msg.tabId) === msg.fileKey; // not cancelled or replaced meanwhile
  if (!ours()) return;
  // The offscreen session ended with this answer: so does ours (after the answer is written, so a
  // nudge meanwhile still finds the session and wins).
  const end = async () => {
    if (msg.keep || !ours()) return;
    deleteAutoSession(msg.tabId);
    if (!(await compareOf(msg.tabId))) {
      // (Compare mode keeps listening to the same audio.)
      await browser.tabs.sendMessage(msg.tabId, { type: 'auto-listen-stop', tabId: msg.tabId } satisfies AutoSyncMessage).catch(() => {});
    }
  };
  const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
  if (!state || state.fileKey !== msg.fileKey) return end(); // subtitles changed meanwhile
  const key = offsetKey(state.fileKey);
  const current = ((await browser.storage.local.get(key))[key] as number | undefined) ?? 0;
  const found = msg.result.offset;
  if (found !== null) {
    const showKey = state.anilistId !== undefined ? showOffsetKey(state.anilistId) : undefined;
    const stored = await browser.storage.local.get([SYNC_BIAS_KEY, BIAS_LOG_KEY, ...(showKey ? [showKey] : [])]);
    const bias = biasFor(stored[BIAS_LOG_KEY] as BiasLog | undefined, state.anilistId, stored[SYNC_BIAS_KEY] as number | undefined);
    const before = showKey ? (stored[showKey] as number | undefined) : undefined;
    const target = roundOffset(found + bias);
    // Differences this small are measurement noise (timing drifts ~0.2 s under load): a file
    // that is already right isn't moved.
    const matches = !msg.settled && Math.abs(target - current) < ALREADY_MATCHES_S;
    const offset = matches ? current : target;
    if (!ours()) return; // you nudged it while this was worked out: yours wins
    // synced:<file> keeps the raw speech offset, so later manual changes reveal your preference.
    await browser.storage.local.set({
      ...offsetWrites(state, offset),
      [syncedKey(state.fileKey)]: found,
      [syncAtKey(state.fileKey)]: Date.now(),
      ...(state.anilistId !== undefined ? { [syncedShowKey(state.fileKey)]: state.anilistId } : {}),
    });
    const yours = bias ? ` (includes your ${formatOffset(bias)} adjustment)` : '';
    // A change from the show's last episode is worth knowing about: [ and ] undo it.
    const was = before !== undefined && Math.abs(before - offset) >= 0.05 ? `; last episode ${formatOffset(before)}` : '';
    const message = msg.settled
      ? `Auto-sync fine-tuned: offset ${formatOffset(offset)}, 3 checks in a row agree within 0.1 s${yours}`
      : msg.cutAt !== undefined
      ? `Auto-sync: this video is cut differently from about ${clock(msg.cutAt)}; offset ${formatOffset(offset)} from there${yours}`
      : msg.piece
        ? `Offset ${formatOffset(offset)} for this part of the episode${yours}`
        : msg.refined
          ? `Auto-sync re-checked on more audio: offset ${formatOffset(offset)}${yours}`
          : matches
            ? `Auto-sync: timing already matches (offset ${formatOffset(offset)})${yours}`
            : `Auto-synced: offset ${formatOffset(offset)}${yours}${was}`;
    await syncStatus(msg.tabId, { state: 'done', message });
    // Switching to a known part's offset is not a new decision: only answers are logged.
    if (offset !== current && !msg.piece) {
      await logSync(msg.tabId, {
        fileKey: state.fileKey,
        at: Date.now(),
        from: current,
        to: offset,
        why: msg.cutAt !== undefined ? 'cut' : msg.refined ? 're-check' : 'auto',
        confidence: msg.result.confidence,
        needed: msg.result.needed,
        ...(msg.cutAt !== undefined ? { cutAt: msg.cutAt } : {}),
      });
    }
    return end();
  }
  const why = msg.error === 'silent' ? ' (no sound from the video; try the Auto-sync button)' : '';
  await syncStatus(msg.tabId, {
    state: 'failed',
    message: `Auto-sync couldn't confirm the timing${why}; keeping ${formatOffset(current)}. Use [ and ] if it's off.${msg.keep ? ' Still listening.' : ''}`,
  });
  return end();
}

async function finishSync(msg: Extract<SyncMessage, { type: 'sync-result' }>): Promise<void> {
  await browser.tabs.sendMessage(msg.tabId, { type: 'sync-time-stop' } satisfies SyncMessage).catch(() => {});
  // Close the offscreen page only if nothing else runs there (auto-sync, live transcription,
  // compare, the prepared copy): it knows best.
  const busy = await browser.runtime.sendMessage({ type: 'offscreen-busy' } satisfies AutoSyncMessage).catch(() => true);
  if (autoSessions.size === 0 && busy === false) await browser.offscreen.closeDocument().catch(() => {});
  const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
  const { offset, speechSeconds, bestGuess, confidence } = msg.result;
  if (state && offset !== null) {
    const key = offsetKey(state.fileKey);
    const before = ((await browser.storage.local.get(key))[key] as number | undefined) ?? 0;
    // synced:<file> marks this as a sync (not your own nudge), so auto-sync goes on re-checking it.
    await browser.storage.local.set({
      ...offsetWrites(state, offset),
      [syncedKey(state.fileKey)]: offset,
      [syncAtKey(state.fileKey)]: Date.now(),
    });
    if (offset !== before) {
      await logSync(msg.tabId, {
        fileKey: state.fileKey,
        at: Date.now(),
        from: before,
        to: offset,
        why: 'button',
        confidence: msg.result.confidence,
        needed: msg.result.needed ?? MIN_CONFIDENCE,
      });
    }
    const how = msg.mode === 'energy' ? ' (loudness fallback)' : '';
    await syncStatus(msg.tabId, { state: 'done', message: `Synced: offset ${formatOffset(offset)}${how}` });
    void maybeAutoSync(msg.tabId, offset); // keep checking it on more audio (e.g. it heard the opening song)
    return;
  }
  const message = msg.error
    ? `Audio capture failed: ${msg.error}`
    : speechSeconds < 8
      ? 'Not enough speech heard. Keep the episode playing and try again.'
      : `No clear match (best guess ${bestGuess === null ? '?' : formatOffset(bestGuess)}, confidence ${confidence.toFixed(1)} of ${msg.result.needed ?? MIN_CONFIDENCE} needed). Set it with [ and ] instead.`;
  const diag = ` [${msg.mode ?? '?'}, ${msg.clocks ?? '?'} clock(s), ${msg.frames ?? '?'} audio frames, ${msg.samples ?? '?'} time samples, ${speechSeconds.toFixed(0)}s speech]`;
  await syncStatus(msg.tabId, { state: 'failed', message: message + diag });
  if (state) void maybeAutoSync(msg.tabId); // the button stopped auto-sync: it carries on as before
}

async function handle(
  msg: ExtRequest | SyncMessage | AutoSyncMessage,
  sender: Browser.runtime.MessageSender,
): Promise<unknown> {
  const senderTab = sender.tab?.id;
  await autoSessionsReady; // after a service-worker restart: which tabs have auto-sync running
  switch (msg.type) {
    case 'load-subs': {
      if (!fromExtensionPage(sender)) return { ok: false, error: 'Not allowed' } satisfies LoadResult;
      const state = await setSubs(msg.tabId, msg.fileName, msg.cues);
      // Your own file replaces the Jimaku one: its file list no longer applies.
      const auto = (await session.get(autoKey(msg.tabId)))[autoKey(msg.tabId)] as AutoStatus | undefined;
      if (auto?.files) {
        const { files: _files, chosen: _chosen, ...rest } = auto;
        await session.set({ [autoKey(msg.tabId)]: rest });
      }
      void maybeAutoSync(msg.tabId);
      return { ok: true, count: state.cues.length, fileKey: state.fileKey } satisfies LoadResult;
    }
    case 'pick-file': {
      if (!fromExtensionPage(sender)) return null;
      const next = (queues.get(msg.tabId) ?? Promise.resolve()).then(() => switchJimakuFile(msg.tabId, msg.url));
      queues.set(msg.tabId, next.catch(() => {}));
      await next;
      return null;
    }
    case 'get-subs': {
      const tabId = msg.tabId ?? senderTab;
      if (tabId === undefined) return null;
      return ((await session.get(tabKey(tabId)))[tabKey(tabId)] as SubsState | undefined) ?? null;
    }
    case 'page-episode': {
      if (senderTab === undefined || sender.frameId !== 0) return null;
      if (await prepOf(senderTab)) return null; // the minimized copy doesn't look anything up
      if (sender.url) await session.set({ [urlKey(senderTab)]: sender.url });
      // One write for title + episode: a lookup reading between two writes would see a title
      // without its episode and report "no episode number".
      if (msg.info) await session.set({ [titleKey(senderTab)]: msg.title, [pageKey(senderTab)]: msg.info });
      else {
        await session.remove(pageKey(senderTab));
        await session.set({ [titleKey(senderTab)]: msg.title });
      }
      void maybeAutoLoad(senderTab);
      return null;
    }
    case 'video-found': {
      if (senderTab === undefined) return null;
      const prep = await prepOf(senderTab);
      if (prep) {
        await browser.tabs
          .sendMessage(senderTab, { type: 'prep-start', viewerTabId: prep.viewer, fileKey: prep.fileKey } satisfies AutoSyncMessage)
          .catch(() => {});
        return null;
      }
      await session.set({ [videoKey(senderTab)]: true });
      void maybeAutoLoad(senderTab);
      void maybeAutoSync(senderTab); // e.g. reload: subs already loaded, not yet synced
      return null;
    }
    case 'sync-start': {
      if (!fromExtensionPage(sender)) return null;
      const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
      if (!state) {
        await syncStatus(msg.tabId, { state: 'failed', message: 'Load subtitles first.' });
        return null;
      }
      await stopAutoSession(msg.tabId); // the button listens itself; auto-sync resumes from its answer
      // Asking for a sync hands the timing back to auto-sync, even if you had set it yourself.
      await browser.storage.local.remove(autoOffKey(state.fileKey));
      await ensureOffscreen();
      await syncStatus(msg.tabId, { state: 'listening', message: 'Listening… keep the episode playing (up to 60s).' });
      await browser.tabs
        .sendMessage(msg.tabId, { type: 'sync-time-start', tabId: msg.tabId, seconds: 70 } satisfies SyncMessage)
        .catch(() => {});
      await browser.runtime.sendMessage({
        type: 'sync-capture',
        tabId: msg.tabId,
        streamId: msg.streamId,
        cues: state.cues,
      } satisfies SyncMessage);
      return null;
    }
    case 'auto-sync-progress': {
      if (!fromExtensionPage(sender) || autoSessions.get(msg.tabId) !== msg.fileKey) return null;
      await syncStatus(msg.tabId, {
        state: 'listening',
        auto: true,
        message:
          `Auto-sync: listening while you watch… ${Math.round(msg.heard)}s heard, ${Math.round(msg.speech)}s of speech` +
          // Early guesses wobble; only mention one once it's getting close to the bar.
          (msg.bestGuess != null && msg.confidence !== undefined && msg.confidence >= 0.75 * (msg.needed ?? 4)
            ? `; leaning towards ${formatOffset(msg.bestGuess)}.`
            : '.'),
      });
      return null;
    }
    case 'auto-audio-error': {
      if (senderTab !== undefined && (await prepOf(senderTab))) {
        await stopPrep(msg.tabId, true); // the copy can't be heard: transcribe your tab live instead
        return null;
      }
      if (senderTab === undefined || autoSessions.get(senderTab) !== msg.fileKey) return null;
      await stopAutoSession(senderTab); // the offscreen session and the page's capture too
      await syncStatus(senderTab, {
        state: 'failed',
        message: `Auto-sync can't read this player's audio (${msg.error}). Use the Auto-sync button instead.`,
      });
      return null;
    }
    case 'live-segment': {
      if (!fromExtensionPage(sender)) return null;
      let cues: Cue[];
      try {
        const res = await fetch(`${SERVER_URL}/transcribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            anilist_id: msg.anilistId ?? null,
            title: msg.title,
            start: msg.start,
            audio: msg.audio,
            partial: msg.partial,
          }),
        });
        if (!res.ok) return null;
        cues = ((await res.json()) as { cues: Cue[] }).cues;
      } catch {
        return null; // server stopped mid-episode: drop this line, keep going
      }
      const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
      if (state && !state.live && !msg.partial) {
        await addCompareLines(msg.tabId, msg.fileKey, cues); // compare mode: scored, never shown
        return null;
      }
      if (!state?.live || state.fileKey !== msg.fileKey) return null;
      const prepared = (await prepForViewer(msg.tabId)) !== undefined;
      if (msg.partial) {
        // Drafts go straight to the page (if you want them); only finished lines are stored.
        if (cues.length && (await liveDrafts())) {
          await browser.tabs
            .sendMessage(msg.tabId, {
              type: 'subs-partial',
              fileKey: msg.fileKey,
              segId: msg.segId,
              cues: cues.map((c) => ({ ...c, partial: true })),
            } satisfies AutoSyncMessage)
            .catch(() => {});
        }
        return null;
      }
      state.cues = [...state.cues, ...cues].sort((a, b) => a.start - b.start);
      if (prepared) {
        if (autoSessions.get(msg.tabId) === state.fileKey) {
          // A sync is running: give it the new lines too (it started with only the first few).
          await browser.runtime
            .sendMessage({ type: 'auto-sync-cues', tabId: msg.tabId, fileKey: state.fileKey, cues } satisfies AutoSyncMessage)
            .catch(() => {});
        } else if (state.cues.length >= PREPARED_LINES_BEFORE_SYNC) {
          void maybeAutoSync(msg.tabId);
        }
        const upTo = Math.max(...cues.map((c) => c.end));
        await updateAutoMessage(
          msg.tabId,
          `Preparing ahead in a minimized window (muted, ${PREP_SPEED}×): lines are timed exactly. Ready up to ${clock(upTo)}.`,
        );
      }
      await session.set({ [tabKey(msg.tabId)]: state });
      await browser.tabs
        .sendMessage(msg.tabId, {
          type: 'subs-append',
          fileKey: msg.fileKey,
          cues,
          segId: msg.segId,
          prepared,
        } satisfies AutoSyncMessage)
        .catch(() => {});
      return null;
    }
    case 'prep-done': {
      if (senderTab === undefined || !(await prepOf(senderTab))) return null;
      await stopPrep(msg.viewerTabId, false);
      await updateAutoMessage(msg.viewerTabId, 'Prepared the whole episode.');
      return null;
    }
    case 'prep-status': {
      const prep = senderTab === undefined ? undefined : await prepOf(senderTab);
      if (senderTab === undefined || !prep) return null;
      if (msg.playing) {
        await setPreps({ ...(await getPreps()), [senderTab]: { ...prep, playing: true } });
        await updateAutoMessage(
          msg.viewerTabId,
          `Preparing ahead in a minimized window (muted, ${PREP_SPEED}×): copy is playing at ${clock(msg.t)}.`,
        );
      } else {
        // The copy didn't start (e.g. the player needs its own button): transcribe your tab live.
        await stopPrep(msg.viewerTabId, true);
        await updateAutoMessage(
          msg.viewerTabId,
          "The background copy didn't start playing, so transcribing your tab live instead (lines a few seconds late).",
        );
      }
      return null;
    }
    case 'dict-segment': {
      const groups = await wordsIn(msg.text);
      if (groups) return dictionary.tokensFor(groups).catch(() => []);
      return dictionary.segment(msg.text).catch(() => []);
    }
    case 'dict-lookup': {
      const groups = await wordsIn(msg.text);
      const g = groups?.find((w) => w.start <= msg.start && msg.start < w.start + w.length && w.kind !== 'symbol');
      const m = await (g ? dictionary.lookupWord(g) : dictionary.lookupAt(msg.text, msg.start)).catch(() => null);
      const episode = g && senderTab !== undefined ? await episodeLines(senderTab, msg.text, g).catch(() => []) : [];
      // Words you look up go in the notebook too (any level).
      if (g && senderTab !== undefined && msg.time !== undefined) {
        // Not a new screenshot (paused video: control bar and this card showing) but the line's clean frame.
        const frame = recentFrames.get(senderTab)?.find((f) => f.line === msg.text && Math.abs(f.time - msg.time!) < 0.05);
        void (frame?.shot ?? Promise.resolve(null)).then((shot) =>
          noteWords(senderTab, msg.text, msg.time!, [g], 'click', sender.tab?.url, [], shot).catch(() => {}),
        );
      }
      // Not the whole GrammarPoint: only what the card shows. A pattern may wrap onto the next line.
      const grammar = (await grammarIn(msg.text.replace(/\n/g, '')).catch(() => [])).map(({ point }) => ({
        pattern: point.pattern,
        level: point.level,
        meaning: point.meaning,
      }));
      return m && { ...m, entries: m.entries.slice(0, 4), ...(episode.length ? { episode } : {}), ...(grammar.length ? { grammar } : {}) };
    }
    case 'line-clip': {
      if (senderTab === undefined || (await prepOf(senderTab))) return null;
      if ((await browser.storage.local.get(SENTENCE_AUDIO_KEY))[SENTENCE_AUDIO_KEY] !== true) return null;
      if (msg.wav.length > Math.ceil(MAX_CLIP_BYTES / 3) * 4) return null;
      const bytes = base64ToBytes(msg.wav);
      const state = (await session.get(tabKey(senderTab)))[tabKey(senderTab)] as SubsState | undefined;
      if (!state || !isWav(bytes)) return null;
      await notebookQueue; // the line's words are logged first
      await addClip(state.fileKey, msg.text, msg.time, new Blob([bytes], { type: 'audio/wav' }));
      return null;
    }
    case 'notebook-line': {
      // Not from the minimized helper copy: don't even split its lines.
      if (senderTab === undefined || (await prepOf(senderTab))) return null;
      // A clean frame of every line (bar hidden), kept for a moment: words you click on it later reuse it.
      // Remembered before it's ready, so a word clicked meanwhile waits for it instead of missing it.
      const pending = msg.frame?.startsWith('data:image/jpeg')
        ? fetch(msg.frame).then((r) => r.blob()).catch(() => null)
        : msg.clean !== false
          ? screenshot(senderTab).catch(() => null)
          : Promise.resolve(null);
      rememberFrame(senderTab, msg.text, msg.time, pending);
      const shot = await pending;
      const logAbove = ((await browser.storage.local.get(LOG_ABOVE_KEY))[LOG_ABOVE_KEY] as number | undefined) ?? DEFAULT_LOG_ABOVE;
      const groups = logAbove ? await wordsIn(msg.text) : null;
      if (!groups) return null;
      const first = await dictionary.tokensFor(groups);
      // Ambiguous words: the entry that fits the scene decides the level, and a poor fit isn't logged.
      const judged = await judgeLine(senderTab, msg.text, groups, first, logAbove);
      const tokens = judged.size ? await dictionary.tokensFor(groups, new Map([...judged].map(([start, j]) => [start, j.pin]))) : first;
      const hard = groups.filter((g) => tokens.some((t) => t.start === g.start && isMarked(t, msg.text, logAbove)) && (judged.get(g.start)?.fit ?? 1) >= FIT_MIN);
      // Grammar patterns above your level too (N2 patterns when logging harder than N3).
      const grammar = (await grammarIn(msg.text)).filter((m) => m.point.level < logAbove);
      if (hard.length || grammar.length) {
        // With the whole file known, only the episode's most useful words; never show-made-up terms.
        const state = (await session.get(tabKey(senderTab)))[tabKey(senderTab)] as SubsState | undefined;
        const plan = state && !state.live ? await planFor(state, logAbove).catch(() => null) : null;
        const allow = (word: string, m: WordMatch) => !m.partial && (!plan || plan.chosen.has(word));
        await noteWords(senderTab, msg.text, msg.time, hard, 'auto', sender.tab?.url, grammar, shot, allow, judged).catch(() => {});
      }
      return null;
    }
    case 'video-rect':
      if (senderTab !== undefined && sender.frameId === 0) videoRects.set(senderTab, msg.rect);
      return null;
    case 'open-scene': {
      if (!isWebUrl(msg.url)) return null;
      const tab = await browser.tabs.create({ url: msg.url });
      if (tab.id !== undefined) await session.set({ [seekKey(tab.id)]: { t: msg.time, at: Date.now() } });
      return null;
    }
    case 'take-seek': {
      if (senderTab === undefined) return null;
      const pending = (await session.get(seekKey(senderTab)))[seekKey(senderTab)] as { t: number; at: number } | undefined;
      if (!pending) return null;
      await session.remove(seekKey(senderTab));
      return Date.now() - pending.at < SEEK_WAIT_MS ? pending.t : null;
    }
    case 'notebook-plan': {
      const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
      if (!state || state.live) return null;
      const logAbove = ((await browser.storage.local.get(LOG_ABOVE_KEY))[LOG_ABOVE_KEY] as number | undefined) ?? DEFAULT_LOG_ABOVE;
      const plan = logAbove ? await planFor(state, logAbove).catch(() => null) : null;
      if (!plan) return null;
      const skip = await browser.storage.local.get([LEARNED_KEY, IGNORED_KEY]);
      const done = new Set([...((skip[LEARNED_KEY] as string[] | undefined) ?? []), ...((skip[IGNORED_KEY] as string[] | undefined) ?? [])]);
      const unknown = plan.candidateWords.filter((w) => !done.has(w)).length;
      return { candidates: plan.candidates, chosen: plan.chosen.size, words: plan.words, total: plan.total, unknown } satisfies PlanReply;
    }
    case 'notebook-count':
      return countEntries().catch(() => 0);
    case 'reveal': {
      if (senderTab !== undefined) {
        await browser.tabs.sendMessage(senderTab, { type: 'reveal', on: msg.on } satisfies AutoSyncMessage).catch(() => {});
      }
      return null;
    }
    case 'save-line': {
      if (senderTab !== undefined) {
        await browser.tabs.sendMessage(senderTab, { type: 'save-line' } satisfies AutoSyncMessage).catch(() => {});
      }
      return null;
    }
    case 'save-card': {
      if (senderTab === undefined) return null;
      const s = await session.get([titleKey(senderTab), tabKey(senderTab)]);
      const title = (s[titleKey(senderTab)] as string | undefined)?.trim();
      const source = title || (s[tabKey(senderTab)] as SubsState | undefined)?.fileName || 'unknown';
      const card: SavedCard = { ...msg.card, id: crypto.randomUUID(), source, savedAt: new Date().toISOString() };
      const state = (s[tabKey(senderTab)] as SubsState | undefined);
      const url = sender.tab?.url;
      const entry = cardEntry(card, { ...(state ? { episode: state.fileKey, fileName: state.fileName } : {}), ...(url && isWebUrl(url) ? { url } : {}) });
      // Clicking a word already logs it; don't add it twice.
      saveQueue = saveQueue.then(async () => {
        if (card.word && (await episodeEntries(entry.episode)).some((e) => e.word === entry.word)) return;
        await addEntries([entry], null);
      });
      await saveQueue;
      return { ok: true, count: 1 };
    }
    case 'page-track': {
      if (senderTab === undefined || (await prepOf(senderTab))) return null;
      await usePageTrack(senderTab, msg.label, msg.cues);
      return null;
    }
    case 'replay-line': {
      if (senderTab !== undefined) {
        await browser.tabs.sendMessage(senderTab, { type: 'replay-line' } satisfies AutoSyncMessage).catch(() => {});
      }
      return null;
    }
    case 'loop-line': {
      if (senderTab !== undefined) {
        await browser.tabs.sendMessage(senderTab, { type: 'loop-line' } satisfies AutoSyncMessage).catch(() => {});
      }
      return null;
    }
    case 'compare-start': {
      if (!fromExtensionPage(sender)) return null;
      await startCompare(msg.tabId);
      return null;
    }
    case 'compare-stop': {
      if (!fromExtensionPage(sender)) return null;
      await stopCompare(msg.tabId);
      return null;
    }
    case 'viewer-seeked': {
      const found = senderTab === undefined ? undefined : await prepForViewer(senderTab);
      if (found) await browser.tabs.sendMessage(found[0], { type: 'prep-seek', t: msg.t } satisfies AutoSyncMessage).catch(() => {});
      return null;
    }
    case 'prep-stop': {
      if (!fromExtensionPage(sender)) return null;
      await stopPrep(msg.tabId, true);
      return null;
    }
    case 'auto-sync-result': {
      if (!fromExtensionPage(sender)) return null;
      await finishAutoSync(msg);
      return null;
    }
    case 'sync-result': {
      if (!fromExtensionPage(sender)) return null;
      await finishSync(msg);
      return null;
    }
    case 'retry-auto': {
      if (!fromExtensionPage(sender)) return null;
      void maybeAutoLoad(msg.tabId, true);
      return null;
    }
    case 'auto-sync-resume': {
      if (!fromExtensionPage(sender)) return null;
      const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
      if (!state) return null;
      await browser.storage.local.remove(autoOffKey(state.fileKey));
      const running = await maybeAutoSync(msg.tabId);
      await syncStatus(msg.tabId, {
        state: running ? 'done' : 'failed',
        message: running
          ? 'Auto-sync resumed: it checks the timing again as you watch.'
          : "Auto-sync can't check these lines now (the page's own track and live transcription of this tab are already in time).",
      });
      return null;
    }
    case 'sync-undo': {
      if (!fromExtensionPage(sender)) return null;
      const state = (await session.get(tabKey(msg.tabId)))[tabKey(msg.tabId)] as SubsState | undefined;
      if (!state) return null;
      // Undoing is setting it yourself: auto-sync stops, so it can't make the same change again.
      await stopAutoSession(msg.tabId);
      const stored = await browser.storage.local.get([SYNC_BIAS_KEY, BIAS_LOG_KEY]);
      const bias = biasFor(stored[BIAS_LOG_KEY] as BiasLog | undefined, state.anilistId, stored[SYNC_BIAS_KEY] as number | undefined);
      // synced:<file> moves with it: going back to an earlier answer isn't a taste to learn.
      await browser.storage.local.set({
        ...offsetWrites(state, msg.to),
        [syncedKey(state.fileKey)]: roundOffset(msg.to - bias),
        [syncAtKey(state.fileKey)]: Date.now(),
        [autoOffKey(state.fileKey)]: true,
      });
      await syncStatus(msg.tabId, {
        state: 'done',
        message: `Undone: offset ${formatOffset(msg.to)}. Auto-sync is paused for this file (Resume auto-sync to hand it back).`,
      });
      return null;
    }
    default:
      return null;
  }
}

/** Toolbar icon for one tab: JP file · AI transcription · … working · ! needs you. */
async function updateBadge(tabId: number): Promise<void> {
  if (await prepOf(tabId)) return; // the minimized copy: nobody looks at its toolbar
  const s = await session.get([tabKey(tabId), autoKey(tabId)]);
  const enabled = (await browser.storage.local.get(ENABLED_KEY))[ENABLED_KEY] !== false;
  const badge = badgeFor({
    enabled,
    subs: s[tabKey(tabId)] as SubsState | undefined,
    auto: s[autoKey(tabId)] as AutoStatus | undefined,
    preparing: (await prepForViewer(tabId)) !== undefined,
  });
  await browser.action.setBadgeText({ tabId, text: badge.text }).catch(() => {}); // tab may be gone
  await browser.action.setBadgeBackgroundColor({ tabId, color: badge.color }).catch(() => {});
  await browser.action.setTitle({ tabId, title: badge.title }).catch(() => {});
}

/**
 * A newly loaded file ticks "Show Japanese subtitles". Nothing unticks it for you: a tab with no file
 * only shows as off (noSubFile), so other tabs and the next episode are still looked up.
 */
async function enableOnLoad(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): Promise<void> {
  for (const [key, { oldValue, newValue }] of Object.entries(changes)) {
    const m = /^tab:(\d+)$/.exec(key);
    if (!m || !newValue || (await prepOf(Number(m[1])))) continue;
    if ((oldValue as SubsState | undefined)?.fileName === (newValue as SubsState).fileName) continue;
    if ((await browser.storage.local.get(ENABLED_KEY))[ENABLED_KEY] === false) {
      await browser.storage.local.set({ [ENABLED_KEY]: true });
    }
  }
}

export default defineBackground(() => {
  migrateSavedCards();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[SAVED_CARDS_KEY]?.newValue as unknown[] | undefined)?.length) migrateSavedCards();
  });
  // Badge follows the tab's state.
  browser.storage.onChanged.addListener((changes, area) => {
    const tabs = new Set<number>();
    if (area === 'session') {
      for (const key of Object.keys(changes)) {
        const m = /^(?:tab|auto):(\d+)$/.exec(key);
        if (m) tabs.add(Number(m[1]));
      }
      void enableOnLoad(changes);
      const preps = changes[PREP_KEY];
      for (const v of [preps?.oldValue, preps?.newValue] as (Record<string, Prep> | undefined)[]) {
        for (const p of Object.values(v ?? {})) tabs.add(p.viewer);
      }
    }
    if (area === 'local' && changes[ENABLED_KEY]) {
      void session.get(null).then((all) => {
        for (const key of Object.keys(all)) {
          const m = /^(?:tab|auto):(\d+)$/.exec(key);
          if (m) void updateBadge(Number(m[1]));
        }
      });
    }
    for (const t of tabs) void updateBadge(t);
  });
  browser.runtime.onMessage.addListener((msg: ExtRequest | SyncMessage | AutoSyncMessage, sender, sendResponse) => {
    // Answer only our own requests; other listeners (offscreen page) answer theirs.
    if (!HANDLED.has(msg?.type)) return false;
    handle(msg, sender).then(sendResponse, (e: unknown) => sendResponse({ ok: false, error: String(e) }));
    return true; // keep the channel open for the async response
  });
  // A new page load re-detects the episode; the video flag and loaded subs stay
  // (a player iframe reports its video only once, even when an SPA changes episode).
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'loading') void session.remove([pageKey(tabId), titleKey(tabId), pageTrackKey(tabId)]);
  });
  // Learn your usual correction: a manual offset change on a file auto-sync already handled.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith('offset:') || typeof change.newValue !== 'number') continue;
      const fileKey = key.slice('offset:'.length);
      // Set for you (auto-sync, the Sync button, Undo), not a nudge. (The synced: value alone can stay
      // the same between two writes, and then it's missing from `changes`.)
      if (changes[syncAtKey(fileKey)] || changes[syncedKey(fileKey)]) continue;
      void autoSessionsReady.then(() => {
        for (const [tabId, f] of autoSessions) if (f === fileKey) void cancelAutoSync(tabId);
      });
      void (biasQueue = biasQueue.then(async () => {
        const s = await browser.storage.local.get([syncedKey(fileKey), syncedShowKey(fileKey), BIAS_LOG_KEY]);
        const found = s[syncedKey(fileKey)];
        if (typeof found !== 'number') return;
        const show = s[syncedShowKey(fileKey)] as number | undefined;
        const d = roundOffset((change.newValue as number) - found);
        const log = recordCorrection((s[BIAS_LOG_KEY] ?? {}) as BiasLog, fileKey, show, d, Date.now());
        await browser.storage.local.set({ [BIAS_LOG_KEY]: log });
      }).catch(() => {}));
    }
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    void autoSessionsReady.then(() => stopAutoSession(tabId)); // nobody is watching it any more
    recentFrames.delete(tabId);
    videoRects.delete(tabId);
    void session.remove([
      tabKey(tabId),
      pageKey(tabId),
      videoKey(tabId),
      autoKey(tabId),
      titleKey(tabId),
      urlKey(tabId),
      syncLogKey(tabId),
    ]);
    void (async () => {
      const prep = await prepOf(tabId);
      if (prep) await stopPrep(prep.viewer, true); // you closed the minimized copy
      else await stopPrep(tabId, false); // you closed the episode: close its copy too
    })();
  });
});
