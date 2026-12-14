#!/usr/bin/env node
/**
 * Builds the offline dictionary the extension uses for word lookup:
 *   JMdict (EDRDG, CC BY-SA 4.0) via jmdict-simplified, English glosses
 *   + JLPT levels (Jonathan Waller's lists via stephenmk/yomitan-jlpt-vocab, CC BY-SA 4.0)
 *
 * Output (not committed): extension/public/dict/
 *   forms/<n>.json.gz    form → entry ids, bucketed by the form's first character
 *   entries/<n>.json.gz  id → compact entry, bucketed by id
 *   meta.json         versions + credits
 *
 * Downloads are cached in data/cache/dict/. Skips work if the output is already current.
 * Run: npm run dict        (npm run build runs it first)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const CACHE = path.join(ROOT, 'data/cache/dict');
const OUT = path.join(ROOT, 'extension/public/dict');
const FORM_BUCKETS = 1024;
const ENTRY_BUCKETS = 512;
const MAX_SENSES = 5;
const MAX_GLOSSES = 4;
const MAX_EXAMPLES = 2;
const KANJI_RE = /[\u3400-\u9fff]/;
const BUILD_VERSION = 10; // bump when the output format changes

const JMDICT_RELEASE = 'https://api.github.com/repos/scriptin/jmdict-simplified/releases/latest';
// Without a token GitHub's API allows 60 requests an hour per IP, which shared CI runners use up.
// The token goes to api.github.com only, never to the other download hosts.
const githubApiHeaders = () => ({
  'User-Agent': 'jimaku-kasane-build',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
});
// Word frequency from 12,277 Japanese drama, anime and film subtitle files (MIT), a second difficulty signal.
const SUBS_FREQ = 'https://raw.githubusercontent.com/iveskins/japanese-subtitles-word-frequency-list/master/word_freq_report.txt';
const EXTRA_ID_BASE = 9_000_000; // ids of dict-extra.json entries (JMdict's stay below)
const MAX_FREQ_RANK = 60000; // rarer than this counts as unranked
const JLPT = (n) => `https://raw.githubusercontent.com/stephenmk/yomitan-jlpt-vocab/main/original_data/n${n}.csv`;

async function download(url, file) {
  if (existsSync(file)) return;
  const res = await fetch(url, { headers: { 'User-Agent': 'jimaku-kasane-build' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

/** Waller CSV: jmdict_seq,kana,kanji,waller_definition → id → easiest level (5 = N5). */
function parseJlpt(csv, level, into) {
  for (const line of csv.split('\n').slice(1)) {
    const id = line.split(',')[0]?.trim();
    if (id && /^\d+$/.test(id)) into.set(id, Math.max(into.get(id) ?? 0, level));
  }
}

/** Subtitle frequency report → word → rank (1 = most frequent). */
function parseFreq(txt) {
  const rank = new Map();
  for (const line of txt.replace(/^\uFEFF/, '').split('\n')) {
    const [, word, , r] = line.split('\t');
    if (word && /^\d+$/.test(r ?? '') && Number(r) <= MAX_FREQ_RANK && !rank.has(word)) rank.set(word, Number(r));
  }
  return rank;
}

/** KANJIDIC2 → kanji → school grade (1–6 elementary, 8 other jōyō, 9–10 names/rare). */
function parseGrades(kd) {
  const grades = {};
  for (const c of kd.characters ?? []) if (c.misc?.grade) grades[c.literal] = c.misc.grade;
  return grades;
}

/** Examples that contain the word itself, short and complete sentences first. */
function pickExamples(candidates, forms) {
  const uniq = [...new Map(candidates.map((e) => [e[0], e])).values()];
  const score = ([ja]) => (forms.some((f) => ja.includes(f)) ? 0 : 100) + Math.abs(ja.length - 16) + (/[。！？]$/.test(ja) ? 0 : 5);
  return uniq.sort((a, b) => score(a) - score(b)).slice(0, MAX_EXAMPLES);
}

async function main() {
  mkdirSync(CACHE, { recursive: true });
  const metaFile = path.join(OUT, 'meta.json');
  let release;
  try {
    release = await (await fetch(JMDICT_RELEASE, { headers: githubApiHeaders() })).json();
  } catch (e) {
    if (existsSync(metaFile)) return console.log('dict: offline, keeping the existing dictionary');
    throw e;
  }
  // The edition with Tatoeba (Tanaka corpus) example sentences linked to each meaning.
  const asset = release.assets?.find((a) => /^jmdict-examples-eng-[\d.]+.*\.json\.tgz$/.test(a.name));
  if (!asset) throw new Error('jmdict-examples-eng asset not found in the latest jmdict-simplified release');
  const meta = { buildVersion: BUILD_VERSION, jmdict: release.tag_name };
  if (existsSync(metaFile) && JSON.parse(readFileSync(metaFile, 'utf8')).jmdict === meta.jmdict &&
      JSON.parse(readFileSync(metaFile, 'utf8')).buildVersion === BUILD_VERSION) {
    console.log(`dict: up to date (${meta.jmdict})`);
    return;
  }

  const tgz = path.join(CACHE, asset.name);
  await download(asset.browser_download_url, tgz);
  const unpacked = path.join(CACHE, 'unpacked');
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked);
  execFileSync('tar', ['xzf', tgz, '-C', unpacked]);
  const json = readdirSync(unpacked).find((f) => f.endsWith('.json'));
  const jmdict = JSON.parse(readFileSync(path.join(unpacked, json), 'utf8'));

  const jlpt = new Map();
  for (const n of [1, 2, 3, 4, 5]) {
    const file = path.join(CACHE, `n${n}.csv`);
    await download(JLPT(n), file);
    parseJlpt(readFileSync(file, 'utf8'), n, jlpt);
  }

  const freqFile = path.join(CACHE, 'subs-freq.txt');
  await download(SUBS_FREQ, freqFile);
  const freq = parseFreq(readFileSync(freqFile, 'utf8'));
  const kdAsset = release.assets?.find((a) => /^kanjidic2-en-[\d.]+.*\.json\.tgz$/.test(a.name));
  let grades = {};
  if (kdAsset) {
    const kdTgz = path.join(CACHE, kdAsset.name);
    await download(kdAsset.browser_download_url, kdTgz);
    const kdDir = path.join(CACHE, 'kanjidic');
    rmSync(kdDir, { recursive: true, force: true });
    mkdirSync(kdDir);
    execFileSync('tar', ['xzf', kdTgz, '-C', kdDir]);
    grades = parseGrades(JSON.parse(readFileSync(path.join(kdDir, readdirSync(kdDir).find((f) => f.endsWith('.json'))), 'utf8')));
    rmSync(kdDir, { recursive: true, force: true });
  }
  const extra = JSON.parse(readFileSync(path.join(import.meta.dirname, 'dict-extra.json'), 'utf8'));
  const forms = Array.from({ length: FORM_BUCKETS }, () => ({}));
  const kanjiLevels = {};
  const fieldNames = {};
  const entries = Array.from({ length: ENTRY_BUCKETS }, () => ({}));
  for (const w of jmdict.words) {
    const id = Number(w.id);
    const kanji = w.kanji.map((k) => k.text);
    const kana = w.kana.map((k) => k.text);
    const common = w.kanji.some((k) => k.common) || w.kana.some((k) => k.common);
    const pos = [...new Set(w.sense.flatMap((s) => s.partOfSpeech))];
    const senses = w.sense.slice(0, MAX_SENSES).map((s) => [
      s.partOfSpeech.join(','),
      s.gloss.slice(0, MAX_GLOSSES).map((g) => g.text).join('; '),
    ]);
    // Usually written in kana (する, not 為る): the first sense says so.
    const uk = (w.sense[0]?.misc ?? []).includes('uk');
    // Example sentences (Tatoeba): [Japanese, English], from the first meanings first.
    const examples = pickExamples(
      w.sense
        .flatMap((sn) => sn.examples ?? [])
        .map((ex) => [ex.sentences.find((t) => t.lang === 'jpn')?.text, ex.sentences.find((t) => t.lang === 'eng')?.text])
        .filter(([ja, en]) => ja && en),
      [...kanji, ...kana],
    );
    // g: hardest school grade among its main spelling's kanji (1–6 elementary … 8 junior high, 9–10 rare).
    const gs = [...(kanji[0] ?? '')].map((c) => grades[c]).filter(Boolean);
    // sl: slang or net slang (first meaning).
    const slang = (w.sense[0]?.misc ?? []).some((m) => m === 'sl' || m === 'net-sl');
    // Subject fields (music, sports, food…) of its meanings, for the notebook's topics.
    const fields = [...new Set(w.sense.flatMap((sn) => sn.field ?? []))].slice(0, 3);
    for (const f of fields) fieldNames[f] = jmdict.tags?.[f] ?? f;
    // k: kanji forms, r: readings, p: parts of speech, s: [pos, glosses][], l: JLPT 1–5 (0 none), c: common,
    // u: usually kana, x: example sentences [ja, en][], t: subject fields, q: subtitle frequency rank,
    // g: hardest kanji school grade, sl: slang, b: ranking bonus and n: usage note (dict-extra.json)
    entries[id % ENTRY_BUCKETS][id] = {
      k: kanji, r: kana, p: pos, s: senses, l: jlpt.get(w.id) ?? 0, c: common ? 1 : 0, ...(uk ? { u: 1 } : {}),
      ...(gs.length ? { g: Math.max(...gs) } : {}),
      ...(slang ? { sl: 1 } : {}), ...(examples.length ? { x: examples } : {}), ...(fields.length ? { t: fields } : {}),
    };
    // Kanji levels: each kanji's easiest JLPT level among the words written with it (main
    // spelling; not words usually written in kana, so 煩い doesn't make 煩 look easy).
    if (jlpt.get(w.id) && kanji[0] && !uk) {
      for (const c of kanji[0]) if (KANJI_RE.test(c)) kanjiLevels[c] = Math.max(kanjiLevels[c] ?? 0, jlpt.get(w.id));
    }
    for (const f of new Set([...kanji, ...kana])) {
      const bucket = forms[f.codePointAt(0) % FORM_BUCKETS];
      (bucket[f] ??= []).push(id);
    }
  }

  // q: rank of its usual spelling in anime/drama subtitles (1 = most frequent). The list counts
  // spellings, not meanings, so a spelling shared by several entries (草: grass / manliness) gives
  // its rank to the likeliest one only (common first, then JLPT, then lowest id).
  const spelledOf = (e) => [e.k.length && !e.u ? e.k[0] : e.r[0]]; // main spelling only (壮 and 草 share an entry)
  const byForm = new Map();
  for (const b of entries) {
    for (const [id, e] of Object.entries(b)) {
      for (const f of spelledOf(e)) (byForm.get(f) ?? byForm.set(f, []).get(f)).push([Number(id), e]);
    }
  }
  for (const [f, list] of byForm) {
    const r = freq.get(f);
    if (r === undefined) continue;
    const [, top] = list.sort((a, b) => b[1].c - a[1].c || b[1].l - a[1].l || a[0] - b[0])[0];
    top.q = Math.min(top.q ?? Infinity, r);
  }
  // Hand-written additions and ranking tweaks (scripts/dict-extra.json).
  const bucketOf = (f) => forms[f.codePointAt(0) % FORM_BUCKETS];
  for (const a of extra.adjust ?? []) {
    for (const id of bucketOf(a.form)[a.form] ?? []) {
      const e = entries[id % ENTRY_BUCKETS][id];
      if (new RegExp(a.gloss, 'i').test(e.s.map(([, g]) => g).join(' | '))) e.b = a.b;
    }
  }
  extra.entries.forEach((x, i) => {
    const id = EXTRA_ID_BASE + i;
    const ranks = (x.k?.length ? x.k : x.r).map((f) => freq.get(f)).filter((r) => r !== undefined);
    const text = x.s.map(([, g]) => g).join(' ');
    entries[id % ENTRY_BUCKETS][id] = {
      k: x.k ?? [], r: x.r, p: [...new Set(x.s.flatMap(([p]) => p.split(',')))], s: x.s, l: 0, c: 1, b: x.b ?? 0, // c: they are common in the shows
      ...(ranks.length ? { q: Math.min(...ranks) } : {}), ...(/slang/i.test(text) ? { sl: 1 } : {}),
      ...(x.x ? { x: x.x } : {}), ...(x.n ? { n: x.n } : {}),
    };
    for (const f of new Set([...(x.k ?? []), ...x.r])) (bucketOf(f)[f] ??= []).push(id);
  });

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(path.join(OUT, 'forms'), { recursive: true });
  mkdirSync(path.join(OUT, 'entries'), { recursive: true });
  mkdirSync(path.join(OUT, 'kanji'), { recursive: true });
  const write = (file, data) => writeFileSync(file, gzipSync(JSON.stringify(data), { level: 9 }));
  forms.forEach((b, i) => write(path.join(OUT, 'forms', `${i}.json.gz`), b));
  entries.forEach((b, i) => write(path.join(OUT, 'entries', `${i}.json.gz`), b));
  write(path.join(OUT, 'kanji', '0.json.gz'), kanjiLevels);
  mkdirSync(path.join(OUT, 'fields'), { recursive: true });
  write(path.join(OUT, 'fields', '0.json.gz'), fieldNames);
  writeFileSync(
    metaFile,
    JSON.stringify({
      ...meta,
      words: jmdict.words.length,
      jlptWords: jlpt.size,
      freqWords: freq.size,
      extraEntries: extra.entries.length,
      credits: [
        'JMdict, © Electronic Dictionary Research and Development Group, CC BY-SA 4.0 (edrdg.org), via jmdict-simplified',
        'Example sentences: Tatoeba (tatoeba.org), Tanaka Corpus, CC BY 2.0 FR, via jmdict-simplified',
        'Word frequency: Japanese drama, anime and film subtitles (iveskins/japanese-subtitles-word-frequency-list, MIT)',
        'Kanji school grades: KANJIDIC2 (EDRDG, CC BY-SA 4.0), via jmdict-simplified',
        'JLPT levels: Jonathan Waller (tanos.co.uk), via stephenmk/yomitan-jlpt-vocab, CC BY-SA 4.0',
      ],
    }),
  );
  rmSync(unpacked, { recursive: true, force: true });
  console.log(`dict: ${jmdict.words.length} words, ${jlpt.size} with a JLPT level → ${path.relative(ROOT, OUT)}`);
}

await main();
