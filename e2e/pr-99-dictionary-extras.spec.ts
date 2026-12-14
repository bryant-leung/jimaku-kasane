/**
 * Dictionary extras: slang JMdict lacks (ドM, ドS, 詰んだ…) is added with notes and examples, wrong
 * first meanings of slang (ワンチャン = doggie, 萌え = sprouting) are outranked, and every entry
 * carries more than the JLPT level: subtitle frequency and the hardest kanji's school grade.
 *
 * Run: npm run test:e2e -- e2e/pr-99-dictionary-extras.spec.ts
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { Dictionary, levelLabel, levelTitle } from '../extension/src/lib/dict';

const dict = new Dictionary(async (kind, b) => JSON.parse(gunzipSync(readFileSync(`extension/public/dict/${kind}/${b}.json.gz`)).toString()));
const first = async (word: string) => (await dict.lookupAt(word, 0))?.entries[0];

test('slang missing from JMdict is found, with a note or example', async () => {
  for (const w of ['ドM', 'どM', 'ドS', '詰んだ', '解釈違い', '死亡フラグ']) {
    const e = await first(w);
    expect(e?.sl, w).toBe(1);
    expect(e?.x?.length, w).toBeGreaterThan(0);
  }
  expect((await first('ドM'))?.n).toContain('ドS');
});

test('slang meanings outrank the literal one (ワンチャン, 萌え, ぼっち, ニート)', async () => {
  expect((await first('ワンチャン'))?.s[0]?.[1]).toContain('chance');
  expect((await first('萌え'))?.s[0]?.[1]).toContain('moe');
  expect((await first('ぼっち'))?.s[0]?.[1]).toContain('loner');
  expect((await first('ニート'))?.s[0]?.[1]).toContain('NEET');
});

test('entries carry subtitle frequency and kanji school grade next to the JLPT level', async () => {
  const eat = await first('食べる');
  expect(eat).toMatchObject({ l: 5, g: 2 });
  expect(eat?.q).toBeLessThan(500);
  expect(levelLabel(eat!)).toBe('N5');
  expect(levelTitle(eat!)).toMatch(/JLPT N5 · #\d+ most frequent in anime\/drama subtitles · hardest kanji: elementary grade 2/);
  expect(levelTitle((await first('ドM'))!)).toContain('Not on the JLPT lists');
});

test('an example contains the word and is a short, complete sentence', async () => {
  const [ja] = (await first('食べる'))!.x![0]!;
  expect(ja).toContain('食べる');
  expect(ja.length).toBeLessThan(30);
});
