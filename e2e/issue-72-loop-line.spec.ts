/**
 * Loop the current line: L repeats the line being shown (or the last one) until L is pressed again,
 * you seek well outside it, the subtitles or the video change, or the extension is switched off.
 * Not for live Whisper lines.
 *
 * Run: npm run test:e2e -- e2e/issue-72-loop-line.spec.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Frame, Page } from '@playwright/test';
import { FAKE_KEY, mockApis } from './fixtures/apis';
import {
  FIXTURES, PLAYER, SITE, expect, extensionWorker, loadFile, openPopup, overlayIn, setJimakuKey, setLocal, test,
} from './fixtures/extension';

const meta = JSON.parse(readFileSync(path.join(FIXTURES, 'speech-music.json'), 'utf8')) as {
  speech: { start: number; end: number }[];
};
const ts = (s: number) => {
  const ms = Math.round(Math.max(0, s) * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `00:${p(Math.floor(ms / 60000))}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const srt = (word: string) =>
  meta.speech.map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${word}${i + 1}\n`).join('\n');
const file = (name: string, word = '台詞') => ({ name, mimeType: 'application/x-subrip', buffer: Buffer.from(srt(word)) });
const LINE2 = meta.speech[1]!; // 5.64–7.74 s

const time = (where: Page | Frame) => () => where.evaluate(() => document.querySelector('video')!.currentTime);
const paused = (where: Page | Frame) => where.evaluate(() => document.querySelector('video')!.paused);

async function playTo(where: Page | Frame, t: number): Promise<void> {
  await where.evaluate(() => void document.querySelector('video')!.play());
  await expect.poll(time(where), { timeout: 20_000 }).toBeGreaterThan(t);
}

/** Records where every seek of the video lands. */
const recordSeeks = (where: Page | Frame) =>
  where.evaluate(() => {
    const w = window as unknown as { seeks: number[] };
    w.seeks = [];
    const v = document.querySelector('video')!;
    v.addEventListener('seeked', () => w.seeks.push(v.currentTime));
  });
const seeks = (where: Page | Frame) => () => where.evaluate(() => (window as unknown as { seeks: number[] }).seeks);

/** Waits for three jumps (wraps, or L and two wraps), all to just before the line's start. */
async function expectLooping(where: Page | Frame, offset = 0): Promise<void> {
  await expect.poll(async () => (await seeks(where)()).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  for (const t of await seeks(where)()) {
    expect(t).toBeGreaterThan(LINE2.start + offset - 0.4);
    expect(t).toBeLessThan(LINE2.start + offset + 0.1);
  }
  expect(await time(where)()).toBeLessThan(LINE2.end + offset + 0.4);
}

const runsPast = (where: Page | Frame, t: number) =>
  expect.poll(time(where), { timeout: 20_000 }).toBeGreaterThan(t);

/** Subtitles loaded on /talk, then L pressed inside line 2. */
async function looping(context: BrowserContext, extensionId: string, url = `${SITE}/talk`) {
  const page = await context.newPage();
  await page.goto(url);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, file('lines.srt'));
  await page.bringToFront();
  await playTo(page, LINE2.start + 0.8);
  await recordSeeks(page);
  await page.keyboard.press('l');
  await expect(page.getByText('Looping line')).toBeVisible();
  return { page, popup };
}

test.describe('loop line', () => {
  test('L loops the line being shown; L again stops it', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await expectLooping(page);
    await page.keyboard.press('l');
    await expect(page.getByText('Loop off')).toBeVisible();
    await runsPast(page, LINE2.end + 0.7);
  });

  test('between lines, L loops the last one, even from a paused video', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('lines.srt'));
    await page.bringToFront();
    await playTo(page, 0.2);
    // Placed, not played to: a late poll could run into line 3.
    await page.evaluate((t) => {
      const v = document.querySelector('video')!;
      v.pause();
      v.addEventListener('seeked', () => (v.dataset['placed'] = '1'), { once: true });
      v.currentTime = t;
    }, LINE2.end + 0.4);
    await expect(page.locator('video')).toHaveAttribute('data-placed', '1');
    await recordSeeks(page);
    await page.keyboard.press('l');
    await expectLooping(page);
    expect(await paused(page)).toBe(false);
  });

  test('follows the offset, also when changed while looping', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+BracketRight'); // lines show 3 s later
    await expect.poll(time(page)).toBeGreaterThan(LINE2.start + 3 - 0.4);
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await expectLooping(page, 3);
    await expect(page.getByText('Loop off')).toBeHidden();
  });

  test('a big offset change takes the loop with it', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await page.keyboard.press('Shift+BracketRight');
    const sw = await extensionWorker(context);
    let key: string | undefined;
    await expect
      .poll(async () => {
        key = await sw.evaluate(async () => {
          const { chrome } = globalThis as unknown as { chrome: { storage: { local: { get(k: null): Promise<object> } } } };
          return Object.keys(await chrome.storage.local.get(null)).find((k) => k.startsWith('offset:'));
        });
        return key;
      })
      .toBeDefined();
    await setLocal(context, { [key!]: 12 }); // one jump, far past the 2 s slack
    await expect.poll(time(page)).toBeGreaterThan(LINE2.start + 12 - 0.4);
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await expectLooping(page, 12);
    await expect(page.getByText('Loop off')).toBeHidden();
  });

  /** One press at a time: a press made before the last offset is stored can be lost. */
  async function earlier(page: Page, from: number, to: number): Promise<void> {
    for (let s = from; s <= to; s++) {
      await page.keyboard.press('Shift+BracketLeft');
      await expect(page.getByText(`Offset -${s}.0s`)).toBeVisible();
    }
  }

  test('no loop, and no seek storm, for a line the offset puts before the video starts', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await earlier(page, 1, 9); // line 2 now ends before 0
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.pause();
      v.currentTime = 0;
    });
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await page.waitForTimeout(500);
    expect((await seeks(page)()).length).toBeLessThanOrEqual(1); // the line above, at most
    await earlier(page, 10, 16); // lines 1-4 end before 0
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await page.keyboard.press('l'); // the last line started at 0 is line 4, over before the video starts
    await page.waitForTimeout(1000);
    expect(await seeks(page)()).toEqual([]);
    expect(await paused(page)).toBe(true);
  });

  test('holding L toggles only once', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await page.keyboard.down('l'); // off
    await page.keyboard.down('l'); // auto-repeat
    await page.keyboard.up('l');
    await expect(page.getByText('Loop off')).toBeVisible();
    await runsPast(page, LINE2.end + 0.7);
  });

  test('seeking well outside the line stops it, a nearby seek does not', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await page.evaluate((t) => (document.querySelector('video')!.currentTime = t), LINE2.end + 1.5);
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await expectLooping(page);
    await expect(page.getByText('Loop off')).toBeHidden();
    await page.evaluate(() => (document.querySelector('video')!.currentTime = 14));
    await expect(page.getByText('Loop off')).toBeVisible();
    await runsPast(page, 15);
  });

  test('stops when the subtitles change', async ({ context, extensionId }) => {
    const { page, popup } = await looping(context, extensionId);
    await loadFile(popup, file('other.srt', '別'));
    await page.bringToFront();
    await expect(page.getByText('Loop off')).toBeVisible();
    await runsPast(page, LINE2.end + 0.7);
  });

  test('stops for another file even if it has the same line', async ({ context, extensionId }) => {
    const { page, popup } = await looping(context, extensionId);
    await loadFile(popup, file('other-release.srt'));
    await page.bringToFront();
    await expect(page.getByText('Loop off')).toBeVisible();
    await runsPast(page, LINE2.end + 0.7);
  });

  test('stops when the video changes', async ({ context, extensionId }) => {
    const { page } = await looping(context, extensionId);
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.src = '/speech.wav?next#t=6'; // starts inside the old line, so only the new video can end the loop
      void v.play();
    });
    await expect(page.getByText('Loop off')).toBeVisible();
    await expect.poll(time(page)).toBeGreaterThan(LINE2.start);
    await runsPast(page, LINE2.end + 0.7);
  });

  test('stops when the extension is switched off', async ({ context, extensionId }) => {
    const { page, popup } = await looping(context, extensionId);
    await popup.getByLabel('Show Japanese subtitles').uncheck();
    await page.bringToFront();
    await expect(overlayIn(page)).toHaveCount(0);
    await runsPast(page, LINE2.end + 0.7);
    await popup.getByLabel('Show Japanese subtitles').check();
    await page.bringToFront();
    await expect(overlayIn(page)).toHaveCount(1);
    await runsPast(page, LINE2.end + 1.5); // not resumed
  });

  test('works when the key is pressed on the page and the player is in a cross-origin iframe', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/embed-talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('lines.srt'));
    await page.bringToFront();
    const player = page.frames().find((f) => f.url().startsWith(PLAYER))!;
    await playTo(player, LINE2.start + 0.8);
    await recordSeeks(player);
    await page.locator('h1').click(); // focus the outer page, not the player
    await page.keyboard.press('l');
    await expect(player.getByText('Looping line')).toBeVisible();
    await expectLooping(player);
    await page.keyboard.press('l');
    await expect(player.getByText('Loop off')).toBeVisible();
    await runsPast(player, LINE2.end + 0.7);
  });

  test('ignored while typing in a field inside a web component', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('lines.srt'));
    await page.bringToFront();
    await page.evaluate(() => {
      const host = document.body.appendChild(document.createElement('div'));
      host.attachShadow({ mode: 'open' }).innerHTML = '<input aria-label="Search">';
    });
    await playTo(page, LINE2.start + 0.8);
    await page.getByLabel('Search').press('l');
    await expect(page.getByLabel('Search')).toHaveValue('l');
    await expect(page.getByText('Looping line')).toBeHidden();
    await page.getByLabel('Search').press('h'); // hold-to-reveal leaves it alone too
    await expect(page.getByLabel('Search')).toHaveValue('lh');
  });

  test('ignored while typing in a text field', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('lines.srt'));
    await page.bringToFront();
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input aria-label="Search">'));
    await playTo(page, LINE2.start + 0.8);
    await page.getByLabel('Search').press('l');
    await expect(page.getByLabel('Search')).toHaveValue('l');
    await runsPast(page, LINE2.end + 0.7);
    await expect(page.getByText('Looping line')).toBeHidden();
  });

  test('after a study mode pause, L loops the line just heard', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${SITE}/talk`);
    const popup = await openPopup(context, extensionId, page);
    await loadFile(popup, file('lines.srt'));
    await popup.getByLabel('Study mode: pause after each line').check();
    await page.bringToFront();
    await page.evaluate((t) => {
      const v = document.querySelector('video')!;
      v.currentTime = t;
      void v.play();
    }, LINE2.start + 0.8);
    await expect.poll(() => paused(page), { timeout: 10_000 }).toBe(true);
    await recordSeeks(page);
    await page.keyboard.press('l');
    await expectLooping(page);
    expect(await paused(page)).toBe(false);
  });

  test('study mode does not pause the loop', async ({ context, extensionId }) => {
    const { page, popup } = await looping(context, extensionId);
    await popup.getByLabel('Study mode: pause after each line').check();
    await page.bringToFront();
    await page.evaluate(() => ((window as unknown as { seeks: number[] }).seeks.length = 0));
    await expectLooping(page);
    expect(await paused(page)).toBe(false);
    await page.keyboard.press('l'); // loop off: study mode pauses at the line's end again
    await expect.poll(() => paused(page), { timeout: 10_000 }).toBe(true);
    expect(await time(page)()).toBeLessThan(LINE2.end + 0.3);
  });

  test('not for live Whisper lines: the key is left to the site', async ({ context }) => {
    test.setTimeout(120_000);
    await mockApis(context, { noFiles: true });
    await context.route('http://127.0.0.1:8765/**', (route) => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (route.request().method() !== 'POST') return route.fulfill({ json: { status: 'ok' }, headers });
      const { start } = route.request().postDataJSON() as { start: number };
      return route.fulfill({ headers, json: { cues: [{ start, end: start + 1.5, text: 'ライブ字幕', confidence: 0.9 }] } });
    });
    await setJimakuKey(context, FAKE_KEY);
    await setLocal(context, { prepareAhead: false });
    const page = await context.newPage();
    await page.goto(`${SITE}/live`);
    await expect(overlayIn(page)).toHaveText(/ライブ字幕/, { timeout: 60_000 });
    const taken = await page.evaluate(() => {
      const e = new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', bubbles: true, cancelable: true });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(taken).toBe(false);
    await expect(page.getByText('Looping line')).toBeHidden();
  });
});
