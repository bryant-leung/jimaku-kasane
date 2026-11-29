/**
 * Subtitle-file picker: when Jimaku has several files for an episode, the best one loads
 * (signs/songs-only, other-language, batch and tiny files last; the file named with the episode
 * and the bigger one first), the popup lists the others to switch to, and your pick is
 * remembered for the episode. AniList and Jimaku are mocked (e2e/fixtures/apis.ts, `manyFiles`).
 *
 * Run: npm run test:e2e -- e2e/pr-59-subtitle-picker.spec.ts
 */
import { test as unit } from '@playwright/test';
import { HttpError, downloadSubs, rankFiles, resolveSubs, type Http, type JimakuFile } from '../extension/src/lib/autosubs';
import { episodeKey, parseEpisodeTitle } from '../extension/src/lib/episode';
import { showOffsetKey } from '../extension/src/lib/subs';
import {
  DOWNLOAD_URL,
  DOWNLOAD_URL_SIGNS,
  DOWNLOAD_URL_WEB,
  FAKE_KEY,
  fakeApi,
  mockApis,
  type FakeOptions,
} from './fixtures/apis';
import { PLAYER, SITE, expect, loadFile, openPopup, overlayIn, setJimakuKey, setLocal, setTime, test } from './fixtures/extension';

/** Http backed by the same fake APIs the browser tests use. */
function fakeHttp(opts: FakeOptions = {}): Http {
  const call = (url: string, init?: RequestInit) => {
    const res = fakeApi(url, { body: init?.body as string, headers: init?.headers as Record<string, string> }, opts);
    if (!res || res.status >= 400) throw new HttpError(res?.status ?? 0, url);
    return res;
  };
  return {
    json: async <T>(url: string, init?: RequestInit) => call(url, init).json as T,
    bytes: async (url: string, init?: RequestInit) => new Uint8Array(call(url, init).body!),
  };
}

const f = (name: string, size = 30_000): JimakuFile => ({ url: `https://jimaku.cc/x/${encodeURIComponent(name)}`, name, size });
const names = (files: JimakuFile[]) => files.map((x) => x.name);
const YOZAKURA = { title: 'Mission: Yozakura Family', episode: 44 };
/** The episode the /pahe page opens, as the extension reads it from the page title. */
const PAGE_KEY = episodeKey(parseEpisodeTitle('Mission: Yozakura Family Ep. 44 :: anime-site')!);
const WEB = 'S2 - 17 [WEBRip Netflix].srt';
const TV = 'S2 - 17.srt';
const SIGNS = 'S2 - 17 [Signs].ass';

unit.describe('ranking Jimaku files', () => {
  unit('signs/songs-only, other-language and batch files rank after real dialogue files', () => {
    const ranked = rankFiles([f('Show - 05 [Signs].ass'), f('Show - 05.en.srt'), f('Show 01-12.srt'), f('Show - 05.ass')], 5);
    expect(ranked[0]?.name).toBe('Show - 05.ass');
    expect(names(ranked.slice(1)).sort()).toEqual(['Show - 05 [Signs].ass', 'Show - 05.en.srt', 'Show 01-12.srt'].sort());
  });

  unit('a number in the show title is not a batch range', () => {
    expect(rankFiles([f('[Signs] Show - 12.srt'), f('Kaiju No. 8 - 12.ass')], 12)[0]?.name).toBe('Kaiju No. 8 - 12.ass');
  });

  unit('the file named with the episode comes first, then the bigger one', () => {
    const ranked = rankFiles([f('Show - 06.srt', 40_000), f('Show - 05 v1.srt', 20_000), f('Show - 05 v2.srt', 30_000)], 5);
    expect(names(ranked)).toEqual(['Show - 05 v2.srt', 'Show - 05 v1.srt', 'Show - 06.srt']);
  });

  unit('a file far smaller than the others of its format counts as a signs track', () => {
    expect(rankFiles([f('A - 05 WEB-DL.srt', 2_000), f('B - 05.srt', 40_000)], 5)[0]?.name).toBe('B - 05.srt');
  });

  unit('a big signs or other-language file does not make the dialogue file look tiny', () => {
    expect(rankFiles([f('Show - 05.ass', 60_000), f('Show - 05 [Signs].ass', 500_000)], 5)[0]?.name).toBe('Show - 05.ass');
    expect(rankFiles([f('Show - 05.srt', 20_000), f('Show - 05.en.srt', 90_000)], 5)[0]?.name).toBe('Show - 05.srt');
  });

  unit('the episode is read from the file name, not from numbers in the title or season', () => {
    expect(rankFiles([f('Kaiju No. 8 - 12.srt'), f('Kaiju No. 8 - 08.srt')], 8)[0]?.name).toBe('Kaiju No. 8 - 08.srt');
    expect(rankFiles([f('Show S2 - 03.srt', 40_000), f('Show S2 - 02.srt', 30_000)], 2)[0]?.name).toBe('Show S2 - 02.srt');
    expect(rankFiles([f('Show.S01E06.WEB-DL.srt'), f('Show.S01E05.WEB-DL.srt')], 5)[0]?.name).toBe('Show.S01E05.WEB-DL.srt');
  });

  unit('unreadable formats are left out', () => {
    expect(names(rankFiles([f('a.sup'), f('a.zip'), f('a.srt')]))).toEqual(['a.srt']);
  });

  unit('the lookup lists every usable file and loads the one you picked before', async () => {
    const best = await resolveSubs(fakeHttp({ manyFiles: true }), FAKE_KEY, YOZAKURA);
    expect(best.ok && best.fileName).toBe(WEB);
    expect(best.ok && names(best.files)).toEqual([WEB, TV, SIGNS]);
    expect(best.ok && best.fileUrl).toBe(DOWNLOAD_URL_WEB);

    const picked = await resolveSubs(fakeHttp({ manyFiles: true }), FAKE_KEY, YOZAKURA, undefined, DOWNLOAD_URL);
    expect(picked.ok && picked.fileName).toBe(TV);
    expect(picked.ok && picked.fileUrl).toBe(DOWNLOAD_URL);
  });

  unit('a failed download says why', async () => {
    const res = await downloadSubs(fakeHttp(), 'wrong-key', { url: DOWNLOAD_URL, name: TV, size: 9 });
    expect(res).toEqual({ ok: false, message: 'Jimaku rejected the API key.' });
    const ok = await downloadSubs(fakeHttp(), FAKE_KEY, { url: DOWNLOAD_URL, name: TV, size: 9 });
    expect(ok.ok && ok.cues.length).toBe(4);
  });
});

test.describe('choosing a Jimaku file', () => {
  const player = (page: import('@playwright/test').Page) => page.frameLocator(`iframe[src^="${PLAYER}"]`);
  const playerFrame = (page: import('@playwright/test').Page) => page.frame({ url: /player\.test/ })!;
  const readPicks = async (context: import('@playwright/test').BrowserContext) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    return sw.evaluate(async () => {
      const all = await (globalThis as unknown as { chrome: { storage: { local: { get(): Promise<Record<string, unknown>> } } } })
        .chrome.storage.local.get();
      return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('filePick:')));
    });
  };

  test('several files: the popup lists them best first and loads the one you choose', async ({ context, extensionId }) => {
    const requests = await mockApis(context, { manyFiles: true });
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    await expect.poll(() => requests.includes(DOWNLOAD_URL_WEB)).toBe(true);
    await setTime(playerFrame(page), 2);
    await expect(overlayIn(player(page))).toHaveText('ウェブ版です');

    const popup = await openPopup(context, extensionId, page);
    const select = popup.getByLabel(/^Jimaku file/);
    await expect(select).toHaveValue(DOWNLOAD_URL_WEB);
    await expect(select.getByRole('option')).toHaveText([WEB, TV, SIGNS]);
    expect(requests).not.toContain(DOWNLOAD_URL); // only the chosen file is downloaded

    await select.selectOption(DOWNLOAD_URL);
    await expect(popup.getByRole('status')).toHaveText(`Loaded ${TV} (4 cues)`);
    await expect(popup.getByText(/^Auto: Loaded S2 - 17\.srt from Jimaku/)).toBeVisible();
    await expect(select).toHaveValue(DOWNLOAD_URL);
    await setTime(playerFrame(page), 2);
    await expect(overlayIn(player(page))).toHaveText('はじめまして');
    expect(await readPicks(context)).toEqual({ [`filePick:${PAGE_KEY}`]: DOWNLOAD_URL });

    // Reloading the episode keeps your pick and downloads nothing again.
    await page.reload();
    await setTime(playerFrame(page), 2);
    await expect(overlayIn(player(page))).toHaveText('はじめまして');
    expect(requests.filter((u) => u === DOWNLOAD_URL)).toHaveLength(1);
    expect(requests.filter((u) => u === DOWNLOAD_URL_WEB)).toHaveLength(1);
  });

  test('the file you picked loads first the next time the episode is looked up', async ({ context, extensionId }) => {
    await setLocal(context, { [`filePick:${PAGE_KEY}`]: DOWNLOAD_URL });
    const requests = await mockApis(context, { manyFiles: true });
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    await expect.poll(() => requests.includes(DOWNLOAD_URL)).toBe(true);

    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByRole('status')).toHaveText(`Loaded ${TV} (4 cues)`);
    await expect(popup.getByLabel(/^Jimaku file/)).toHaveValue(DOWNLOAD_URL);
    expect(requests).not.toContain(DOWNLOAD_URL_WEB);
  });

  test('a file that fails to download keeps the current one and says why', async ({ context, extensionId }) => {
    const requests = await mockApis(context, { manyFiles: true, failDownload: DOWNLOAD_URL_SIGNS });
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    const select = popup.getByLabel(/^Jimaku file/);
    await expect(select).toHaveValue(DOWNLOAD_URL_WEB);

    await select.selectOption(DOWNLOAD_URL_SIGNS);
    await expect(popup.getByText(/^Auto: Couldn't load S2 - 17 \[Signs\]\.ass/)).toBeVisible();
    await expect.poll(() => requests.includes(DOWNLOAD_URL_SIGNS)).toBe(true);
    await expect(popup.getByRole('status')).toHaveText(`Loaded ${WEB} (2 cues)`);
    await expect(select).toHaveValue(DOWNLOAD_URL_WEB);
    expect(await readPicks(context)).toEqual({});
  });

  test('loading your own file while a picked file downloads keeps your file', async ({ context, extensionId }) => {
    const requests = await mockApis(context, { manyFiles: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await context.route(DOWNLOAD_URL, async (route) => {
      await gate; // hold the picked file's download until your own file is in
      await route.fallback();
    });
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    const select = popup.getByLabel(/^Jimaku file/);
    await expect(select).toHaveValue(DOWNLOAD_URL_WEB);

    await select.selectOption(DOWNLOAD_URL);
    await expect(select).toBeDisabled();
    await loadFile(popup, 'sample.ass');
    await expect(popup.getByRole('status')).toHaveText(/^Loaded sample\.ass/);
    await expect(select).toBeHidden(); // the Jimaku list no longer applies
    release();
    await expect(select).toBeEnabled(); // the pick has finished
    expect(requests).toContain(DOWNLOAD_URL);
    await expect(popup.getByRole('status')).toHaveText(/^Loaded sample\.ass/);
    await setTime(playerFrame(page), 2);
    await expect(overlayIn(player(page))).toHaveText('こんにちは');
    expect(await readPicks(context)).toEqual({});
  });

  test("a file you switch to starts from its own offset, not the show's", async ({ context, extensionId }) => {
    await mockApis(context, { manyFiles: true });
    await setJimakuKey(context, FAKE_KEY);
    await setLocal(context, { [showOffsetKey(213657)]: 3.6 });
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByText(/from Jimaku \(offset \+3\.6s from your last episode\)$/)).toBeVisible();
    await expect(popup.getByLabel('Subtitle offset')).toHaveText('+3.6s');

    await popup.getByLabel(/^Jimaku file/).selectOption(DOWNLOAD_URL);
    await expect(popup.getByText(/^Auto: Loaded S2 - 17\.srt from Jimaku$/)).toBeVisible();
    await expect(popup.getByLabel('Subtitle offset')).toHaveText('+0.0s');
  });

  test('one file: no file list in the popup', async ({ context, extensionId }) => {
    await mockApis(context);
    await setJimakuKey(context, FAKE_KEY);
    const page = await context.newPage();
    await page.goto(`${SITE}/pahe`);
    const popup = await openPopup(context, extensionId, page);
    await expect(popup.getByText(/^Auto: Loaded .* ep 17 from Jimaku$/)).toBeVisible();
    await expect(popup.getByLabel(/^Jimaku file/)).toBeHidden();
  });
});
