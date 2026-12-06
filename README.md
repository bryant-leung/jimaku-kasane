<p align="center">
  <img src="docs/assets/logo.svg" width="112" alt="JimakuKasane logo: a Japanese subtitle card layered over an English one">
</p>

<h1 align="center">JimakuKasane 字幕重ね</h1>

<p align="center">
  <b>Japanese subtitles, layered under the English ones.</b><br>
  A Chrome extension for learning Japanese from anime: auto-synced Japanese lines, click-for-meaning, and study tools.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img alt="Version 1.4.0" src="https://img.shields.io/badge/version-1.4.0-blue"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-yellow"></a>
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="WXT" src="https://img.shields.io/badge/built%20with-WXT-67D55E">
  <img alt="Python server" src="https://img.shields.io/badge/server-Python%203.12-3776AB?logo=python&logoColor=white">
  <img alt="LangGraph" src="https://img.shields.io/badge/LangGraph-Whisper%20pipeline-1C3C3C?logo=langchain&logoColor=white">
  <img alt="Playwright tests" src="https://img.shields.io/badge/Playwright-322%20e2e%20tests-2EAD33?logo=playwright&logoColor=white">
  <img alt="Offline dictionary" src="https://img.shields.io/badge/dictionary-JMdict%20offline-d7263d">
</p>

> 字幕 *jimaku* = subtitles · 重ね *kasane* = layering. An independent personal project; not affiliated with [Jimaku](https://jimaku.cc), which it uses as one of its subtitle sources.

A Chrome extension for Japanese learners who watch anime with burned-in English subtitles. It adds a **Japanese subtitle line** under the English one, keeps it in time with the video, and turns it into a study tool: click any word for its meaning, replay, loop or save lines, pause after each line, or hide the line to practise listening.

Open an episode and it does the rest: finds the show and episode, fetches the Japanese subtitles and syncs them to the audio, with no clicks. When nobody has published Japanese subtitles yet (e.g. on release day), an optional local server transcribes the episode with Whisper.

---

## Contents

- [Quick start](#quick-start)
- [Where the Japanese subtitles come from](#where-the-japanese-subtitles-come-from)
- [Timing and auto-sync](#timing-and-auto-sync)
- [Release-day episodes: Whisper fallback](#release-day-episodes-whisper-fallback)
- [Learning tools](#learning-tools)
- [Controls reference](#controls-reference)
- [Settings](#settings)
- [Compare mode (Whisper accuracy)](#compare-mode-whisper-accuracy)
- [Privacy](#privacy)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Status](#status)
- [Credits](#credits) · [Disclaimer](#disclaimer)

---

## Quick start

Requirements: Chrome and Node.js (built with Node 24). Optional, for release-day episodes: an Apple Silicon Mac with [uv](https://docs.astral.sh/uv/) (see [server/README.md](server/README.md)).

```bash
npm install
npm run build   # first run also downloads and builds the offline dictionary (~12 MB download)
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick `extension/dist/chrome-mv3`.
2. Pin **JimakuKasane** (puzzle icon → pin) so you can see its badge.
3. Click the icon → **Settings** → paste your **Jimaku API key** (free: jimaku.cc → Account) → **Save**. It's stored in Chrome's local storage only.
4. Open an episode and press play. The Japanese line appears under the English one and the badge shows `JP`.

**After pulling or changing code:** run `npm run build`, click ↻ on the extension card in `chrome://extensions`, **then reload the video tab**. A tab that wasn't reloaded keeps the old, disconnected copy (it removes its overlay within 2 s).

---

## Where the Japanese subtitles come from

For each episode the extension tries these sources, best first:

| # | Source | When | Timing |
|---|---|---|---|
| 1 | **The video's own Japanese track** | The player exposes a Japanese subtitle track (HTML5 `<track>`, or an HLS/DASH player that publishes its subtitles as text tracks). Lines streamed in later are picked up too. | Official and already in time; never re-synced |
| 2 | **Jimaku** ([jimaku.cc](https://jimaku.cc)) | Someone has uploaded Japanese subtitles for the episode: TV-broadcast captions, Netflix/Amazon/U-NEXT/ABEMA rips, the old Kitsunekko archive. For a new episode this usually takes 1–3 days. | Usually close; auto-sync fixes shifts |
| 3 | **Whisper** (local server) | Nothing published yet and the server is running. | Prepared ahead: on time. Live: a few seconds late |
| — | **Your own file** | Popup → **Subtitle file** (`.srt`, `.ass`/`.ssa`; UTF-8, UTF-16 or Shift-JIS). Overrides the above for that tab. | Auto-sync applies |

How the Jimaku lookup finds the right file:

1. **Finds the video** on any site, including players in cross-origin iframes (e.g. Kwik on animepahe). There's no site-specific code.
2. **Reads the episode from the page title**: `Show Ep. 44`, `Show Episode 44`, `Show - 44 :: site`, including `Season 2 Part 2` style titles.
3. **Finds the season on AniList** by walking the franchise (prequels and sequels) and works out the episode number each source uses. Sites often count from episode 1 of season 1, AniList counts per part and uploaders per season: site ep 44 = AniList *Season 2 Part 2* ep 5 = Jimaku "S2 - 17".
4. **Picks a file**: prefers streaming rips (their timing matches streams) and skips image subtitles (`.sup`).
5. **Re-checks later**: an episode Jimaku didn't have is looked up again after 30 minutes (or press **Check Jimaku again**). When the file appears it replaces Whisper's lines.

---

## Timing and auto-sync

Subtitle files, especially TV rips, are often a few seconds off a streamed episode. The extension fixes this **by itself while you watch**:

- It listens to the video's own audio (no tab-capture prompt) with a small on-device voice detector ([Silero VAD](https://github.com/snakers4/silero-vad)) and lines the subtitle starts up with the speech. It copes with gapless TV captions and music-heavy scenes.
- **Already in time** (within 0.25 s): left alone, and the popup says "timing already matches".
- **Shifted**: the offset is set automatically once three checks agree, usually after 20–60 s of dialogue. The popup shows progress (`75s heard, 48s of speech; best guess +3.6s`).
- **Unsure**: keeps listening for up to 3 minutes, then keeps the show's remembered offset.
- **Learns your preference**: if you nudge the offset a little (up to 0.5 s) after an auto-sync, e.g. you like the Japanese line slightly after the voice, that adjustment is applied to future syncs of that show. Bigger changes are treated as fixing a wrong sync and aren't learned.
- **Steady per show**: a new episode's offset only moves more than 0.5 s from the show's last one if a second check on more audio agrees; the popup then says `Auto-synced: offset −1.8s; last episode −0.7s` so you notice.
- **Remembers per show**: the next episode of the show starts from its last offset.

Manual control is always there: `[` / `]` (±0.1 s), `Shift`+`[` / `]` (±1 s), `\` (reset), or the popup buttons. **Auto-sync timing (listen 60s)** in the popup runs a one-off sync via tab capture. A positive offset means the subtitles show later. Offsets are saved per subtitle file and per show.

---

## Release-day episodes: Whisper fallback

When Jimaku has nothing and the local server is running ([server/README.md](server/README.md)), the episode's Japanese audio is transcribed on your Mac with **MLX Whisper large-v3-turbo** through a **LangGraph** pipeline:

```
fetch_context (AniList: title + character names) → build_glossary → transcribe (Whisper, glossary as prompt)
→ correct (local Ollama LLM may only fix names to glossary spellings, 4 s budget) → score (confidence)
```

There are two modes:

- **Prepare ahead (default).** A **minimized, muted copy** of the episode opens in its own window and plays at 1.5×. It's transcribed ahead of you, so lines reach your tab before they're spoken and are timed exactly.
  - Leave the copy alone (it says so on screen) and watch your own tab; focus returns to it automatically. Give it about a minute's head start.
  - If you skip ahead (e.g. past the opening), the copy jumps to the same spot.
  - Prepared lines are auto-synced against your tab's audio, since the copy may play a slightly different source.
  - If the copy can't start within 25 s, it closes and your tab is transcribed live instead. **Stop preparing (use live)** in the popup does the same by hand.
- **Live** (Settings → untick *prepare ahead*). Your own tab is transcribed as it plays. Each line appears once, finished (Whisper's final result), about a second after it's spoken. To see a rough draft while a line is still being spoken (it changes as more audio arrives), tick Settings → *Show rough drafts*.

Whisper's lines can contain mistakes, and unsure ones are shown in *italics*. Known Whisper hallucinations on silence or music ("ご視聴ありがとうございました"…) and repetition loops are dropped. The toolbar badge shows `AI` for Whisper lines.

---

## Learning tools

All of these work on any Japanese line, whatever its source.

### Click a word: offline dictionary

Click any word in the Japanese line. The video pauses and a card shows the word, its reading, its **JLPT level** (N5–N1, or *common* / *rare*) and up to three meanings, plus other matches. Close it with `Esc`, ✕, a click elsewhere or by pressing play, and the video continues.

- Works on inflected forms: 弄んでいる → 弄ぶ, 食べられなかった → 食べる, 勉強しない → 勉強.
- Names show as names with their reading (久美子 くみこ *Name*).
- **Examples**: up to two example sentences with English ([Tatoeba](https://tatoeba.org)), and up to three **other lines from this episode** with the same word. Click an episode line to jump there and hear it.
- **Grammar**: N2/N1 [grammar points](#study-notebook-automatic) found in the clicked line are listed with their pattern, level and a one-line meaning.
- **Speak** reads the word aloud with a Japanese voice installed on your computer (online voices are never used, so nothing leaves the machine). Without one the button is off and says so.
- **Keyboard**: `W` selects the first word of the shown line (the video pauses), `←` / `→` move, `Enter` opens the card and puts focus in it (`Tab` reaches its buttons). `Esc` closes the card back to the word; `Esc` or `W` again leaves, returns focus and continues the video. The key must reach the frame that holds the video, so with an iframe player click the player first.
- Fully offline: [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html) (219,000 entries) with JLPT levels from Jonathan Waller's lists, built into the extension by `npm run dict`.

### Underlines for words above your level

Words likely to be new to you get a **faint dotted underline**; nothing else is added to the screen. Choose your level in Settings → *Underline words harder than*:

| Setting | Underlined |
|---|---|
| N3 | words on the N2 or N1 list |
| **N2 (default)** | words on the N1 list |
| N1 | only words on no list that contain a very hard kanji |
| Off | nothing |

Quality over quantity: a word's difficulty is its **JLPT level** from Jonathan Waller's published N5–N1 vocabulary lists (tanos.co.uk), not a score of our own. A word is marked when it sits on a list harder than your setting (or one level easier but written with a harder kanji); words on no list are marked only when they contain a kanji harder than your level.
- The card and the notebook show the JLPT level.
- Words on no JLPT list built only from kanji you know (金賞) are not marked: you can read them.
- **Never underlined:** pronouns and interjections (あたし, 俺, ごめん), one-character words, katakana loanwords (フレージング), names, particles, and anything in brackets: speaker labels （久美子） and readings after names 北宇治(きたうじ).

The notebook uses the same rules with its own setting.

### Furigana

Settings → *Appearance → Furigana* puts readings above the kanji: **Off** (default), **Hard words only** (the words that get underlined, so nothing shows with underlines off) or **All words with kanji**. Only the kanji get a reading (弄んでいる → 弄(もてあそ)んでいる). Readings come from the word splitter and can be wrong for names and unusual readings.

### Replay a line: `R`

Jumps back to the start of the line being shown and plays. Press it again right away for the line before (like ⏮). Handy for shadowing.

### Loop a line: `L`

Repeats the line being shown (or the last one) until you press `L` again. It follows the subtitle offset, and study mode doesn't pause inside a loop. Seeking well away from the line (more than 2 s), new subtitles, another video or switching the extension off also end it. Not for live Whisper lines.

### Save for review / Anki: `S`

`S` saves the line on screen with the show, episode and time. In the dictionary card, **Save** saves the word with its reading, its meaning and the line it's in.

Popup → **Export for Anki** downloads a file for Anki's **File → Import** (tab-separated, with HTML and header lines; needs Anki 2.1.55+):
- the front is the word (or the whole line);
- the back has the reading, the meaning, the line with the word in bold, and where it's from.

**Clear** empties the list; it takes two clicks so a stray one can't.

### Study notebook (automatic)

While you watch, words **harder than N3** (N2, N1 and rare words; change it in Settings → *Log to the notebook words harder than*) are logged by themselves, no clicking:
- each with its dictionary form, reading, meaning, level and the Japanese line;
- a **screenshot of the video**, taken once the line has been on screen about a second, so the English hardsub is in it. It's the video's own picture: no player controls, no site around it, and it works while you're in another tab. (If a site doesn't let pages read its video, the tab is screenshotted instead: cropped to the video, only once the player's control bar has hidden, and only while the tab is on screen.) Words you click reuse that line's picture. One per line, ~640 px JPEG;
- the show, episode, time and page.

Each word is logged once per episode; names, particles and words you've marked learned are skipped. **Show-aware picking:** with a subtitle file, each episode's hard words are ranked before it plays (harder, everyday and recurring words first; terms made up for the show like 幻想殺し or 禁書目録 left out) and only the top N are logged (Settings → *Words per episode*, default 40). A dense show like *A Certain Magical Index* gives its most useful 40; a light one like *Euphonium* all of its few. The popup says which ("the 40 most useful of 130 hard words"). Live transcription has no file up front, so every hard word is logged as it comes. Words you click are logged too, whatever their level.

**Grammar** is logged the same way: 126 N2 and N1 patterns written for this project (～ざるを得ない, ～わけにはいかない, ～にもかかわらず, ～をよそに…), each with a one-line meaning. They match conjugated forms too (得なかった, いかなかった). The same setting applies: harder than N3 logs N2 and N1 patterns. A pattern can occasionally misfire; mark it learned or delete it.

Popup → **Open notebook** shows **one card per word**. A word you've met in several episodes is a single card ("Seen in 3 episodes · first … · last …") with a strip of its sightings: click one to see that frame, line and episode. Each card has the screenshot (click to enlarge), reading, meaning, level and the line with the word marked.
- **Sort:** most seen (default: the words that keep coming up), hardest first, newest, reading (あいう), or in episode order.
- **Group:** by show, episode, level, type (words / grammar / names), part of speech (verbs, adjectives, nouns…), **topic** (music, baseball, food… from JMdict's subject tags; most everyday words have none and sit under *General*), **anime genre** (Music, Sports, Romance… from AniList; a show's words appear under each of its genres), or no groups.
- **View:** cards, or a compact **list** (one row per word: reading, level, meaning, how many episodes, last seen).
- **Note:** write your own note on any card. It saves as you type, shows in list view, and belongs to the word (dictionary form), so it comes back if you delete the word and meet it again.
- **Search** words, readings, meanings, lines and your notes; hiragana and katakana match each other. Filter by **words / grammar**, **level** or **show**.
- **Learned** hides a word (untick *Hide learned* to see it again) and stops it being logged; **Delete** removes the word with all its sightings (two clicks if there are several).
- **Select** cards (or rows in the list), or *Select all shown*, then **Mark learned**, **Delete** (asks once, with the totals) or **Export selected** in one go.
- **Review:** *Review (N due)* on the notebook page quizzes you on the word's line and screenshot, then *Show answer* and *Again* / *Good* / *Easy*. *Good* brings the word back after 1 day, then about 2, 4, 8… days (*Easy*: three times the last wait, at least 4 days); *Again* in 10 minutes. *New words a day* (default 10) caps how many you meet for the first time each day. Learned and ignored words are left out, and each review shows a different sighting of the word. The schedule is stored with your settings (not in the notebook database), so it is in the backup.
- **Triage:** each card is *Known* (**Learned**), *Learning* (neither button) or **Ignore**d. An ignored word is not logged again, not underlined and is hidden with the learned ones (untick *Hide learned*); **Not ignored** undoes it. The popup's *This episode* line adds how much of the episode's vocabulary you likely know (every hard word you haven't marked counts as unknown) and how many words are worth learning. It is in the backup.
- **Known words:** *I know this* on the dictionary card marks the word learned, so it loses its underline. *Export known words* and *Import known words* save and load the list as a text file with one dictionary form per line (up to 50,000 words, 2 MB; import only adds). It is the same list as *Learned*, so it is in the backup.
- A **stats line** shows words per level and how many were new and learned this week.
- **Jump to scene** opens the episode and starts the video 2 s before the line (also when the player is in an iframe; if the page takes longer than 2 minutes to show its video, it just opens).

**Export for Anki (.apkg)** on the notebook page downloads what's listed (after filters) as an Anki deck, *JimakuKasane notebook*: the front shows the word or grammar pattern and its line, the back the reading, meaning (with your note under it), level, **screenshot** and source. Lines with a kept sound (see [Privacy](#privacy)) play on the card (`[sound:…]` in the sentence). The notebook cards have a **Play line** button for them. Open the file to import it. One note per word (its newest sighting with a screenshot); exporting again later updates the same notes instead of duplicating them. Tick **Also make cloze cards** to add, for each word, a second card from Anki's Cloze type (its own note type, *JimakuKasane cloze*) with the word blanked in its line; the main note type is unchanged, so earlier imports keep updating.

**Back up** on the notebook page downloads one file (`jimaku-kasane-backup-<date>.json`) with the whole notebook and its screenshots, learned words, notes, saved lines, history, offsets and settings. The Jimaku key is never in it, nor are lookups that can be fetched again. **Restore** reads such a file and merges it: nothing is deleted, sightings you already have aren't added twice, learned words are combined, and your current notes, settings and offsets are kept (only missing ones are filled in). A file that fails any check changes nothing. One backup holds up to 256 MB (roughly 4,500 screenshots).

### Study mode

A popup switch. The video **pauses as each line ends** and keeps the line on screen to read. Press play to continue, or `R` to hear it again. Skipping ahead doesn't trigger it, and it's not used for live Whisper lines (they arrive after being spoken).

### Listening practice

A popup switch. The Japanese line stays **hidden; hold `H` to see it**. With study mode also on, the line appears by itself when the video pauses at its end: listen first, then check.

---

## Controls reference

### Keys on the video page

The keys work whether focus is on the page or inside the player's iframe, and are ignored while you type in a text field. They're only taken while Japanese subtitles are loaded.

| Key | Action |
|---|---|
| `[` / `]` | Subtitles 0.1 s earlier / later |
| `Shift` + `[` / `]` | 1 s earlier / later |
| `\` | Reset offset to 0 |
| `R` | Replay the current line (twice quickly: the line before) |
| `L` | Loop the current line (again: stop) |
| `S` | Save the current line for review |
| hold `H` | Show the line (listening practice) |
| `W` | Select a word of the line with the keyboard (focus must be in the video's frame) |
| `←` / `→`, `Enter` | While selecting: move to another word, open its card |
| `Esc` | Close the dictionary card; while selecting, leave the selection |
| click a word | Dictionary card |

### Toolbar badge

| Badge | Meaning |
|---|---|
| `JP` (green) | Japanese subtitles loaded (Jimaku, your file or the page's own track) |
| `AI` (purple) | Lines transcribed by Whisper |
| `…` (grey) | Looking up the episode, or preparing ahead with no lines yet |
| `!` (red) | Needs you: no Jimaku key, nothing found and the server is off, or an error. Hover for the reason |
| (none) | Switched off, or nothing to do on this page |

### Popup

The popup follows the system's light or dark theme. From top to bottom:

| Part | What |
|---|---|
| **Now watching** | Episode, source (Jimaku / Whisper AI / page / your file), file name and line count, and the **Auto:** line (show, season, episode, file, inherited offset). With nothing to show: the reason and what to do next |
| **Jimaku file**, **Check Jimaku again**, **Stop preparing (use live)** | In the same card, when they apply: pick another file, look again, or transcribe your tab live |
| **Show Japanese subtitles** / **Enabled on &lt;site&gt;** | Switch everything off, or untick to switch off only this site (e.g. YouTube). Off means nothing is shown, looked up or listened to. The first box also shows unticked on a tab whose episode has no file on Jimaku yet |
| **Study** | **Study mode** / **Listening practice** (see [Learning tools](#learning-tools)), **Saved for review** / **Export for Anki** / **Clear** (see [Save for review](#save-for-review--anki-s)), the notebook, and **New words this episode**: the planned words with reading, meaning and level |
| **Timing** | Offset buttons and **Auto-sync timing** (see [Timing](#timing-and-auto-sync)), **Compare with Whisper** / **Copy report** (see [Compare mode](#compare-mode-whisper-accuracy)). Hidden until subtitles are loaded |
| **Load a file manually** | Your own `.srt` / `.ass` |
| **Shortcuts** | The keys on the video page |
| **History** | Last 15 episodes: where the subtitles came from (Jimaku / Whisper / your file / the page's own subtitles), the offset used and when. Click one to reopen the episode |
| **Settings** | Grouped Source / Appearance / Vocabulary; see below |

---

## Settings

Popup → **Settings**:

| Setting | Default | What |
|---|---|---|
| Jimaku API key | (none) | Needed for automatic subtitles |
| Prepare ahead | on | The Whisper fallback uses the minimized copy (on) or your own tab live (off) |
| Japanese line → Text size | Normal | Small / Normal / Large / Larger (×0.8 to ×1.5 of the automatic size) |
| Japanese line → Height | Under the English subs | A little higher / Higher / Much higher (5 / 10 / 20 % of the video height) |
| Japanese line → Dark box | off | Translucent box behind the text for busy scenes |
| Japanese line → Furigana | off | Readings above kanji: hard words only (follows *Underline words harder than*) or all |
| Underline words harder than | N2 | N3 / N2 / N1 / Off |

Everything is stored in Chrome's local storage and applies immediately.

---

## Compare mode (Whisper accuracy)

To measure how good the Whisper fallback is, open an episode that **does** have a Jimaku file, start the server, and click **Compare with Whisper**. Whisper transcribes alongside (its lines aren't shown) and the popup scores it against the real file:

```
Whisper vs this file: 42 lines, 980 chars · error rate 18.2% (before name correction 21.0%) · timing off by 0.31s (median)
```

- **Error rate** is the character error rate. Punctuation, spaces and bracketed speaker names are ignored, and it's scored per stretch of continuous listening, so skipped parts don't count.
- **Before name correction** shows whether the LLM correction step helps.
- **Copy report** copies a Markdown table of every compared episode.

---

## Privacy

- Audio is analysed **in memory on your computer** (voice detection, auto-sync) and not stored, with one opt-in exception: **Keep each logged line's sound in the notebook** (popup → Settings → Vocabulary, off by default). When on, the last seconds of the video's sound are held in memory only, and the part that belongs to a line the notebook logs is saved with that line in the extension's IndexedDB on your computer (about 32 KB per second, as a WAV). It goes nowhere else; it is in the Anki export and in a backup file when you make one. Turn it off and nothing new is kept; Delete in the notebook removes a line's clip with its last word.
- With the Whisper server, audio goes only to `127.0.0.1` (your own Mac), and the server binds to localhost only.
- The extension makes network requests to only two services:
  - **AniList**, for the show lookup (only page titles that look like an episode, on pages with a video) and, when you group the notebook by genre, the genres of shows already in it (their AniList ids only).
  - **Jimaku**, for subtitles, with your key.
- The dictionary is offline.
- Saved lines, history, offsets and settings stay in Chrome's local storage. The study notebook and its screenshots stay in the extension's IndexedDB on your computer. There are no accounts, analytics or LLM keys. A [backup](#study-notebook-automatic) is a file you download yourself, without your Jimaku key; it isn't encrypted and contains your screenshots, line clips (if you kept any), watch history and page addresses.
- Permissions: *all sites* (the subtitle overlay runs on any video page, and the notebook screenshots the tab you're watching; Chrome shows the same "all sites" warning either way), tab capture and offscreen (auto-sync), unlimited storage (notebook screenshots).

---

## Limits

- **Chrome only** for audio features (Safari has no `tabCapture`/`offscreen`). The tooling can build for Safari, but that build is untested.
- The page title must contain the episode number (`Ep 44`, `Episode 44` or `- 44`). Otherwise the popup says so and you can load a file manually.
- Players that draw their own subtitles without a text track (e.g. Netflix) aren't read. A video's own Japanese track is used only when the player exposes one.
- Release-day episodes need the local server (Apple Silicon). Whisper makes mistakes, especially with names, music and overlapping speech.
- Words are split by [kuromoji](https://github.com/takuyaa/kuromoji.js) (a Japanese grammar parser), so names stay whole (久美子 shows as a name, not 美) and kana words find their dictionary form (あきらめない → 諦める). Still expect some oddities:
  - names the parser doesn't know split up (黄前 → 黄 + 前); the pieces aren't underlined;
  - a few everyday words are on Waller's N1 list (e.g. 俺) and get underlined;
  - the first line after the extension wakes takes a second or two to split (the parser's dictionary loads).
- Clicking words works in fullscreen when the player makes its own box fullscreen (most players, including Kwik). If a player makes the bare `<video>` fullscreen, lines still show but can't be clicked; leave fullscreen to look words up.
- `R`, `L`, `S`, `H`, `[`, `]` and `\` are taken while subtitles are loaded (`L` not with live lines), `W` while a line is on screen, and `←`, `→`, `Enter` and `Esc` only while selecting words; a site that uses those keys loses them then.
- The extension is about 66 MB: the ONNX runtime for the voice detector, the offline dictionary and the word splitter's dictionary.

---

## Troubleshooting

| Symptom | Try |
|---|---|
| Nothing appears after updating the extension | Reload the video tab (an old tab keeps the disconnected copy) |
| Badge `!`, "No Jimaku key" | Settings → paste the key → Save |
| "No Japanese subtitles on Jimaku … yet" | Start the server for Whisper, or wait: it re-checks every 30 min (or press **Check Jimaku again**) |
| Preparing ahead but no lines after a minute | The popup should say "copy is playing at m:ss". If it says the copy didn't start, it has switched to live. Check the server is running (`/health`) |
| Japanese line consistently early or late | Let auto-sync finish (popup status), or nudge with `[` / `]`; the show remembers it |
| Words aren't clickable | Run `npm run build` (builds the dictionary), ↻ the extension, reload the tab |
| A site's own keys stopped working | Those keys are taken while subtitles are loaded; switch the extension off for that site |

---

## Development

```
extension/   Chrome MV3 extension (TypeScript, WXT): see extension/README.md
server/      Local Python service: MLX Whisper + LangGraph (see server/README.md)
scripts/     build-dict.mjs: JMdict + JLPT lists → extension/public/dict/ (generated, not committed)
             make-icons.mjs: docs/assets/logo.svg → extension icons + social preview
e2e/         Playwright: real extension in Chromium, fake sites, mocked AniList/Jimaku/server,
             a speech-over-music clip for audio tests
docs/        ARCHITECTURE, DECISIONS, ROADMAP, MANUAL_CHECKS; archive/ holds the old test plan and run log
```

| Command | What |
|---|---|
| `npm run dev` | Chrome with the extension, hot reload |
| `npm run build` | Dictionary (if needed) + production build → `extension/dist/chrome-mv3` |
| `npm run dict` | Build the dictionary only (downloads cached in `data/cache/dict/`; works offline once built) |
| `npm run lint` | ESLint for the extension, tests and scripts |
| `npm run typecheck` | `tsc` for extension + tests |
| `npm run test:e2e` | Full suite, parallel, dot output (~4 min; audio tests run one at a time) |
| `npm run test:e2e:changed` | Only specs touched by uncommitted changes |
| `npm run test:e2e:failed` | Only last run's failures |
| `npm run test:e2e:full` | One line per test, for PR logs |
| `cd server && uv run pytest` | Server tests (fake Whisper, AniList and Ollama) |

First time only: `npx playwright install chromium`.
- Conventions (branches, conventional commits, one Playwright spec per PR): [AGENTS.md](AGENTS.md).
- Tests: the Playwright specs are the test cases (`npx playwright test --list`); the ones that need a real site are in [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md). Each PR carries its own test output.
- Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- What building this taught me for my final year project (disaster-resilience RAG over time and place): [docs/LEARNINGS.md](docs/LEARNINGS.md).

---

## Status

| Phase | State |
|---|---|
| 0 Scaffold | done |
| 1 Overlay, parser, offsets, AniList + Jimaku auto-load, the video's own Japanese track | done |
| 3a Audio auto-sync (VAD, no click) | done; checked on real episodes |
| 3b Whisper + LangGraph fallback, live drafts, prepare ahead | done; checked on a real episode. The prepare-ahead fixes and Ollama correction still need a manual check |
| 2 Learner features: dictionary + level underlines, replay, save/Anki, study mode, listening practice, style settings, badge, history | built; manual check pending |
| 4 Evaluation: compare mode (CER, timing) | built; real runs pending |
| Later | furigana (planned separately), audio clips on Anki cards, Safari |

Work lands through pull requests, one per feature, each with its own Playwright spec. Roadmap: [docs/ROADMAP.md](docs/ROADMAP.md).

---

## Credits

- Dictionary: [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html) © Electronic Dictionary Research and Development Group, CC BY-SA 4.0, via [jmdict-simplified](https://github.com/scriptin/jmdict-simplified).
- Example sentences: [Tatoeba](https://tatoeba.org) (Tanaka Corpus), CC BY 2.0 FR, via jmdict-simplified.
- JLPT levels: Jonathan Waller's lists, via [yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab), CC BY-SA 4.0.
- Word splitting: [kuromoji.js](https://github.com/takuyaa/kuromoji.js) (Apache-2.0) with the IPADIC dictionary (© NAIST, BSD-style license).
- Logo and icons: `docs/assets/logo.svg` (rendered by `node scripts/make-icons.mjs`).
- Voice detection: [Silero VAD](https://github.com/snakers4/silero-vad), MIT.
- Subtitles: [Jimaku](https://jimaku.cc) and its uploaders. Show data: [AniList](https://anilist.co).
- Speech recognition: [Whisper](https://github.com/openai/whisper) via [MLX](https://github.com/ml-explore/mlx-examples). Pipeline: [LangGraph](https://github.com/langchain-ai/langgraph). Name correction: [Ollama](https://ollama.com).

## License

[MIT](LICENSE) © 2026 bryant-leung. Third-party parts keep their own licenses: Silero VAD, ONNX Runtime and sql.js (MIT, bundled); kuromoji.js (Apache-2.0) and IPADIC (BSD-style), bundled from npm at build time; JMdict and the JLPT lists (CC BY-SA 4.0) and Tatoeba example sentences (CC BY 2.0 FR), downloaded at build time, not in this repo.

## Disclaimer

Personal learning tool. It does not host, download or redistribute video. Subtitle files are fetched from their public source at runtime for personal use.
