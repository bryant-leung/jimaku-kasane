import type { Cue } from './cue';
import type { EpisodeInfo } from './episode';
import { parseSubtitleFile } from './parse';

export const ANILIST_URL = 'https://graphql.anilist.co';
export const JIMAKU_API = 'https://jimaku.cc/api';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

/** Network seam so the logic can be tested without a browser. */
export interface Http {
  json<T>(url: string, init?: RequestInit): Promise<T>;
  bytes(url: string, init?: RequestInit): Promise<Uint8Array>;
}

export const fetchHttp: Http = {
  async json<T>(url: string, init?: RequestInit) {
    const res = await fetch(url, init);
    if (!res.ok) throw new HttpError(res.status, url);
    return (await res.json()) as T;
  },
  async bytes(url: string, init?: RequestInit) {
    const res = await fetch(url, init);
    if (!res.ok) throw new HttpError(res.status, url);
    return new Uint8Array(await res.arrayBuffer());
  },
};

// --- AniList: find the show and every season in its franchise ---

export interface Season {
  id: number;
  episodes: number | null; // null while airing
  title: string;
}

interface AniMedia {
  id: number;
  episodes: number | null;
  format: string | null;
  title: { romaji: string | null; english: string | null };
  relations: { edges: { relationType: string; node: { id: number; type: string; format: string | null } }[] };
}

const SEASON_FORMATS = new Set(['TV', 'TV_SHORT', 'ONA']);
const FIELDS = 'id episodes format title{romaji english} relations{edges{relationType node{id type format}}}';
const MAX_SEASONS = 12;

async function anilist<T>(http: Http, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await http.json<{ data: T }>(ANILIST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return res.data;
}

const toSeason = (m: AniMedia): Season => ({
  id: m.id,
  episodes: m.episodes,
  title: m.title.english ?? m.title.romaji ?? String(m.id),
});

export interface Franchise {
  matched: Season;
  /** In airing order. */
  seasons: Season[];
}

/** Searches AniList and walks PREQUEL/SEQUEL links to list the seasons in order. */
export async function findFranchise(http: Http, title: string): Promise<Franchise | null> {
  const found = await anilist<{ Page: { media: AniMedia[] } }>(
    http,
    `query($s:String){Page(perPage:5){media(search:$s,type:ANIME){${FIELDS}}}}`,
    { s: title },
  );
  // A spin-off ONA can outrank the series ("Frieren: Beyond Journey's End"), so prefer a TV hit.
  const hit = found.Page.media.find((m) => m.format === 'TV') ?? found.Page.media[0];
  if (!hit) return null;

  const cache = new Map<number, AniMedia>([[hit.id, hit]]);
  const get = async (id: number) => {
    const known = cache.get(id);
    if (known) return known;
    const m = (await anilist<{ Media: AniMedia }>(http, `query($id:Int){Media(id:$id){${FIELDS}}}`, { id })).Media;
    cache.set(id, m);
    return m;
  };
  const linked = (m: AniMedia, rel: 'PREQUEL' | 'SEQUEL') =>
    m.relations.edges.find(
      (e) => e.relationType === rel && e.node.type === 'ANIME' && SEASON_FORMATS.has(e.node.format ?? ''),
    )?.node.id;

  let first = hit;
  const seen = new Set([hit.id]);
  for (let id = linked(first, 'PREQUEL'); id && !seen.has(id) && seen.size < MAX_SEASONS; id = linked(first, 'PREQUEL')) {
    seen.add(id);
    first = await get(id);
  }
  const chain = [first];
  const inChain = new Set([first.id]);
  for (let id = linked(first, 'SEQUEL'); id && !inChain.has(id) && chain.length < MAX_SEASONS; ) {
    const next = await get(id);
    chain.push(next);
    inChain.add(id);
    id = linked(next, 'SEQUEL');
  }
  const seasons = inChain.has(hit.id) ? chain.map(toSeason) : [toSeason(hit)];
  return { matched: toSeason(hit), seasons };
}

export interface Candidate {
  anilistId: number;
  episode: number;
}

/**
 * Sites number episodes per season or from the very first episode; uploaders sometimes number a
 * multi-part season continuously ("S2 - 17" for part 2 ep 5). Returns the plausible
 * (season, episode) pairs, most likely first.
 */
export function episodeCandidates(f: Franchise, n: number): Candidate[] {
  const out: Candidate[] = [];
  const add = (anilistId: number, episode: number) => {
    if (episode >= 1 && !out.some((c) => c.anilistId === anilistId && c.episode === episode)) {
      out.push({ anilistId, episode });
    }
  };
  if (f.matched.episodes === null || n <= f.matched.episodes) add(f.matched.id, n);

  // Episodes before each season, while all earlier seasons have a known length.
  const before: (number | null)[] = [];
  let total: number | null = 0;
  for (const s of f.seasons) {
    before.push(total);
    total = total === null || s.episodes === null ? null : total + s.episodes;
  }
  const idx = f.seasons.findIndex((s, i) => {
    const start = before[i];
    return start != null && n > start && (s.episodes === null || n <= start + s.episodes);
  });
  if (idx >= 0) {
    const season = f.seasons[idx]!;
    for (let j = idx; j >= 0; j--) add(season.id, n - before[j]!);
  }
  return out;
}

// --- Jimaku: find and download the subtitle file ---

interface JimakuEntry {
  id: number;
  name: string;
}
export interface JimakuFile {
  url: string;
  name: string;
  size: number;
}

/** Streaming rips share timing with what sites play; TV broadcast rips are often offset. */
const STREAMING_SOURCE = /web[-_. ]?(?:rip|dl)|netflix|amazon|\bamzn\b|disney|crunchyroll|\bcr\b|hulu|abema|u-?next/i;

const SIGNS_ONLY = /\b(?:signs?|songs?|forced|karaoke|kfx)\b/i;
const FULL_DIALOGUE = /\b(?:full|dialog(?:ue)?)\b/i;
const OTHER_LANG_END = /[._ \-[(](?:en|eng|english|zh|chs|cht|chi|ko|kor)[\])]?\.(?:srt|ass|ssa)$/i;
const OTHER_LANG_TAG = /[[(](?:en|eng|english|chs|cht|chi|kor)[\])]/i;
// Japanese + another language in one file (JP&CHS, ja+zh, 简日, 日英, bilingual): the learner wants Japanese only.
const LANG = '(?:jp|jpn|ja|jap)';
const OTHER = '(?:zh|chs|cht|chi|cn|en|eng|ko|kor)';
const BILINGUAL = new RegExp(
  `bilingual|dual[-_. ]?(?:sub|lang)|[双雙]语|[簡简繁][日中]|中日|日英|英日|日[韓韩]|[韓韩]日|日中(?=[字双雙])|(?<![a-z])${LANG}\\s*[&+_/,-]\\s*${OTHER}(?![a-z])|(?<![a-z])${OTHER}\\s*[&+_/,-]\\s*${LANG}(?![a-z])`,
  'i',
);
const RANGE = /(?<![\dA-Za-z.])(\d+)(?:-|\s*[~～]\s*)(\d+)(?![\dA-Za-z])/g;

const fileFormat = (name: string) => (/\.srt$/i.test(name) ? 0 : /\.(ass|ssa)$/i.test(name) ? 1 : 9);

/** A name like "Show 01-12.srt" covers many episodes, so its timing can't match one. */
const isBatch = (name: string) => [...name.matchAll(RANGE)].some((m) => Number(m[2]) > Number(m[1]));

/** The episode a file name states outright: "第79話" (the broadcast number, so it wins over "S06E01"), "S01E05" or "EP05". */
function taggedEpisode(name: string): number | undefined {
  const base = name.replace(/\.(?:srt|ass|ssa)$/i, '');
  const tagged = /第(\d{1,4})[話话回]/.exec(base) ?? /(?:\bS\d{1,2}E|\bEP?)(\d{1,4})(?!\d)/i.exec(base);
  return tagged ? Number(tagged[1]) : undefined;
}

/**
 * The episode a file name gives: a stated one, else the last number outside brackets that isn't
 * part of a word like "S2", "1080p" or "x264" ("Kaiju No. 8 - 12" is episode 12).
 */
function fileEpisode(name: string): number | undefined {
  const stated = taggedEpisode(name);
  if (stated !== undefined) return stated;
  const base = name.replace(/\.(?:srt|ass|ssa)$/i, '');
  const outside = base.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ');
  const last = [...outside.matchAll(/(?<![\dA-Za-z])(\d{1,4})(?:v\d)?(?![\dA-Za-z])/g)].at(-1);
  return last ? Number(last[1]) : undefined;
}

/** Signs/songs-only, another language (or Japanese mixed with it) or a whole-batch file: unlikely to be the dialogue we want. */
function suspectName(name: string): boolean {
  if (SIGNS_ONLY.test(name) && !FULL_DIALOGUE.test(name)) return true;
  return OTHER_LANG_END.test(name) || OTHER_LANG_TAG.test(name) || BILINGUAL.test(name) || isBatch(name);
}

/**
 * Text subtitles only (.sup/.zip can't be parsed), best first: not suspect, then naming the
 * episode, then streaming sources, .srt before .ass, and larger files.
 */
export function rankFiles(files: JimakuFile[], episode?: number): JimakuFile[] {
  const kept = files.filter((f) => fileFormat(f.name) < 9);
  // "Tiny" is measured against dialogue files only: a heavily typeset signs track is often the biggest.
  const largest = [0, 0];
  for (const f of kept.filter((x) => !suspectName(x.name))) {
    largest[fileFormat(f.name)] = Math.max(largest[fileFormat(f.name)]!, f.size);
  }
  const useEpisode = episode !== undefined && kept.some((f) => fileEpisode(f.name) === episode);

  const key = (f: JimakuFile) => {
    const format = fileFormat(f.name);
    const tiny = f.size > 0 && f.size < largest[format]! * 0.25;
    const suspect = tiny || suspectName(f.name) ? 1 : 0;
    const noEpisode = useEpisode && fileEpisode(f.name) !== episode ? 1 : 0;
    return [suspect, noEpisode, format + (STREAMING_SOURCE.test(f.name) ? 0 : 2)] as const;
  };
  return kept
    .map((f) => ({ f, k: key(f) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || b.f.size - a.f.size)
    .map((x) => x.f);
}

export function pickFile(files: JimakuFile[], episode?: number): JimakuFile | null {
  return rankFiles(files, episode)[0] ?? null;
}

export async function findJimakuFile(
  http: Http,
  apiKey: string,
  candidates: Candidate[],
  prefer?: string,
): Promise<{ file: JimakuFile; files: JimakuFile[]; entry: JimakuEntry; candidate: Candidate } | null> {
  const headers = { Authorization: apiKey };
  const entries = new Map<number, JimakuEntry[]>();
  for (const candidate of candidates) {
    let list = entries.get(candidate.anilistId);
    if (!list) {
      list = await http.json<JimakuEntry[]>(
        `${JIMAKU_API}/entries/search?anime=true&anilist_id=${candidate.anilistId}`,
        { headers },
      );
      entries.set(candidate.anilistId, list);
    }
    for (const entry of list) {
      const files = await http.json<JimakuFile[]>(
        `${JIMAKU_API}/entries/${entry.id}/files?episode=${candidate.episode}`,
        { headers },
      );
      // Jimaku's episode filter reads "S06E01"; a file that also says 第79話 is another episode. Only a
      // stated number drops a file: a guessed one (a year, "Part 2", "H.264") just ranks it lower.
      const ranked = rankFiles(files, candidate.episode).filter((f) => {
        const n = taggedEpisode(f.name);
        return n === undefined || n === candidate.episode;
      });
      const file = ranked.find((f) => f.url === prefer) ?? ranked[0];
      if (file) return { file, files: ranked, entry, candidate };
    }
  }
  return null;
}

// --- The whole lookup ---

/** Shared wording for the HTTP failures users can act on; null for anything else. */
function httpFailure(e: unknown): string | null {
  const status = e instanceof HttpError ? e.status : 0;
  if (status === 401) return 'Jimaku rejected the API key.';
  if (status === 429) return 'Rate limited by AniList/Jimaku; try again in a minute.';
  return null;
}

/** Downloads and parses one Jimaku file; never throws. */
export async function downloadSubs(
  http: Http,
  apiKey: string,
  file: JimakuFile,
): Promise<{ ok: true; cues: Cue[] } | { ok: false; message: string }> {
  try {
    const bytes = await http.bytes(file.url, { headers: { Authorization: apiKey } });
    const parsed = parseSubtitleFile(file.name, bytes);
    if (!parsed.ok) return { ok: false, message: parsed.error };
    return { ok: true, cues: parsed.cues };
  } catch (e) {
    const message =
      httpFailure(e) ?? `Download failed for ${file.name} (${e instanceof Error ? e.message : String(e)}).`;
    return { ok: false, message };
  }
}

export type AutoResult =
  | {
      ok: true;
      fileName: string;
      cues: Cue[];
      show: string;
      anilistId: number;
      /** Usable files for this episode, best first. */
      files: JimakuFile[];
      /** URL of the file that was loaded. */
      fileUrl: string;
    }
  | { ok: false; state: 'no-key' | 'not-found' | 'error'; message: string; anilistId?: number; noFile?: boolean; httpStatus?: number };

export async function resolveSubs(
  http: Http,
  apiKey: string | undefined,
  info: EpisodeInfo,
  franchiseCache?: { get(title: string): Promise<Franchise | null>; set(title: string, f: Franchise): Promise<void> },
  prefer?: string,
): Promise<AutoResult> {
  if (!apiKey) return { ok: false, state: 'no-key', message: 'Add your Jimaku API key in Settings.' };
  const label = `${info.title} ep ${info.episode}`;
  try {
    let franchise = (await franchiseCache?.get(info.title)) ?? null;
    if (!franchise) {
      franchise = await findFranchise(http, info.title);
      if (franchise) await franchiseCache?.set(info.title, franchise);
    }
    if (!franchise) return { ok: false, state: 'not-found', message: `“${info.title}” not found on AniList.` };

    const hit = await findJimakuFile(http, apiKey, episodeCandidates(franchise, info.episode), prefer);
    if (!hit) {
      // Season the episode most likely belongs to: the live transcription's glossary comes from it.
      const anilistId = episodeCandidates(franchise, info.episode)[0]?.anilistId ?? franchise.matched.id;
      return { ok: false, state: 'not-found', message: `No Japanese subtitles on Jimaku for ${label} yet.`, anilistId, noFile: true };
    }

    const bytes = await http.bytes(hit.file.url, { headers: { Authorization: apiKey } });
    const parsed = parseSubtitleFile(hit.file.name, bytes);
    if (!parsed.ok) return { ok: false, state: 'error', message: parsed.error };
    const season = franchise.seasons.find((s) => s.id === hit.candidate.anilistId)?.title ?? hit.entry.name;
    return {
      ok: true,
      fileName: hit.file.name,
      cues: parsed.cues,
      show: `${season} ep ${hit.candidate.episode}`,
      anilistId: hit.candidate.anilistId,
      files: hit.files,
      fileUrl: hit.file.url,
    };
  } catch (e) {
    const message = httpFailure(e) ?? `Lookup failed for ${label} (${e instanceof Error ? e.message : String(e)}).`;
    return { ok: false, state: 'error', message, httpStatus: e instanceof HttpError ? e.status : undefined };
  }
}
