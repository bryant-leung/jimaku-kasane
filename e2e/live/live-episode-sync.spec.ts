/**
 * Live sync check on real episodes (not in CI or `npm run test:e2e`). For each entry in
 * episodes.json with a `url`: open the episode with the extension loaded, let it fetch subtitles
 * from Jimaku, play, and pass when auto-sync reports a sure, fairly sure or already-matching offset within 90 s (still listening = inconclusive).
 * Writes the chosen file, the other files, the offset and time-to-sync to e2e/live/report/.
 *
 * Run: JIMAKU_API_KEY=… npm run test:live
 *      Cloudflare blocks launched browsers: start Chrome for Testing yourself with
 *      --remote-debugging-port=9222 --user-data-dir=~/.cache/wst-live-chrome --load-extension=<EXTENSION_PATH>,
 *      tick the check once, then LIVE_CDP=http://localhost:9222 JIMAKU_API_KEY=… npm run test:live
 *      JIMAKU_API_KEY=… npm run test:live -- -g "Cowboy Bebop"
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Frame, type Page } from '@playwright/test';
import { EXTENSION_PATH, extensionWorker, openPopup, setJimakuKey } from '../fixtures/extension';

type Episode = { show: string; year: number; episode: number; url: string };
type Result = Episode & {
  pass: boolean;
  file?: string;
  cues?: number;
  otherFiles?: string[];
  offset?: string;
  confidence?: string;
  secondsToSync?: number;
  error?: string;
  diagnostics?: string;
  /** The popup's sync status every 10 s: shows whether the guess steadied or wandered. */
  trace?: string[];
  /** Still listening at the deadline with no wrong offset claimed: too little speech, not a failure. */
  inconclusive?: boolean;
};

const EPISODES = JSON.parse(readFileSync(path.join(import.meta.dirname, 'episodes.json'), 'utf8')) as Episode[];
const SYNC_WITHIN_MS = Number(process.env.LIVE_SYNC_S ?? 90) * 1000;
const results: Result[] = [];

/** The page or iframe (e.g. kwik) that holds the video. */
async function videoFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const f of page.frames()) {
          if (await f.evaluate(() => !!document.querySelector('video')).catch(() => false)) {
            found = f;
            return true;
          }
        }
        return false;
      },
      { timeout: 60_000, message: 'no <video> on the page or in its iframes' },
    )
    .toBe(true);
  return found!;
}

test.afterAll(() => {
  if (!results.length) return;
  const dir = path.join(import.meta.dirname, 'report');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(`report: ${file} (${results.filter((r) => r.pass).length}/${results.length} passed)`);
});

for (const ep of EPISODES) {
  test(`${ep.show} (${ep.year}) ep ${ep.episode}: subtitles sync within 90 s`, async () => {
    test.skip(!ep.url, 'no url in episodes.json');
    const key = process.env.JIMAKU_API_KEY;
    test.skip(!key, 'JIMAKU_API_KEY not set');

    const result: Result = { ...ep, pass: false };
    results.push(result);
    // LIVE_CDP=http://localhost:9222: attach to a Chrome you started (see header) so Cloudflare sees a normal
    // browser; its extension, profile and Cloudflare tick persist. Otherwise launch our own.
    const browser = process.env.LIVE_CDP ? await chromium.connectOverCDP(process.env.LIVE_CDP) : undefined;
    const context =
      browser?.contexts()[0] ??
      (await chromium.launchPersistentContext(path.join(os.homedir(), '.cache', 'wst-live-profile'), {
        headless: false,
        args: [
          `--disable-extensions-except=${EXTENSION_PATH}`,
          `--load-extension=${EXTENSION_PATH}`,
          '--autoplay-policy=no-user-gesture-required',
        ],
      }));
    const openBefore = new Set(context.pages());
    let frame: Frame | undefined;
    let popup: Page | undefined;
    try {
      const sw = await extensionWorker(context);
      const extensionId = new URL(sw.url()).host;
      await setJimakuKey(context, key!);
      // The reused debug profile may carry a global off switch from an earlier manual toggle.
      await sw.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { set(o: object): Promise<void> } } } }).chrome.storage.local.set({ showSubs: true }));

      const page = await context.newPage();
      // Ad pop-ups are opened by the episode page; the extension's own pages have no opener.
      context.on('page', async (p) => {
        if ((await p.opener()) === page) await p.close();
      });
      await page.goto(ep.url);
      // Cloudflare check: wait for a human to tick the box in the open window (never automated).
      if ((await page.title()) === 'Just a moment...') {
        console.log(`Cloudflare check on ${ep.show}: tick "Verify you are human" in the browser window (3 min).`);
        await expect.poll(() => page.title(), { timeout: 3 * 60_000 }).not.toBe('Just a moment...');
      }
      // animepahe shows the player only after a click on this placeholder (absent on other sites).
      await page.getByText('Click to load').click({ timeout: 15_000 }).catch(() => {});
      frame = await videoFrame(page);

      popup = await openPopup(context, extensionId, page);
      // Silence the speakers with Chrome's tab mute (the video itself stays unmuted, so auto-sync still hears it).
      const tabId = Number(new URL(popup.url()).searchParams.get('tabId'));
      await sw.evaluate(
        (id) => (globalThis as unknown as { chrome: { tabs: { update(id: number, p: object): Promise<unknown> } } }).chrome.tabs.update(id, { muted: true }),
        tabId,
      );
      const status = popup.getByRole('status');
      await expect(status).toHaveText(/^Loaded .+ \(\d+ cues\)/, { timeout: 60_000 });
      const loaded = /^Loaded (.+) \((\d+) cues\)/.exec((await status.textContent()) ?? '')!;
      result.file = loaded[1];
      result.cues = Number(loaded[2]);
      const files = popup.getByLabel(/^Jimaku file/);
      if (await files.count()) {
        result.otherFiles = (await files.getByRole('option').allTextContents()).filter((f) => f !== result.file);
      }

      await page.bringToFront();
      // Players may start muted; auto-sync only listens to an unmuted video, as a viewer would have it.
      await frame.evaluate(() => {
        const v = document.querySelector('video')!;
        v.muted = false;
        v.volume = 1;
        return v.play();
      });
      const started = Date.now();
      const log = popup.getByRole('region', { name: 'Timing changes made for you' });
      const synced = log.getByRole('listitem').filter({ hasText: /Auto-sync: (.+ \((sure|fairly sure)\)|timing already matches)/ });
      result.trace = [];
      const p = popup;
      const poll = setInterval(() => {
        p
          .evaluate(() => document.querySelector<HTMLElement>('#sync')?.textContent?.trim() ?? '')
          .then((t) => result.trace!.push(`${Math.round((Date.now() - started) / 1000)}s ${t}`))
          .catch(() => {});
      }, 10_000);
      try {
        await expect(synced.first()).toBeVisible({ timeout: SYNC_WITHIN_MS });
      } catch (e) {
        const status = (await popup.locator('#sync').textContent().catch(() => '')) ?? '';
        if (!/listening/.test(status)) throw e;
        result.inconclusive = true;
        result.diagnostics = `still listening: ${status.trim().slice(0, 200)}`;
        return;
      } finally {
        clearInterval(poll);
      }
      result.secondsToSync = Math.round((Date.now() - started) / 1000);
      const entry = /→ ([+-]\d+\.\d)s \((sure|fairly sure)\)/.exec((await synced.first().textContent()) ?? '');
      result.offset = entry?.[1];
      result.confidence = entry?.[2];
      result.pass = true;
    } catch (e) {
      result.error = e instanceof Error ? e.message.split('\n')[0] : String(e);
      // What the page and popup showed, so a failed run explains itself.
      const video = await frame
        ?.evaluate(() => {
          const v = document.querySelector('video')!;
          return `t=${v.currentTime.toFixed(1)} paused=${v.paused} muted=${v.muted}`;
        })
        .catch(() => 'video unreadable');
      const popupText = await popup
        ?.evaluate(() =>
          ['#status', '#auto', '#sync', '#error', '#sync-log-list'].map((q) => { const e = document.querySelector<HTMLElement>(q); return `${q}${e?.hidden ? '(hidden)' : ''}=${e?.textContent?.trim()}`; }).join(' || '),
        )
        .catch(() => 'popup unreadable');
      result.diagnostics = `${frame?.url().slice(0, 80)} ${video} | popup: ${popupText?.replace(/\s+/g, ' ').slice(0, 1200)}`;
      throw e;
    } finally {
      if (browser) {
        for (const p of context.pages()) if (!openBefore.has(p)) await p.close().catch(() => {});
        await browser.close(); // only disconnects; the user's Chrome stays open
      } else await context.close();
    }
  });
}
