import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext } from '@playwright/test';

/**
 * Fake AniList + Jimaku shaped like the real "Mission: Yozakura Family" data:
 * S1 27 eps → S2 12 eps → S2 Part 2 (airing). Sites number it 44, AniList says Part 2 ep 5,
 * the Jimaku uploader says "S2 - 17".
 */
const media = (id: number, episodes: number | null, english: string, prequel?: number, sequel?: number) => ({
  id,
  episodes,
  format: 'TV',
  title: { romaji: english, english },
  relations: {
    edges: [
      ...(prequel ? [{ relationType: 'PREQUEL', node: { id: prequel, type: 'ANIME', format: 'TV' } }] : []),
      ...(sequel ? [{ relationType: 'SEQUEL', node: { id: sequel, type: 'ANIME', format: 'TV' } }] : []),
      { relationType: 'ADAPTATION', node: { id: 1, type: 'MANGA', format: 'MANGA' } },
    ],
  },
});
const MEDIA: Record<number, ReturnType<typeof media>> = {
  158898: media(158898, 27, 'Mission: Yozakura Family', undefined, 182578),
  182578: media(182578, 12, 'Mission: Yozakura Family Season 2', 158898, 213657),
  213657: media(213657, null, 'Mission: Yozakura Family Season 2 Part 2', 182578),
};

export const FAKE_KEY = 'test-jimaku-key';
export const DOWNLOAD_URL = 'https://jimaku.cc/entry/12748/download/S2%20-%2017.srt';
export const DOWNLOAD_URL_18 = 'https://jimaku.cc/entry/12748/download/S2%20-%2018.ass';
/** With `manyFiles`: a streaming rip of ep 17 (ranked first) and a signs-only track (ranked last). */
export const DOWNLOAD_URL_WEB = 'https://jimaku.cc/entry/12748/download/S2%20-%2017%20%5BWEBRip%20Netflix%5D.srt';
export const DOWNLOAD_URL_SIGNS = 'https://jimaku.cc/entry/12748/download/S2%20-%2017%20%5BSigns%5D.ass';
const WEB_SRT = '1\n00:00:01,000 --> 00:00:03,000\nウェブ版です\n\n2\n00:00:04,000 --> 00:00:06,000\nこちらも\n';

export interface FakeOptions {
  /** Jimaku has no file for the episode yet. */
  noFiles?: boolean;
  /** Jimaku has ep 18 but not yet ep 17 (this week's release). */
  noEp17?: boolean;
  /** Hold the subtitle download this long (ms), to test navigation mid-lookup. */
  downloadDelayMs?: number;
  /** Ep 17 has three usable files (TV .srt, signs .ass, streaming .srt), listed out of rank order. */
  manyFiles?: boolean;
  /** This download URL answers HTTP 500. */
  failDownload?: string;
}

/** Answers one request like the real APIs would. `null` = unknown URL. */
export function fakeApi(
  url: string,
  init: { body?: string; headers?: Record<string, string> },
  opts: FakeOptions = {},
): { status: number; json?: unknown; body?: Buffer } | null {
  if (url.startsWith('https://graphql.anilist.co')) {
    const { query, variables } = JSON.parse(init.body ?? '{}') as { query: string; variables: { s?: string; id?: number } };
    if (query.includes('Page')) {
      const found = /yozakura/i.test(variables.s ?? '') ? [MEDIA[158898]] : [];
      return { status: 200, json: { data: { Page: { media: found } } } };
    }
    return { status: 200, json: { data: { Media: MEDIA[variables.id ?? 0] ?? null } } };
  }
  if (url.startsWith('https://jimaku.cc/')) {
    if (init.headers?.Authorization !== FAKE_KEY && init.headers?.authorization !== FAKE_KEY) {
      return { status: 401, json: { error: 'unauthenticated', code: 401 } };
    }
    const u = new URL(url);
    if (u.pathname === '/api/entries/search') {
      const hit = u.searchParams.get('anilist_id') === '213657';
      return { status: 200, json: hit ? [{ id: 12748, name: 'Yozakura-san Chi no Daisakusen 2nd Season Part 2' }] : [] };
    }
    if (u.pathname === '/api/entries/12748/files') {
      if (!opts.noFiles && u.searchParams.get('episode') === '18') {
        return { status: 200, json: [{ url: DOWNLOAD_URL_18, name: 'S2 - 18.ass', size: 9 }] };
      }
      if (opts.noFiles || opts.noEp17 || u.searchParams.get('episode') !== '17') return { status: 200, json: [] };
      if (opts.manyFiles) {
        return {
          status: 200,
          json: [
            { url: `${DOWNLOAD_URL.replace('.srt', '.sup')}`, name: 'S2 - 17.sup', size: 900_000 },
            { url: DOWNLOAD_URL, name: 'S2 - 17.srt', size: 40_000 },
            { url: DOWNLOAD_URL_SIGNS, name: 'S2 - 17 [Signs].ass', size: 2_000 },
            { url: DOWNLOAD_URL_WEB, name: 'S2 - 17 [WEBRip Netflix].srt', size: 41_000 },
          ],
        };
      }
      return {
        status: 200,
        json: [
          { url: `${DOWNLOAD_URL.replace('.srt', '.sup')}`, name: 'S2 - 17.sup', size: 9 },
          { url: DOWNLOAD_URL, name: 'S2 - 17.srt', size: 9 },
        ],
      };
    }
    if (url === opts.failDownload) return { status: 500, json: { error: 'server error', code: 500 } };
    if (url === DOWNLOAD_URL_WEB) return { status: 200, body: Buffer.from(WEB_SRT) };
    if (url === DOWNLOAD_URL_18 || url === DOWNLOAD_URL_SIGNS) {
      return { status: 200, body: readFileSync(path.join(import.meta.dirname, 'sample.ass')) };
    }
    if (url === DOWNLOAD_URL) {
      return { status: 200, body: readFileSync(path.join(import.meta.dirname, 'sample.srt')) };
    }
    return { status: 200, json: [] };
  }
  return null;
}

/** Routes AniList + Jimaku for the extension's service worker. Returns the URLs requested. */
export async function mockApis(context: BrowserContext, opts: FakeOptions = {}): Promise<string[]> {
  const seen: string[] = [];
  for (const pattern of ['https://graphql.anilist.co/**', 'https://jimaku.cc/**']) {
    await context.route(pattern, async (route) => {
      const req = route.request();
      seen.push(req.url());
      if (req.url() === DOWNLOAD_URL && opts.downloadDelayMs) await new Promise((r) => setTimeout(r, opts.downloadDelayMs));
      const res = fakeApi(req.url(), { body: req.postData() ?? undefined, headers: await req.allHeaders() }, opts);
      if (!res) return route.abort();
      return route.fulfill({
        status: res.status,
        contentType: res.body ? 'application/x-subrip' : 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: res.body ?? JSON.stringify(res.json),
      });
    });
  }
  return seen;
}
