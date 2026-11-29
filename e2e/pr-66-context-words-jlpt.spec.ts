/**
 * Words are judged with the whole line, and difficulty is the JLPT level from the published lists.
 * Uses the real kuromoji and JMdict files (`npm run build`).
 *
 * Run: npm run test:e2e -- e2e/pr-66-context-words-jlpt.spec.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { test as unit, expect } from '@playwright/test';
import { Dictionary, isMarked } from '../extension/src/lib/dict';
import { loadTokenizer, type Morph } from '../extension/src/lib/tokenizer';
import { groupWords } from '../extension/src/lib/words';

const KUROMOJI = path.join(path.dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')), 'dict');
const gz = (file: string) => {
  const b = gunzipSync(readFileSync(file));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

unit.describe('context words and JLPT levels', () => {
  let morph: Morph;
  const dict = new Dictionary(async (kind, b) => JSON.parse(gunzipSync(readFileSync(`extension/public/dict/${kind}/${b}.json.gz`)).toString()));
  unit.beforeAll(async () => {
    morph = await loadTokenizer(async (f) => gz(path.join(KUROMOJI, f)));
  });
  const split = async (s: string) => (await dict.mergeCompounds(groupWords(morph.tokenize(s)))).map((g) => g.surface);

  unit('a phrase the splitter cut in two is one clickable word', async () => {
    expect(groupWords(morph.tokenize('手に入れる')).map((g) => g.surface)).toEqual(['手', 'に', '入れる']); // two on its own
    expect(await split('手に入れる')).toEqual(['手に入れる']);
    expect(await split('気をつけて')).toEqual(['気をつけて']);
    expect(await split('それは仕方がない')).toContain('仕方がない');
  });

  unit('context never joins names, particles or unrelated words', async () => {
    expect(await split('麗奈と久美子は先輩です')).toEqual(['麗奈', 'と', '久美子', 'は', '先輩', 'です']);
    expect(await split('いいんだ')).not.toContain('いいん'); // いい + the explaining ん
    expect(await split('そうなんだ')).not.toContain('そうなん');
    expect(await split('えっ、そうなん？')).not.toContain('そうなん'); // not 遭難
    expect(await split('上手くならない')).toEqual(['上手く', 'ならない']); // only the last piece may inflect
    expect(await split('今日は学校へ行く')).toEqual(['今日', 'は', '学校', 'へ', '行く']);
  });

  unit('the merged word looks up as its dictionary entry', async () => {
    const g = (await dict.mergeCompounds(groupWords(morph.tokenize('手に入れた')))).find((x) => x.surface === '手に入れた')!;
    const m = await dict.lookupWord(g);
    expect(m.term).toBe('手に入れる');
    expect(m.partial).toBeUndefined();
    expect(g.base).toBe('手に入れる'); // so other lines with 手に入れる match it
  });

  unit('difficulty is the JLPT list level, with no score of our own', async () => {
    for (const [word, level] of [['先輩', 4], ['漠然', 1]] as const) {
      const [g] = groupWords(morph.tokenize(word));
      const [t] = await dict.tokensFor([g!]);
      expect(t!.level).toBe(level);
      expect(t).not.toHaveProperty('score');
      expect(isMarked(t!, word, level + 1)).toBe(true); // harder than your level
      expect(isMarked(t!, word, level)).toBe(false); // not harder than your level
    }
  });
});

unit.describe('merge invariants on a corpus', () => {
  let morph: Morph;
  const dict = new Dictionary(async (kind, b) => JSON.parse(gunzipSync(readFileSync(`extension/public/dict/${kind}/${b}.json.gz`)).toString()));
  unit.beforeAll(async () => {
    morph = await loadTokenizer(async (f) => gz(path.join(KUROMOJI, f)));
  });
  // Every Japanese line in the fixtures and specs, plus tricky ones.
  const corpus = () => {
    const files = ['e2e/fixtures/sample.srt', 'e2e/fixtures/sample.ass', 'e2e/fixtures/malformed.srt', ...readdirSync('e2e').filter((f) => f.endsWith('.ts')).map((f) => `e2e/${f}`)];
    const lines = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/[^\s'"`,\\]*[ぁ-んァ-ヶ一-龥][^'"`\\\n]*/g)) lines.add(m[0].trim());
    for (const s of ['上手くならない', '食べさせられなかった', '', '   ', '。。。', 'ABC', '（久美子）今日は', '私は学生です', '猫が好き', 'ありがとうございます', '手に入れた手に入れる', '気をつけて！気をつけろ', '一生懸命頑張る', 'そうですね…', 'えっ、そうなん？']) lines.add(s);
    return [...lines];
  };

  unit('groups still tile the line: ordered, no overlap, same text, same set of starts', async () => {
    let merges = 0;
    for (const line of corpus()) {
      const raw = groupWords(morph.tokenize(line));
      const out = await dict.mergeCompounds(raw);
      expect(out.map((g) => g.surface).join(''), line).toBe(raw.map((g) => g.surface).join(''));
      out.forEach((g, i) => {
        expect(g.length, line).toBe(g.surface.length);
        if (i) expect(g.start, line).toBeGreaterThanOrEqual(out[i - 1]!.start + out[i - 1]!.length);
        expect(raw.some((r) => r.start === g.start), line).toBe(true); // starts where a raw group did
      });
      merges += raw.length - out.length;
      // names, symbols, bracketed asides and particles outside a merged word are never changed
      const inside = (r: { start: number }) => out.some((g) => g.start < r.start && r.start < g.start + g.length);
      for (const r of raw.filter((x) => (x.kind !== 'word' || x.aside) && !inside(x))) expect(out.some((g) => g.start === r.start && g.surface === r.surface), line).toBe(true);
      for (const r of raw.filter((x) => x.kind === 'name' || x.kind === 'symbol' || x.aside)) expect(inside(r), `${line}: ${r.surface}`).toBe(false);
      // idempotent
      expect((await dict.mergeCompounds(out)).map((g) => g.surface), line).toEqual(out.map((g) => g.surface));
    }
    console.log(`corpus: ${corpus().length} lines, ${merges} merges`);
  });

  unit('every merged word resolves to a dictionary entry, never a partial match', async () => {
    for (const line of corpus()) {
      const raw = groupWords(morph.tokenize(line));
      for (const g of await dict.mergeCompounds(raw)) {
        if (raw.some((r) => r.start === g.start && r.length === g.length)) continue; // not merged
        const m = await dict.lookupWord(g);
        expect(m.partial, `${line}: ${g.surface}`).toBeUndefined();
        expect(m.entries.length, `${line}: ${g.surface}`).toBeGreaterThan(0);
        expect(m.entries[0]!.c === 1 || m.entries[0]!.l > 0, `${line}: ${g.surface}`).toBe(true);
        if (!/[㐀-鿿々]/.test(g.surface)) expect(m.entries[0]!.k, `${line}: ${g.surface} is a kana homophone`).toHaveLength(0);
        console.log(`merge: ${raw.filter((r) => r.start >= g.start && r.start < g.start + g.length).map((r) => r.surface).join('|')} → ${g.surface} (${m.term})`);
      }
    }
  });
});
