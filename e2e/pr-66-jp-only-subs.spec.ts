/**
 * When Jimaku has several subtitle files, the Japanese-only one is picked over Japanese plus Chinese/English.
 *
 * Run: npm run test:e2e -- e2e/pr-66-jp-only-subs.spec.ts
 */
import { test, expect } from '@playwright/test';
import { pickFile } from '../extension/src/lib/autosubs';

const f = (name: string, size = 50_000) => ({ name, url: `https://x/${name}`, size });

test.describe('prefer Japanese-only subtitles', () => {
  for (const bi of ['Show - 05 [JP&CHS].srt', 'Show - 05.ja+zh.srt', 'Show - 05 简日双语.ass', 'Show - 05 日英.srt', 'Show - 05 bilingual.srt', 'Show - 05 CHS&JPN.srt', 'Show - 05 繁日.ass']) {
    test(`over ${bi}`, () => {
      const jp = f('Show - 05.ja.srt', 30_000);
      expect(pickFile([f(bi, 90_000), jp], 5)?.name).toBe(jp.name);
      expect(pickFile([jp, f(bi, 90_000)], 5)?.name).toBe(jp.name);
    });
  }

  test('Blue Box season 2: the real file list defaults to a Japanese-only file', () => {
    const names = [
      '[Haruhana] Ao no Hako S2 - 01 [WebRip][HEVC-10bit 1080p][CHS, JPN].ass',
      '[Haruhana] Ao no Hako S2 - 01 [WebRip][HEVC-10bit 1080p][JPN].ass',
      '[NanakoRaws] Ao no Hako S2 - 01 (CBC TV 1080p HEVC AAC).srt',
    ];
    const picked = pickFile(names.map((n, i) => f(n, i === 0 ? 57_129 : 28_756)), 1)!.name;
    expect(picked).not.toContain('CHS');
    expect(picked).toBe(names[1]);
  });

  test('a bilingual file is still used when it is all there is', () => {
    expect(pickFile([f('Show - 05 [JP&CHS].srt')], 5)?.name).toBe('Show - 05 [JP&CHS].srt');
  });

  test('plain Japanese names are not mistaken for bilingual', () => {
    for (const n of ['Show - 05.srt', 'Show - 05 [WEB-DL].ja.srt', 'Show - 05 Japanese.srt', '[Group] Show (jpn) - 05.ass']) expect(pickFile([f(n)], 5)?.name).toBe(n);
    const jp = f('[Sub] Show - 05 [WEBRip].srt');
    expect(pickFile([f('Show - 05 [JP&EN].srt', 99_000), jp], 5)?.name).toBe(jp.name);
  });
});
