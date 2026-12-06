import { DEFAULT_LOG_ABOVE, LOG_ABOVE_KEY } from '@/lib/notebook';
import { DEFAULT_PER_EPISODE, PER_EPISODE_KEY, type PlanReply } from '@/lib/episode-plan';
import type { EpisodeInfo } from '@/lib/episode';
import { browser } from 'wxt/browser';
import { parseSubtitleFile } from '@/lib/parse';
import { describeStats } from '@/lib/compare';
import { SAVED_CARDS_KEY, toAnkiTsv, type SavedCard } from '@/lib/cards';
import { HISTORY_KEY, sourceOf, type HistoryEntry } from '@/lib/history';
import {
  DISABLED_SITES_KEY,
  PREPARE_AHEAD_KEY,
  MARK_ABOVE_KEY,
  LIVE_DRAFTS_KEY,
  STUDY_MODE_KEY,
  SENTENCE_AUDIO_KEY,
  LISTEN_MODE_KEY,
  SUB_STYLE_KEY,
  DEFAULT_SUB_STYLE,
  type SubStyle,
  DEFAULT_MARK_ABOVE,
  ENABLED_KEY,
  JIMAKU_KEY,
  autoKey,
  autoOffKey,
  describeChange,
  formatOffset,
  syncLogKey,
  type SyncLogEntry,
  offsetKey,
  offsetWrites,
  roundOffset,
  syncKey,
  COMPARE_REPORTS_KEY,
  compareKey,
  type CompareReport,
  type CompareState,
  type AutoStatus,
  type SyncStatus,
  type ExtRequest,
  type LoadResult,
  type SubsState,
} from '@/lib/subs';
import { noSubFile } from '@/lib/badge';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const fileInput = $<HTMLInputElement>('#file');
const statusEl = $<HTMLParagraphElement>('#status');
const errorEl = $<HTMLParagraphElement>('#error');
const controls = $<HTMLFieldSetElement>('#offset-controls');
const timingHint = $<HTMLParagraphElement>('#timing-hint');
const offsetEl = $<HTMLSpanElement>('#offset');
const autoEl = $<HTMLParagraphElement>('#auto');
const filePick = $<HTMLDivElement>('#file-pick');
const fileCount = $<HTMLSpanElement>('#file-count');
const fileSelect = $<HTMLSelectElement>('#jimaku-file');
const keyInput = $<HTMLInputElement>('#jimaku-key');
const keyStatus = $<HTMLParagraphElement>('#key-status');

$<HTMLParagraphElement>('#version').textContent = `Version ${browser.runtime.getManifest().version}`;

let fileKey: string | null = null;
let current: SubsState | null = null;
let shownAuto: AutoStatus | undefined;
let switchedOn = true;
let pageInfo: EpisodeInfo | undefined;
let offset = 0;

/** Tab to control: `?tabId=` (tests, or a popup opened as a page), else the active tab. */
async function targetTabId(): Promise<number | undefined> {
  const param = new URLSearchParams(location.search).get('tabId');
  if (param) return Number(param);
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

function showError(message: string | null): void {
  errorEl.textContent = message ?? '';
  errorEl.hidden = !message;
}

const showOffset = () => (offsetEl.textContent = formatOffset(offset));

let stateSeq = 0;
async function showState(state: SubsState | null): Promise<void> {
  const mine = ++stateSeq; // a newer call wins if the awaits below finish out of order
  fileKey = state?.fileKey ?? null;
  current = state;
  showEnabled();
  controls.hidden = !state;
  timingHint.hidden = !!state;
  compareBox.hidden = !state || !!state.live; // needs a real file to score against
  statusEl.textContent = state ? `Loaded ${state.fileName} (${state.cues.length} cues)` : 'No subtitles loaded';
  showNow();
  offset = 0;
  if (fileKey) {
    const key = offsetKey(fileKey);
    const stored = await browser.storage.local.get(key);
    if (mine !== stateSeq) return;
    offset = typeof stored[key] === 'number' ? stored[key] : 0;
  }
  showOffset();
  void showSyncLog();
  void showPaused();
}

/** Why this tab has no subtitles, and what to do about it; null when there is nothing wrong. */
function failureOf(status: AutoStatus | undefined, subs: SubsState | null): [reason: string, next: string] | null {
  if (!status || status.state === 'loaded' || status.state === 'searching') return null;
  // Your own file, or lines for this very episode (e.g. live transcription), are on screen.
  if (subs && (!subs.episodeKey || subs.episodeKey === status.key)) return null;
  if (status.state === 'no-key') return ['No Jimaku API key', 'Next: paste your key below; it looks again by itself.'];
  if (status.key.startsWith('title|')) return ['No episode detected', 'Next: load a subtitle file yourself (below).'];
  if (status.state === 'error') {
    if (status.httpStatus === 401) return ['Your API key was rejected', 'Next: paste a new key below.'];
    if (status.httpStatus === 429) return ['Too many requests', 'Next: wait a minute, then press Check Jimaku again.'];
    return ['Could not get the subtitles', 'Next: press Check Jimaku again, or load your own file.'];
  }
  const next = 'check again later, run the local Whisper server to transcribe, or load your own file.';
  return status.noFile
    ? ['No file on Jimaku for this episode', `Next: ${next}`]
    : ['AniList does not know this show', `Next: check the page title; or ${next}`];
}

const SOURCE_LABEL = { jimaku: 'Jimaku', whisper: 'Whisper AI', file: 'your file', page: 'page' } as const;

/** The "Now watching" card: episode, where the lines come from, and what went wrong. */
function showNow(): void {
  $<HTMLParagraphElement>('#now-title').textContent = pageInfo ? `${pageInfo.title} · Episode ${pageInfo.episode}` : 'Episode unknown';
  const source = $<HTMLParagraphElement>('#now-source');
  source.hidden = !current;
  source.textContent = current ? `Source: ${SOURCE_LABEL[sourceOf(current)]}` : '';
  const failure = failureOf(shownAuto, current);
  $<HTMLDivElement>('#failure').hidden = !failure;
  $<HTMLElement>('#failure-reason').textContent = failure?.[0] ?? '';
  $<HTMLSpanElement>('#failure-next').textContent = failure?.[1] ?? '';
}
showNow();

async function setOffset(next: number): Promise<void> {
  if (!fileKey) return;
  offset = roundOffset(next);
  showOffset();
  await browser.storage.local.set(current ? offsetWrites(current, offset) : { [offsetKey(fileKey)]: offset });
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // picking the same file again still fires change
  if (!file) return;
  showError(null);

  const parsed = parseSubtitleFile(file.name, new Uint8Array(await file.arrayBuffer()));
  if (!parsed.ok) return showError(parsed.error);

  const tabId = await targetTabId();
  if (tabId === undefined) return showError('No active tab to show subtitles on.');

  const res = (await browser.runtime.sendMessage({
    type: 'load-subs',
    tabId,
    fileName: file.name,
    cues: parsed.cues,
  } satisfies ExtRequest)) as LoadResult;
  if (!res.ok) return showError(res.error);

  await showState({ fileName: file.name, fileKey: res.fileKey, cues: parsed.cues });
  if (parsed.issues.length) {
    const n = parsed.issues.length;
    const detail = parsed.issues
      .slice(0, 3)
      .map((i) => `line ${i.line}: ${i.message}`)
      .join('; ');
    showError(`Skipped ${n} invalid ${n === 1 ? 'cue' : 'cues'} (${detail}${n > 3 ? '; …' : ''})`);
  }
});

for (const btn of document.querySelectorAll<HTMLButtonElement>('button[data-delta]')) {
  btn.addEventListener('click', () => void setOffset(offset + Number(btn.dataset.delta)));
}
$<HTMLButtonElement>('#reset').addEventListener('click', () => void setOffset(0));

// Hotkeys on the page change the offset too; keep the popup in step.
browser.storage.onChanged.addListener((changes, area) => {
  const change = fileKey && area === 'local' ? changes[offsetKey(fileKey)] : undefined;
  if (!change) return;
  offset = typeof change.newValue === 'number' ? change.newValue : 0;
  showOffset();
});

const syncEl = $<HTMLParagraphElement>('#sync');
const syncBtn = $<HTMLButtonElement>('#auto-sync');
function showSync(status: SyncStatus | undefined): void {
  syncEl.hidden = !status;
  syncEl.textContent = status?.message ?? '';
  syncBtn.disabled = status?.state === 'listening' && !status.auto;
}

// --- Timing changes made for you (newest first, with Undo), and auto-sync paused by you ---
const logBox = $<HTMLElement>('#sync-log');
const logList = $<HTMLUListElement>('#sync-log-list');
const resumeBtn = $<HTMLButtonElement>('#resume-auto');
async function showSyncLog(): Promise<void> {
  const tabId = await targetTabId();
  if (tabId === undefined) return;
  const log = ((await browser.storage.session.get(syncLogKey(tabId)))[syncLogKey(tabId)] ?? []) as SyncLogEntry[];
  const mine = log.filter((e) => e.fileKey === fileKey).reverse();
  logBox.hidden = mine.length === 0;
  logList.replaceChildren(
    ...mine.map((e) => {
      const li = document.createElement('li');
      const time = new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.textContent = 'Undo';
      undo.setAttribute('aria-label', `Undo: back to ${formatOffset(e.from)}`);
      undo.addEventListener('click', () => void browser.runtime.sendMessage({ type: 'sync-undo', tabId, to: e.from } satisfies ExtRequest));
      li.append(`${time} ${describeChange(e)} `, undo);
      return li;
    }),
  );
}
async function showPaused(): Promise<void> {
  resumeBtn.hidden = !fileKey || !(await browser.storage.local.get(autoOffKey(fileKey)))[autoOffKey(fileKey)];
}
resumeBtn.addEventListener('click', async () => {
  const tabId = await targetTabId();
  if (tabId !== undefined) await browser.runtime.sendMessage({ type: 'auto-sync-resume', tabId } satisfies ExtRequest);
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && fileKey && changes[autoOffKey(fileKey)]) void showPaused();
  if (area === 'session' && Object.keys(changes).some((k) => k.startsWith('syncLog:'))) void showSyncLog();
});

syncBtn.addEventListener('click', async () => {
  const tabId = await targetTabId();
  if (tabId === undefined) return;
  try {
    // Needs the click: Chrome only grants tab audio from a user gesture on the extension.
    const streamId = await browser.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await browser.runtime.sendMessage({ type: 'sync-start', tabId, streamId } satisfies ExtRequest);
  } catch (e) {
    showSync({ state: 'failed', message: `Can't capture this tab's audio: ${e instanceof Error ? e.message : String(e)}` });
  }
});

// --- Compare mode: score Whisper against the loaded file ---
const compareBox = $<HTMLElement>('#compare-box');
const compareBtn = $<HTMLButtonElement>('#compare');
const compareEl = $<HTMLParagraphElement>('#compare-status');
let comparing = false;
function showCompare(cmp: CompareState | undefined): void {
  comparing = !!cmp && !cmp.error;
  compareBtn.textContent = comparing ? 'Stop comparing' : 'Compare with Whisper';
  compareEl.hidden = !cmp;
  compareEl.textContent = !cmp
    ? ''
    : cmp.error ??
      (cmp.stats ? describeStats(cmp.stats) : 'Comparing: Whisper listens while you watch (lines not shown)…');
}
compareBtn.addEventListener('click', async () => {
  const tabId = await targetTabId();
  if (tabId === undefined) return;
  await browser.runtime.sendMessage({ type: comparing ? 'compare-stop' : 'compare-start', tabId } satisfies ExtRequest);
});
$<HTMLButtonElement>('#copy-report').addEventListener('click', async () => {
  const reports = ((await browser.storage.local.get(COMPARE_REPORTS_KEY))[COMPARE_REPORTS_KEY] ?? {}) as Record<string, CompareReport>;
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const rows = Object.values(reports).map(
    (r) =>
      `| ${r.fileName} | ${r.stats.lines} | ${r.stats.refChars} | ${pct(r.stats.cer)} | ${pct(r.stats.cerRaw)} | ` +
      `${r.stats.timingMedian?.toFixed(2) ?? '–'} | ${r.at.slice(0, 16).replace('T', ' ')} |`,
  );
  const table = [
    '| File | Lines | Ref chars | CER | CER before correction | Timing median (s) | When |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
  await navigator.clipboard.writeText(table).catch(() => {});
  compareEl.hidden = false;
  compareEl.textContent = rows.length ? `Copied ${rows.length} ${rows.length === 1 ? 'episode' : 'episodes'} as a Markdown table.` : 'Nothing compared yet.';
});

// --- Saved lines / words → Anki ---
const savedCount = $<HTMLSpanElement>('#saved-count');
const exportBtn = $<HTMLButtonElement>('#export-anki');
const clearBtn = $<HTMLButtonElement>('#clear-saved');
let saved: SavedCard[] = [];
let clearArmed = false;
function showSaved(list: SavedCard[] | undefined): void {
  saved = list ?? [];
  savedCount.textContent = `Saved for review: ${saved.length}`;
  exportBtn.disabled = clearBtn.disabled = saved.length === 0;
  clearArmed = false;
  clearBtn.textContent = 'Clear';
}
void browser.storage.local.get(SAVED_CARDS_KEY).then((s) => showSaved(s[SAVED_CARDS_KEY] as SavedCard[] | undefined));
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[SAVED_CARDS_KEY]) showSaved(changes[SAVED_CARDS_KEY].newValue as SavedCard[] | undefined);
});
exportBtn.addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([toAnkiTsv(saved)], { type: 'text/tab-separated-values' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `jimaku-kasane-anki-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
clearBtn.addEventListener('click', () => {
  // Two clicks, so a stray one doesn't lose everything (no browser dialogs in the popup).
  if (!clearArmed) {
    clearArmed = true;
    clearBtn.textContent = `Really clear ${saved.length}?`;
    return;
  }
  void browser.storage.local.set({ [SAVED_CARDS_KEY]: [] });
});

// --- History: recent episodes, where their subtitles came from, and the offset used ---
const HISTORY_SOURCE = { jimaku: 'Jimaku', whisper: 'Whisper', file: 'your file', page: "the page's own subtitles" } as const;
async function showHistory(): Promise<void> {
  const list = ((await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY] as HistoryEntry[] | undefined) ?? [];
  const offsets = await browser.storage.local.get(list.map((e) => offsetKey(e.fileKey)));
  $<HTMLParagraphElement>('#history-empty').hidden = list.length > 0;
  $<HTMLOListElement>('#history-list').replaceChildren(
    ...list.slice(0, 15).map((e) => {
      const li = document.createElement('li');
      const off = offsets[offsetKey(e.fileKey)];
      const when = new Date(e.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const name = document.createElement(e.url ? 'a' : 'span');
      name.textContent = e.title;
      if (e.url && name instanceof HTMLAnchorElement) {
        name.href = e.url;
        name.target = '_blank';
      }
      li.append(name, ` · ${HISTORY_SOURCE[e.source]}${typeof off === 'number' && off !== 0 ? ` · offset ${formatOffset(off)}` : ''} · ${when}`);
      return li;
    }),
  );
}
void showHistory();
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[HISTORY_KEY] || Object.keys(changes).some((k) => k.startsWith('offset:')))) void showHistory();
});

const recheckBtn = $<HTMLButtonElement>('#recheck');
const stopPrepBtn = $<HTMLButtonElement>('#stop-prep');
stopPrepBtn.addEventListener('click', async () => {
  const tabId = await targetTabId();
  if (tabId !== undefined) await browser.runtime.sendMessage({ type: 'prep-stop', tabId } satisfies ExtRequest);
});
recheckBtn.addEventListener('click', async () => {
  const tabId = await targetTabId();
  if (tabId !== undefined) await browser.runtime.sendMessage({ type: 'retry-auto', tabId } satisfies ExtRequest);
});

/** A pick is downloading: status updates meanwhile must not re-enable the list. */
let picking = false;

function showAuto(status: AutoStatus | undefined): void {
  shownAuto = status;
  showEnabled();
  autoEl.hidden = !status;
  autoEl.textContent = status ? `Auto: ${status.message}` : '';
  showNow();
  // Only an episode lookup that found nothing (or failed) is worth re-checking.
  recheckBtn.hidden = !status || !['not-found', 'error'].includes(status.state) || status.key.startsWith('title|');
  const live = !!status?.message.includes('Transcribing live');
  const preparing = !!status?.message.includes('Preparing ahead');
  $<HTMLParagraphElement>('#live-hint').hidden = !live && !preparing;
  stopPrepBtn.hidden = !preparing;
  const files = status?.state === 'loaded' ? (status.files ?? []) : [];
  filePick.hidden = files.length < 2;
  fileCount.textContent = `(${files.length} found)`;
  fileSelect.replaceChildren(...files.map((f) => new Option(f.name, f.url)));
  if (status?.chosen) fileSelect.value = status.chosen;
  fileSelect.disabled = picking;
}

fileSelect.addEventListener('change', async () => {
  const tabId = await targetTabId();
  if (tabId === undefined) return;
  picking = fileSelect.disabled = true;
  try {
    await browser.runtime.sendMessage({ type: 'pick-file', tabId, url: fileSelect.value } satisfies ExtRequest);
  } finally {
    picking = fileSelect.disabled = false;
  }
});

$<HTMLButtonElement>('#save-key').addEventListener('click', async () => {
  const key = keyInput.value.trim();
  if (!key) return;
  await browser.storage.local.set({ [JIMAKU_KEY]: key });
  keyInput.value = '';
  keyStatus.textContent = 'Saved.';
  const tabId = await targetTabId();
  if (tabId !== undefined) await browser.runtime.sendMessage({ type: 'retry-auto', tabId } satisfies ExtRequest);
});

// --- On/off switches ---
const enabledBox = $<HTMLInputElement>('#enabled');
const aheadBox = $<HTMLInputElement>('#prepare-ahead');
void browser.storage.local.get(PREPARE_AHEAD_KEY).then((s) => (aheadBox.checked = s[PREPARE_AHEAD_KEY] !== false));
// --- Look of the Japanese line ---
const scaleSel = $<HTMLSelectElement>('#style-scale');
const raiseSel = $<HTMLSelectElement>('#style-raise');
const boxCheck = $<HTMLInputElement>('#style-box');
const furiganaSel = $<HTMLSelectElement>('#style-furigana');
void browser.storage.local.get(SUB_STYLE_KEY).then((s) => {
  const st: SubStyle = { ...DEFAULT_SUB_STYLE, ...(s[SUB_STYLE_KEY] as Partial<SubStyle> | undefined) };
  scaleSel.value = String(st.scale);
  raiseSel.value = String(st.raise);
  boxCheck.checked = st.box;
  furiganaSel.value = st.furigana;
});
const saveStyle = () =>
  void browser.storage.local.set({
    [SUB_STYLE_KEY]: {
      scale: Number(scaleSel.value),
      raise: Number(raiseSel.value),
      box: boxCheck.checked,
      furigana: furiganaSel.value as SubStyle['furigana'],
    } satisfies SubStyle,
  });
for (const c of [scaleSel, raiseSel, boxCheck, furiganaSel]) c.addEventListener('change', saveStyle);

const listenBox = $<HTMLInputElement>('#listen-mode');
void browser.storage.local.get(LISTEN_MODE_KEY).then((s) => (listenBox.checked = s[LISTEN_MODE_KEY] === true));
listenBox.addEventListener('change', () => void browser.storage.local.set({ [LISTEN_MODE_KEY]: listenBox.checked }));
const studyBox = $<HTMLInputElement>('#study-mode');
void browser.storage.local.get(STUDY_MODE_KEY).then((s) => (studyBox.checked = s[STUDY_MODE_KEY] === true));
studyBox.addEventListener('change', () => void browser.storage.local.set({ [STUDY_MODE_KEY]: studyBox.checked }));
const audioBox = $<HTMLInputElement>('#sentence-audio');
void browser.storage.local.get(SENTENCE_AUDIO_KEY).then((s) => (audioBox.checked = s[SENTENCE_AUDIO_KEY] === true));
audioBox.addEventListener('change', () => void browser.storage.local.set({ [SENTENCE_AUDIO_KEY]: audioBox.checked }));
const markSelect = $<HTMLSelectElement>('#mark-above');
void browser.storage.local.get(MARK_ABOVE_KEY).then((s) => {
  markSelect.value = String(typeof s[MARK_ABOVE_KEY] === 'number' ? s[MARK_ABOVE_KEY] : DEFAULT_MARK_ABOVE);
});
markSelect.addEventListener('change', () => void browser.storage.local.set({ [MARK_ABOVE_KEY]: Number(markSelect.value) }));
aheadBox.addEventListener('change', () => void browser.storage.local.set({ [PREPARE_AHEAD_KEY]: aheadBox.checked }));
const siteRow = $<HTMLLabelElement>('#site-row');
const siteOn = $<HTMLInputElement>('#site-on');
enabledBox.addEventListener('change', () => {
  switchedOn = enabledBox.checked;
  void browser.storage.local.set({ [ENABLED_KEY]: switchedOn });
  showEnabled(); // on a tab with no file a tick changes nothing: don't leave the box ticked
});
/** Your switch, shown unticked on a tab whose episode has no file. */
function showEnabled(): void {
  enabledBox.checked = switchedOn && !noSubFile(shownAuto, current);
}
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[ENABLED_KEY]) return;
  switchedOn = changes[ENABLED_KEY].newValue !== false;
  showEnabled();
});

async function setupSwitches(tabId: number): Promise<void> {
  const s = await browser.storage.local.get([ENABLED_KEY, DISABLED_SITES_KEY]);
  switchedOn = s[ENABLED_KEY] !== false;
  showEnabled();
  // The page's own hostname, from its top frame (no tabs permission needed).
  const host = (await browser.tabs.sendMessage(tabId, { type: 'get-host' }, { frameId: 0 }).catch(() => null)) as string | null;
  if (!host) return; // e.g. chrome:// pages
  $<HTMLSpanElement>('#site-name').textContent = host;
  // Ticked = on here; storage keeps the list of sites you switched off.
  siteOn.checked = !((s[DISABLED_SITES_KEY] as string[] | undefined) ?? []).includes(host);
  siteRow.hidden = false;
  siteOn.addEventListener('change', async () => {
    const list = ((await browser.storage.local.get(DISABLED_SITES_KEY))[DISABLED_SITES_KEY] as string[] | undefined) ?? [];
    const next = !siteOn.checked ? [...new Set([...list, host])] : list.filter((h) => h !== host);
    await browser.storage.local.set({ [DISABLED_SITES_KEY]: next });
  });
}

void (async () => {
  const tabId = await targetTabId();
  if (tabId === undefined) return;
  void setupSwitches(tabId);
  // Automatic lookups finish after the popup opens; follow them live.
  // Subscribe before the first read so no change can slip in between.
  // A first read that finishes after a change event would show older data; count events to tell.
  let autoEvents = 0;
  let syncEvents = 0;
  let subsEvents = 0;
  let pageEvents = 0;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    const page = changes[`page:${tabId}`];
    if (page) {
      pageEvents++;
      pageInfo = page.newValue as EpisodeInfo | undefined;
      showNow();
    }
    const auto = changes[autoKey(tabId)];
    if (auto) {
      autoEvents++;
      showAuto(auto.newValue as AutoStatus | undefined);
    }
    const sync = changes[syncKey(tabId)];
    if (sync) {
      syncEvents++;
      showSync(sync.newValue as SyncStatus | undefined);
    }
    const cmp = changes[compareKey(tabId)];
    if (cmp) showCompare(cmp.newValue as CompareState | undefined);
    const subs = changes[`tab:${tabId}`];
    if (subs) {
      subsEvents++;
      void showState((subs.newValue as SubsState | undefined) ?? null);
    }
  });
  const page = (await browser.storage.session.get(`page:${tabId}`))[`page:${tabId}`] as EpisodeInfo | undefined;
  if (!pageEvents) pageInfo = page;
  const state = (await browser.runtime.sendMessage({ type: 'get-subs', tabId } satisfies ExtRequest)) as SubsState | null;
  if (!subsEvents) await showState(state);
  const autoBefore = autoEvents;
  const auto = (await browser.storage.session.get(autoKey(tabId)))[autoKey(tabId)] as AutoStatus | undefined;
  if (autoEvents === autoBefore) showAuto(auto);
  const syncBefore = syncEvents;
  const sync = (await browser.storage.session.get(syncKey(tabId)))[syncKey(tabId)] as SyncStatus | undefined;
  if (syncEvents === syncBefore) showSync(sync);
  showCompare((await browser.storage.session.get(compareKey(tabId)))[compareKey(tabId)] as CompareState | undefined);
  if ((await browser.storage.local.get(JIMAKU_KEY))[JIMAKU_KEY]) keyStatus.textContent = 'Key saved. Paste a new one to replace it.';

})();

// --- Study notebook: log level, size, and the notebook page ---
$<HTMLButtonElement>('#open-notebook').addEventListener('click', () => {
  void browser.tabs.create({ url: browser.runtime.getURL('/notebook.html') });
});
const logSelect = $<HTMLSelectElement>('#log-above');
void browser.storage.local.get(LOG_ABOVE_KEY).then((s) => {
  logSelect.value = String(typeof s[LOG_ABOVE_KEY] === 'number' ? s[LOG_ABOVE_KEY] : DEFAULT_LOG_ABOVE);
});
logSelect.addEventListener('change', () => void browser.storage.local.set({ [LOG_ABOVE_KEY]: Number(logSelect.value) }));
const notebookCount = $<HTMLSpanElement>('#notebook-count');
const showNotebookCount = () =>
  void (browser.runtime.sendMessage({ type: 'notebook-count' } satisfies ExtRequest) as Promise<number>)
    .then((n) => (notebookCount.textContent = `Notebook: ${n} word${n === 1 ? '' : 's'}`))
    .catch(() => {});
showNotebookCount();
setInterval(showNotebookCount, 2000);

// --- Live transcription drafts (off: only finished lines) ---
const draftsBox = $<HTMLInputElement>('#live-drafts');
void browser.storage.local.get(LIVE_DRAFTS_KEY).then((s) => (draftsBox.checked = s[LIVE_DRAFTS_KEY] === true));
draftsBox.addEventListener('change', () => void browser.storage.local.set({ [LIVE_DRAFTS_KEY]: draftsBox.checked }));

// --- Words per episode (the episode plan) ---
const perEpisode = $<HTMLSelectElement>('#per-episode');
void browser.storage.local.get(PER_EPISODE_KEY).then((s) => {
  perEpisode.value = String(typeof s[PER_EPISODE_KEY] === 'number' ? s[PER_EPISODE_KEY] : DEFAULT_PER_EPISODE);
});
perEpisode.addEventListener('change', () => void browser.storage.local.set({ [PER_EPISODE_KEY]: Number(perEpisode.value) }));
const planNote = $<HTMLParagraphElement>('#notebook-plan');
const wordsBox = $<HTMLDetailsElement>('#new-words');
let shownWords = '[]';
/** The planned words; rebuilt only when they change, so polling doesn't reset the list's scroll. */
function showWords(words: PlanReply['words']): void {
  const next = JSON.stringify(words);
  if (next === shownWords) return;
  shownWords = next;
  wordsBox.hidden = words.length === 0;
  const span = (className: string, text: string) => Object.assign(document.createElement('span'), { className, textContent: text });
  $<HTMLUListElement>('#new-words-list').replaceChildren(
    ...words.map((w) => {
      const li = document.createElement('li');
      const word = Object.assign(span('word', w.word), { lang: 'ja' });
      const reading = w.reading && w.reading !== w.word ? `${w.reading} · ` : '';
      li.append(word, ' ', span('meta', `${reading}${w.level}`), span('meaning', w.meaning ?? ''));
      return li;
    }),
  );
}
const showPlan = () =>
  void targetTabId()
    .then((tabId) =>
      tabId === undefined ? null : (browser.runtime.sendMessage({ type: 'notebook-plan', tabId } satisfies ExtRequest) as Promise<PlanReply | null>),
    )
    .then((p) => {
      const note = !p ? '' : p.chosen < p.candidates ? `This episode: the ${p.chosen} most useful of ${p.candidates} hard words` : `This episode: all ${p.candidates} hard words`;
      const share = p && p.total ? ` · you likely know about ${Math.round((1 - p.unknown / p.total) * 100)}% of its ${p.total} words, ${p.unknown} worth learning` : '';
      if (planNote.textContent !== note + share) planNote.textContent = note + share; // a live region: don't re-announce
      showWords(p?.words ?? []);
    })
    .catch(() => {});
showPlan();
setInterval(showPlan, 3000);
