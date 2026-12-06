/**
 * Learning aids on the overlay: furigana, grammar points and a Speak button on the word card, and
 * keyboard word selection (W, ← →, Enter, Esc).
 *
 * Run: npm run test:e2e -- e2e/pr-81-word-card-aids.spec.ts
 */
import type { BrowserContext, Page } from '@playwright/test';
import { furigana } from '../extension/src/lib/dict';
import { japaneseVoice } from '../extension/src/lib/speech';
import { SITE, expect, loadFile, openPopup, overlayIn, setLocal, test } from './fixtures/extension';

const srt = (line: string) => `1\n00:00:00,000 --> 00:01:00,000\n${line}\n`;
const LINE = '漠然とした気持ちを弄んでいる';

async function showLine(page: Page, context: BrowserContext, extensionId: string, line: string, path = '/talk') {
  await page.goto(`${SITE}${path}`);
  const popup = await openPopup(context, extensionId, page);
  await loadFile(popup, { name: 'line.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt(line)) });
  await page.bringToFront();
  await expect(overlayIn(page).locator('.w').first()).toBeVisible({ timeout: 10_000 });
  return popup;
}
const paused = (page: Page) => () => page.evaluate(() => document.querySelector('video')!.paused);
const card = (page: Page) => page.getByRole('dialog', { name: 'Dictionary' });
const word = (page: Page, text: string) => overlayIn(page).locator('.w', { hasText: text });

/** Replaces speech synthesis in the content script's own JS world (a page script can't reach it). */
async function fakeVoices(page: Page, voices: { lang: string; localService: boolean }[]) {
  const cdp = await page.context().newCDPSession(page);
  const worlds: number[] = [];
  cdp.on('Runtime.executionContextCreated', ({ context }) => {
    if ((context.auxData as { type?: string }).type === 'isolated') worlds.push(context.id);
  });
  await cdp.send('Runtime.enable');
  const run = async (expression: string) => {
    const out: unknown[] = [];
    for (const contextId of worlds) {
      const r = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true });
      out.push(r.result.value);
    }
    return out;
  };
  await expect.poll(() => worlds.length).toBeGreaterThan(0);
  await run(`globalThis.__spoken = [];
    speechSynthesis.getVoices = () => ${JSON.stringify(voices)};
    speechSynthesis.cancel = () => {};
    speechSynthesis.speak = (u) => __spoken.push([u.text, u.lang, u.voice.lang]);
    globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };`);
  return async () => (await run('globalThis.__spoken')).flatMap((v) => (v as string[][] | undefined) ?? []);
}

test.describe('word card aids', () => {
  test('furigana: off by default, then hard words only or all kanji words; clicking still works', async ({
    context,
    extensionId,
  }) => {
    expect(furigana('弄んでいる', 'もてあそんでいる')).toEqual([['弄', 'もてあそ'], ['んでいる', '']]);
    expect(furigana('気に入った', 'きにいった')).toEqual([['気', 'き'], ['に', ''], ['入', 'い'], ['った', '']]);
    expect(furigana('お茶', 'おちゃ')).toEqual([['お', ''], ['茶', 'ちゃ']]);
    expect(furigana('消しゴム', 'けしごむ')).toEqual([['消', 'け'], ['しゴム', '']]);
    expect(furigana('行く', 'ゆき')).toEqual([['行く', 'ゆき']]); // can't line up: whole word

    const page = await context.newPage();
    const popup = await showLine(page, context, extensionId, LINE);
    const rt = overlayIn(page).locator('rt');
    await expect(overlayIn(page)).toHaveText(LINE);
    await expect(rt).toHaveCount(0);
    await popup.getByText('Settings').click();
    const setting = popup.getByLabel('Furigana');
    await expect(setting).toHaveValue('off');
    await setting.selectOption('hard');
    await expect(rt).toHaveText(['ばくぜん', 'もてあそ']);
    await expect(overlayIn(page).locator('.w.mark')).toHaveCount(2);
    await setting.selectOption('all');
    await expect(rt).toHaveText(['ばくぜん', 'きも', 'もてあそ']);
    await popup.reload();
    await popup.getByText('Settings').click();
    await expect(popup.getByLabel('Furigana')).toHaveValue('all');
    await page.bringToFront();
    await overlayIn(page).locator('rt', { hasText: 'もてあそ' }).click();
    await expect(card(page)).toContainText('弄ぶ');
    await card(page).getByRole('button', { name: 'Close' }).click();
    await popup.getByLabel('Furigana').selectOption('off');
    await expect(rt).toHaveCount(0);
    await expect(overlayIn(page)).toHaveText(LINE);
  });

  test('the card lists the grammar points of the clicked line, and none for a plain line', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await showLine(page, context, extensionId, '雨にもかかわらず試合は続いた');
    await word(page, '試合').click();
    const grammar = card(page).getByLabel('Grammar in this line');
    await expect(grammar).toContainText('～にもかかわらず');
    await expect(grammar).toContainText('N2');
    await expect(grammar).toContainText('despite; even though');

    const other = await context.newPage();
    await showLine(other, context, extensionId, LINE);
    await word(other, '気持ち').click();
    await expect(card(other)).toContainText('きもち');
    await expect(card(other).getByLabel('Grammar in this line')).toHaveCount(0);
  });

  test('Speak reads the word with a local Japanese voice; off with a reason without one', async ({
    context,
    extensionId,
  }) => {
    const remote = { lang: 'ja-JP', localService: false };
    const english = { lang: 'en-US', localService: true };
    const local = { lang: 'ja_JP', localService: true };
    expect(japaneseVoice([remote, english])).toBeUndefined(); // an online voice would use the network
    expect(japaneseVoice([remote, english, local])).toBe(local);

    const page = await context.newPage();
    await showLine(page, context, extensionId, LINE);
    const spoken = await fakeVoices(page, [remote, english, { lang: 'ja-JP', localService: true }]);
    await word(page, '漠然').click();
    const speak = card(page).getByRole('button', { name: /^Speak/ });
    await speak.dblclick();
    await expect.poll(spoken).toContainEqual(['ばくぜん', 'ja-JP', 'ja-JP']);
    await page.keyboard.press('Escape');

    const mute = await context.newPage();
    await showLine(mute, context, extensionId, LINE);
    await fakeVoices(mute, [remote, english]);
    await word(mute, '漠然').click();
    const off = card(mute).getByRole('button', { name: /^Speak/ });
    await expect(off).toBeDisabled();
    await expect(off).toHaveText('Speak (no Japanese voice installed)');
  });

  test('keyboard: W selects, arrows move, Enter opens the card, Esc steps back out; keys are left alone otherwise', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await showLine(page, context, extensionId, LINE);
    // Records what reaches the page's own player, and whether it was taken.
    await page.evaluate(() => {
      const w = window as unknown as { seen: string[] };
      w.seen = [];
      document.addEventListener('keydown', (e) => w.seen.push(`${e.key}${e.defaultPrevented ? '!' : ''}`));
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0));
    const selected = overlayIn(page).locator('.w[aria-current="true"]');

    await page.keyboard.press('ArrowRight'); // not selecting: the page's key
    expect(await seen()).toEqual(['ArrowRight']);
    await page.keyboard.press('w');
    await expect(selected).toHaveText('漠然と');
    await expect(selected).toBeFocused();
    await expect(selected).toHaveCSS('outline-style', 'solid');
    expect(await paused(page)()).toBe(true);
    await page.keyboard.press('ArrowRight');
    await expect(selected).not.toHaveText('漠然と');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft'); // stays on the first word
    await expect(selected).toHaveText('漠然と');
    expect(await seen()).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(card(page)).toContainText('ばくぜん');
    await expect(card(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(card(page).getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Enter'); // the button's own key, not a second card
    await expect(card(page)).toBeHidden();
    await expect(selected).toBeFocused();
    expect(await paused(page)()).toBe(true);
    await page.keyboard.press('Enter');
    await expect(card(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card(page)).toBeHidden();
    await expect(selected).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(selected).toHaveCount(0);
    await expect.poll(paused(page)).toBe(false);

    // A mouse click while selecting: the selection ends, and closing that card still resumes.
    await page.keyboard.press('w');
    await word(page, '気持ち').click();
    await expect(card(page)).toContainText('きもち');
    await expect(selected).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect.poll(paused(page)).toBe(false);

    // Typing in a page field: W is just a letter.
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input aria-label="Comment">'));
    const field = page.getByLabel('Comment');
    await field.focus();
    await page.keyboard.press('w');
    await expect(field).toHaveValue('w');
    await expect(selected).toHaveCount(0);
    // Focus returns to where it was.
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button>Next episode</button>'));
    const button = page.getByRole('button', { name: 'Next episode' });
    await button.focus();
    await page.keyboard.press('w');
    await expect(selected).toBeFocused();
    await page.keyboard.press('w');
    await expect(button).toBeFocused();

    // Switched off: no overlay, nothing taken.
    await setLocal(context, { showSubs: false });
    await expect(overlayIn(page)).toHaveCount(0);
    await seen();
    await page.keyboard.press('w');
    await page.keyboard.press('ArrowRight');
    expect(await seen()).toEqual(['w', 'ArrowRight']);
  });
});
