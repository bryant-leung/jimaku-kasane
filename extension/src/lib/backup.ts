/**
 * Notebook backup: one JSON file with the notebook (entries and screenshots) and your data in
 * storage.local. Restoring treats the file as untrusted: all of it is checked before anything is
 * written, and it only adds what you don't have (never deletes or overwrites).
 */
import { SAVED_CARDS_KEY } from './cards';
import { base64ToBytes, isWav, MAX_CLIP_BYTES as CLIP_MAX } from './clip';
import { PER_EPISODE_KEY } from './episode-plan';
import { HISTORY_KEY, HISTORY_MAX } from './history';
import { IGNORED_KEY, isWebUrl, LEARNED_AT_KEY, LEARNED_KEY, LOG_ABOVE_KEY, NOTE_MAX, NOTES_KEY, openNotebook, req, type NotebookEntry } from './notebook';
import {
  autoOffKey, COMPARE_REPORTS_KEY, DISABLED_SITES_KEY, ENABLED_KEY, filePickKey, LISTEN_MODE_KEY, LIVE_DRAFTS_KEY,
  MARK_ABOVE_KEY, offsetKey, PREPARE_AHEAD_KEY, SENTENCE_AUDIO_KEY, STUDY_MODE_KEY, SUB_STYLE_KEY, SYNC_BIAS_KEY, syncAtKey, syncedKey, syncedShowKey,
} from './subs';
import { REVIEW_NEW_KEY, REVIEWS_KEY } from './review';
import { BIAS_LOG_KEY, BIAS_LOG_MAX } from './sync-bias';

const APP = 'jimaku-kasane';
const VERSION = 1;
// shortcut: the whole file is one JSON string in memory with screenshots as base64 (a third larger),
// so it stops at 256 MB (about 4,500 screenshots); beyond that, switch to a streamed zip.
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_ITEMS = 50_000;
const MAX_SHOT_BYTES = 2 * 1024 * 1024;
const MAX_CLIP_BYTES = CLIP_MAX;
const MAX_TEXT = NOTE_MAX;

type Check = (v: unknown) => boolean;
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str: Check = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const num: Check = (v) => Number.isFinite(v);
const index: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
const bool: Check = (v) => typeof v === 'boolean';
const webUrl: Check = (v) => str(v) && isWebUrl(v as string);
const opt = (c: Check): Check => (v) => v === undefined || c(v);
const oneOf = (...xs: string[]): Check => (v) => xs.includes(v as string);
const list = (c: Check): Check => (v) => Array.isArray(v) && v.length <= MAX_ITEMS && v.every(c);
const record = (c: Check): Check => (v) => isObj(v) && Object.keys(v).length <= MAX_ITEMS && Object.values(v).every(c);
const shape = (fields: Record<string, Check>): Check => (v) => isObj(v) && Object.entries(fields).every(([k, c]) => c(v[k]));
// Pages set titles and addresses of any length: cut or drop them, or one page would block every backup.
const cut = (v: string) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : v);
const usable = (url: unknown) => (webUrl(url) ? (url as string) : undefined);

const ENTRY: Record<keyof Omit<NotebookEntry, 'id'>, Check> = {
  word: str, reading: opt(str), meaning: opt(str), level: str, line: str, start: index, length: index, shot: opt(index), clip: opt(index),
  episode: str, title: opt(str), fileName: str, anilistId: opt(num), url: opt(webUrl), time: num, at: num,
  source: oneOf('auto', 'click'), kind: opt(oneOf('grammar')), pos: opt(list(str)), topics: opt(list(str)),
  senses: opt(list(shape({ id: index, word: str, meaning: str, fit: num }))),
};

interface Rule {
  ok: Check;
  /** Adds what only the file has. Without it, a value you already have is kept as it is. */
  merge?: (mine: never, theirs: never) => unknown;
  /** Applied when backing up: drops what a restore would refuse. */
  clean?: (v: never) => unknown;
}

/** `mine`, then those of `theirs` with a new id, as far as `max` allows. */
function union<T>(mine: T[], theirs: T[], id: (x: T) => unknown, max = Infinity): T[] {
  const seen = new Set(mine.map(id));
  const added = theirs.filter((x) => !seen.has(id(x)) && !!seen.add(id(x)));
  return [...mine, ...added.slice(0, Math.max(0, max - mine.length))];
}
const fill = (max = Infinity) => (mine: Obj, theirs: Obj) =>
  Object.fromEntries(union(Object.entries(mine), Object.entries(theirs), ([k]) => k, max));

const setting = (ok: Check): Rule => ({ ok });
type Dated = { key: string; at: string; title: string; url?: string };

/**
 * Everything in storage.local that is yours: a new key goes here to be backed up. Left out on
 * purpose: the Jimaku key (a secret) and what can be fetched again (`show:*`, `showGenres`).
 */
const BACKUP_KEYS: Record<string, Rule> = {
  [LEARNED_KEY]: { ok: list(str), merge: (a: string[], b: string[]) => union(a, b, (x) => x) },
  [IGNORED_KEY]: { ok: list(str), merge: (a: string[], b: string[]) => union(a, b, (x) => x) },
  [LEARNED_AT_KEY]: { ok: record(num), merge: fill() },
  [REVIEWS_KEY]: { ok: record(shape({ due: num, interval: num, reps: index, first: num })), merge: fill() },
  [REVIEW_NEW_KEY]: setting(index),
  [NOTES_KEY]: { ok: record(str), merge: fill() },
  [SAVED_CARDS_KEY]: {
    ok: list(shape({ id: str, line: str, word: opt(str), reading: opt(str), meaning: opt(str), source: str, time: num, savedAt: str })),
    merge: (a: { id: string }[], b: { id: string }[]) => union(a, b, (c) => c.id),
    clean: (v: { source: string }[]) => v.map((c) => ({ ...c, source: cut(c.source) })),
  },
  [HISTORY_KEY]: {
    ok: list(shape({ key: str, title: str, source: oneOf('jimaku', 'whisper', 'file', 'page'), fileName: str, fileKey: str, url: opt(webUrl), at: str })),
    merge: (a: Dated[], b: Dated[]) => {
      const all = union(a, b, (e) => e.key, HISTORY_MAX);
      return all.length === a.length ? a : all.sort((x, y) => y.at.localeCompare(x.at));
    },
    clean: (v: Dated[]) => v.map((e) => ({ ...e, title: cut(e.title), url: usable(e.url) })),
  },
  [BIAS_LOG_KEY]: { ok: record(shape({ show: opt(num), d: num, at: num })), merge: fill(BIAS_LOG_MAX) },
  [COMPARE_REPORTS_KEY]: {
    ok: record(
      shape({
        fileName: str,
        anilistId: opt(num),
        at: str,
        stats: shape({ lines: num, refChars: num, cer: num, cerRaw: num, timingMedian: (v) => v === null || num(v), timingPairs: num }),
      }),
    ),
    merge: fill(),
  },
  [LOG_ABOVE_KEY]: setting(num),
  [PER_EPISODE_KEY]: setting(num),
  [MARK_ABOVE_KEY]: setting(num),
  [SUB_STYLE_KEY]: setting(shape({ scale: num, raise: num, box: bool, furigana: opt(oneOf('off', 'hard', 'all')) })),
  [LISTEN_MODE_KEY]: setting(bool),
  [STUDY_MODE_KEY]: setting(bool),
  [SENTENCE_AUDIO_KEY]: setting(bool),
  [ENABLED_KEY]: setting(bool),
  [PREPARE_AHEAD_KEY]: setting(bool),
  [LIVE_DRAFTS_KEY]: setting(bool),
  [DISABLED_SITES_KEY]: setting(list(str)),
  [SYNC_BIAS_KEY]: setting(num),
};
/** Keys with a file, show or episode after the prefix. */
const BACKUP_PREFIXES: [string, Rule][] = [
  [offsetKey(''), setting(num)],
  ['showOffset:anilist:', setting(num)],
  [filePickKey(''), setting(str)],
  [syncedKey(''), setting(num)],
  [syncedShowKey(''), setting(num)],
  [syncAtKey(''), setting(num)],
  [autoOffKey(''), setting(bool)],
];
/** Prefixes of what says how a file's offset came about. */
const SYNC_MARKS = [syncedKey(''), syncedShowKey(''), syncAtKey(''), autoOffKey('')];
const ruleFor = (key: string): Rule | undefined =>
  Object.hasOwn(BACKUP_KEYS, key) ? BACKUP_KEYS[key] : BACKUP_PREFIXES.find(([p]) => key.startsWith(p))?.[1];

/** The known fields of an entry, checked; anything else in it is dropped. */
function readEntry(v: unknown, n: number): NotebookEntry {
  if (!isObj(v)) throw new Error(`entry ${n + 1} is not an object`);
  const out: Obj = {};
  for (const [k, ok] of Object.entries(ENTRY)) {
    if (!ok(v[k])) throw new Error(`entry ${n + 1} has a bad "${k}"`);
    if (v[k] !== undefined) out[k] = v[k];
  }
  return out as unknown as NotebookEntry;
}

function readShot(v: unknown): [number, Blob] {
  if (!isObj(v) || !index(v.id) || v.type !== 'image/jpeg' || typeof v.data !== 'string') throw new Error('a screenshot is not a JPEG');
  if (v.data.length > Math.ceil(MAX_SHOT_BYTES / 3) * 4) throw new Error('a screenshot is too large');
  const bytes = Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0));
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error('a screenshot is not a JPEG');
  return [v.id as number, new Blob([bytes], { type: 'image/jpeg' })];
}

function readClip(v: unknown): [number, Blob] {
  if (!isObj(v) || !index(v.id) || v.type !== 'audio/wav' || typeof v.data !== 'string') throw new Error('a clip is not a WAV');
  if (v.data.length > Math.ceil(MAX_CLIP_BYTES / 3) * 4) throw new Error('a clip is too large');
  const bytes = base64ToBytes(v.data);
  if (!isWav(bytes)) throw new Error('a clip is not a WAV');
  return [v.id as number, new Blob([bytes], { type: 'audio/wav' })];
}

export interface Backup {
  entries: NotebookEntry[];
  /** By the id the entries' `shot` refers to. */
  shots: Map<number, Blob>;
  /** By the id the entries' `clip` refers to. */
  clips: Map<number, Blob>;
  storage: Obj;
}

/** Reads and checks a whole backup file; throws on anything unexpected. */
export function parseBackup(text: string): Backup {
  const file: unknown = JSON.parse(text);
  if (!isObj(file) || file.app !== APP) throw new Error('not a JimakuKasane backup');
  if (file.version !== VERSION) throw new Error('made by a different version of the extension');
  const { entries, shots, storage } = file;
  const clipRows = file.clips ?? []; // backups from before sentence audio have none
  if (!Array.isArray(entries) || !Array.isArray(shots) || !Array.isArray(clipRows) || !isObj(storage)) throw new Error('parts of the backup are missing');
  if (entries.length > MAX_ITEMS || shots.length > MAX_ITEMS || clipRows.length > MAX_ITEMS || Object.keys(storage).length > MAX_ITEMS) throw new Error('too many items');
  const images = new Map(shots.map(readShot));
  const sounds = new Map(clipRows.map(readClip));
  const read = entries.map(readEntry);
  if (read.some((e) => e.shot !== undefined && !images.has(e.shot))) throw new Error('a screenshot is missing');
  if (read.some((e) => e.clip !== undefined && !sounds.has(e.clip))) throw new Error('a clip is missing');
  for (const [k, v] of Object.entries(storage)) if (!ruleFor(k)?.ok(v)) throw new Error(`unexpected setting "${k.slice(0, 40)}"`);
  return { entries: read, shots: images, clips: sounds, storage };
}

/** storage.local, passed in so this file also loads outside the extension. */
export interface Storage {
  get(keys: null): Promise<Obj>;
  set(values: Obj): Promise<void>;
}

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve((r.result as string).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export async function makeBackup(storage: Storage): Promise<{ blob: Blob; entries: number }> {
  const db = await openNotebook();
  const tx = db.transaction(['entries', 'shots']);
  const [rows, ids, blobs] = await Promise.all([
    req(tx.objectStore('entries').getAll() as IDBRequest<NotebookEntry[]>),
    req(tx.objectStore('shots').getAllKeys()),
    req(tx.objectStore('shots').getAll() as IDBRequest<Blob[]>),
  ]);
  const images = new Map(ids.map((id, i) => [id as number, blobs[i]!]));
  const used = new Set<number>();
  const usedClips = new Set<number>();
  const entries = rows.map((row, n) => {
    const image = row.shot === undefined ? undefined : images.get(row.shot);
    const keep = image?.type === 'image/jpeg' && image.size <= MAX_SHOT_BYTES;
    if (keep) used.add(row.shot!);
    const sound = row.clip === undefined ? undefined : images.get(row.clip);
    const keepClip = sound?.type === 'audio/wav' && sound.size <= MAX_CLIP_BYTES;
    if (keepClip) usedClips.add(row.clip!);
    return readEntry(
      { ...row, title: row.title && cut(row.title), shot: keep ? row.shot : undefined, clip: keepClip ? row.clip : undefined, url: usable(row.url) },
      n,
    );
  });
  const shots = [];
  for (const id of used) shots.push({ id, type: 'image/jpeg', data: await base64(images.get(id)!) });
  const clips = [];
  for (const id of usedClips) clips.push({ id, type: 'audio/wav', data: await base64(images.get(id)!) });
  const mine: Obj = {};
  for (const [k, v] of Object.entries(await storage.get(null))) {
    const rule = ruleFor(k);
    if (!rule) continue;
    const value = rule.clean ? rule.clean(v as never) : v;
    // A backup that can't be restored is worse than none: say so now.
    if (!rule.ok(value)) throw new Error(`the stored "${k}" is not in the expected form`);
    mine[k] = value;
  }
  const blob = new Blob([JSON.stringify({ app: APP, version: VERSION, exportedAt: new Date().toISOString(), entries, shots, clips, storage: mine })], {
    type: 'application/json',
  });
  if (blob.size > MAX_FILE_BYTES || entries.length > MAX_ITEMS) throw new Error('the notebook is too large for one backup file');
  return { blob, entries: entries.length };
}

export function checkSize(bytes: number): void {
  if (bytes > MAX_FILE_BYTES) throw new Error('the file is too large');
}

const sighting = (e: NotebookEntry) => JSON.stringify([e.episode, e.word, e.kind ?? '', e.time]);

/** Adds the entries you don't have yet, with their screenshots, in one transaction. */
async function addMissing({ entries, shots, clips }: Backup): Promise<number> {
  const db = await openNotebook();
  const tx = db.transaction(['entries', 'shots'], 'readwrite');
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  const mine = (await req(tx.objectStore('entries').getAll())) as NotebookEntry[];
  const added = union(mine, entries, sighting).slice(mine.length);
  const newIds = new Map<number, number>();
  const newClips = new Map<number, number>();
  for (const { shot, clip, ...e } of added) {
    if (shot !== undefined && !newIds.has(shot)) newIds.set(shot, (await req(tx.objectStore('shots').add(shots.get(shot)!))) as number);
    if (clip !== undefined && !newClips.has(clip)) newClips.set(clip, (await req(tx.objectStore('shots').add(clips.get(clip)!))) as number);
    tx.objectStore('entries').add({ ...e, ...(shot !== undefined ? { shot: newIds.get(shot) } : {}), ...(clip !== undefined ? { clip: newClips.get(clip) } : {}) });
  }
  await done;
  return added.length;
}

/** Merges a checked backup into what you have. Restoring the same file again changes nothing. */
export async function restoreBackup(backup: Backup, storage: Storage): Promise<{ entries: number; settings: number }> {
  const entries = await addMissing(backup);
  const mine = await storage.get(null);
  const writes: Obj = {};
  for (const [k, theirs] of Object.entries(backup.storage)) {
    // An offset you already have keeps its own sync marks: theirs describe another offset.
    const mark = SYNC_MARKS.find((p) => k.startsWith(p));
    if (mark && mine[offsetKey(k.slice(mark.length))] !== undefined) continue;
    const rule = ruleFor(k)!;
    if (mine[k] === undefined) writes[k] = theirs;
    else if (rule.merge) {
      const merged = rule.merge(mine[k] as never, theirs as never);
      if (JSON.stringify(merged) !== JSON.stringify(mine[k])) writes[k] = merged;
    }
  }
  const settings = Object.keys(writes).length;
  // Background takes a changed offset of a synced file for your nudge unless a sync mark changes in
  // the same write. A synced: mark you already have doesn't change, so stamp syncAt:.
  for (const k of Object.keys(writes)) {
    if (!k.startsWith(offsetKey(''))) continue;
    const fileKey = k.slice(offsetKey('').length);
    if (mine[syncedKey(fileKey)] !== undefined) writes[syncAtKey(fileKey)] = Date.now();
  }
  if (settings) await storage.set(writes);
  return { entries, settings };
}
