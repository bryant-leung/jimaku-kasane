# Changelog

Versions follow [semantic versioning](https://semver.org): **patch** (1.0.1) for fixes, **minor** (1.1.0) for new features, **major** (2.0.0) when something you rely on changes in an incompatible way (e.g. the notebook's storage or the Anki note type).

## Unreleased

### Changed
- **Saved lines and words are in the notebook.** S and "Save word" now add to the notebook (export them with its Anki export); the popup's "Saved for review" row is gone. Items you saved before are moved over, and an old backup's saved items too.
- Redesigned popup: a "Now watching" card (episode, source, file, and why there are no subtitles with the next step) on top, then Study and Timing; manual file loading, shortcuts, history and settings (Source / Appearance / Vocabulary) are collapsed. Timing appears once subtitles are loaded.
- "Off on <site>" is now "Enabled on <site>" (ticked = on); your switched-off sites are kept.

### Added
- The popup is wider and has a spring look: a blossom-pink to cream to leaf-green header with Ibuki cut out, cherry blossoms, forsythia and falling petals, a blossoming branch along the bottom, and a rose accent colour. Ibuki is also in the notebook when it is empty, and the notebook has a spring backdrop (blossoming branch, falling petals) with falling sakura petals (still ones if your system reduces motion) and a character in its right margin on windows 1480px or wider.
- **Keep each logged line's sound in the notebook** (popup → Settings → Vocabulary, off by default): the line's audio is saved with its words, plays from a **Play line** button on the notebook card, goes on the Anki card and is in Back up / Restore. Only lines you hear while it is on; audio is stored on your computer (about 32 KB per second) (#79).
- **Review** on the notebook page: a daily queue with a spaced schedule (1 day, then about 2, 4, 8; *Again* returns in 10 minutes), a cap on new words a day (default 10), and a different sighting each time. It is kept in the backup (#77).
- **Also make cloze cards** on the notebook's Anki export: each word gets a second card with the word blanked in its line, in its own note type (#76).
- Your own note per word on the notebook page: saved as you type, shown in list view, found by search, in the Anki export (under the meaning) and in Back up / Restore (#75).
- The popup says how much of an episode's vocabulary you likely know and how many words are worth learning. In the notebook each word can be Known (Learned), Learning or **Ignore**d; an ignored word is no longer logged or underlined (#78).
- **I know this** on the dictionary card: the word loses its underline, stops being logged, and is kept with your learned words. The notebook page can export and import them as a text file, one word per line (#74).
- The popup follows the system's light or dark theme.
- "New words this episode": the planned words with reading, meaning and level.
- Notebook **Back up** and **Restore**: one file with the notebook, screenshots, learned words, saved lines, history, offsets and settings (never the Jimaku key). Restoring merges without deleting or overwriting, and a bad file changes nothing (#73).
- Furigana on the Japanese line: off (default), hard words only (the underlined ones) or every word with kanji (Settings → Appearance).
- The word card lists the N2/N1 grammar points found in the clicked line.
- A Speak button on the word card, using a Japanese voice installed on your computer (never an online one).
- Keyboard word selection: `W`, then `←` / `→`, `Enter` for the card, `Esc` to leave.
- `L` loops the line being shown (or the last one) with the current offset; press it again or seek away to stop. Works with the player in an iframe; not for live Whisper lines (#72).

### Fixed
- The Japanese line sits above the player's own control bar while it shows, so it no longer covers the seek bar or catches clicks meant for it.
- The notebook level filter has N4, N5 and Unlisted (those words no longer show up under Names), and filters that match nothing say so instead of leaving a blank page.
- Hotkeys such as `R` and `S` are no longer taken while typing in a field inside a web component.
- The popup no longer shows a site switch with an empty name on pages such as chrome://.
- Subtitles no longer switch off everywhere after one failed lookup and stay off. They count as off only on a tab whose episode has no file on Jimaku (and no live transcription); other tabs and the next episode load by themselves. If you had switched subtitles off yourself, untick the box once more.

## 1.4.0 — 2026-11-29

Words are judged with the whole line, difficulty follows the published JLPT lists, and the Japanese-only subtitle file is picked by default.

### Changed
- A phrase the splitter cut in two is one clickable word when the line shows it is one dictionary word (手に入れる, 気をつけて, 仕方がない). Names, particles, the explaining ん and words that only look alike in kana (そう|なん is not 遭難) are never joined (#65).
- Word difficulty is the JLPT level from the published N5–N1 lists, not a score of our own; the card, notebook sorting and the episode plan use the level. Old notebook entries keep their stored score, which is ignored (#65).
- When Jimaku has several files, Japanese-only files come before ones that also hold Chinese or English (`[CHS, JPN]`, `JP&CHS`, `简日`, `日英`, bilingual); a bilingual file is still used when it is the only one (#66).

### Fixed
- Jimaku files named `第N話` match their episode, and a file that states another episode (`第79話`, `S06E01`) is dropped; a guessed number (a year, "Part 2") never drops a file (#67, #68).
- Japanese words such as 一日中 are no longer read as Japanese plus Chinese when ranking Jimaku files (#68).

### Development
- `npm run test:live` checks sync on real episodes with a hand-launched Chrome; it is not part of CI or `npm run test:e2e` (#67).

## 1.3.0 — 2026-11-29

Timing that keeps itself right: auto-sync re-checks all episode, ignores opening and ending songs, follows cuts and seeks, logs its changes with Undo, and never overrides your own timing.

### Changed
- The popup lists the timing changes made for you (auto-sync, re-checks, cuts, the Sync button) with how sure each was, each with Undo; Undo pauses auto-sync for the file, and "Resume auto-sync" hands it back (also after you nudge the timing yourself) (#58).
- After a big seek (30 s or more), auto-sync checks the timing where you landed within about a minute, since the stretch you skipped may hold a cut; replaying lines changes nothing (#56).
- Videos cut differently from the subtitle file (a recap, an ad break, a longer opening): auto-sync notices the timing change in the last 90 s of audio and keeps an offset per part of the episode, switching as you play or seek across the cut (#55).
- Sync ignores opening and ending songs: a stretch of almost unbroken voice that fits a gap the subtitle file leaves (no lines for the song) is left out of the alignment, so dialogue isn't lined up against the singing. Files with lyric lines or rapid dialogue are left alone (#54).
- Auto-sync keeps re-checking the timing for the whole episode on everything heard, and replaces it only when a different answer is found twice in a row; an answer fooled by the opening song is corrected once enough dialogue has played. The Sync button's answer is re-checked the same way, and so is a file synced earlier when you open it again (#53).
- "Show Japanese subtitles" follows detection: unticked when no subtitle file is found, ticked when one loads (#51).
- When Jimaku has several subtitle files for an episode, the best one loads: signs- or songs-only tracks, other languages, whole-season batches and files far smaller than the rest come last, and the file named with the episode and the fuller one come first. The popup lists the others under "Jimaku file" to switch to, and the one you pick loads first the next time you open that episode (#59).

### Fixed
- Steadier test suite: tests wait for the page to have the lines before pressing keys, screenshots tolerate JPEG noise, and pointer moves made before a video is attached count as possibly over it (#57, #60, #61, #63).
- Auto-sync after a page reload hears the reloaded page (it ignored its audio as another video's) (#62).
- Opening another file in the tab stops the previous file's auto-sync, also when the new file isn't auto-synced (#62).
- Pressing Sync hands the timing back to auto-sync, even after you set it yourself, and auto-sync carries on when the button finds nothing (#62).
- The Sync button no longer closes the offscreen page while live transcription, compare mode or the prepared copy use it (#62).
- Auto-sync keeps track of its sessions across a service-worker restart, so results, a nudge's pause and tab close still reach them (#62).
- A nudge made while auto-sync is working out or starting a sync always wins (#62).
- A cut found earlier in the episode than one already known keeps that one (#62).
- The first notebook screenshot after subtitles load is cropped to the video (#62).
- Setting the timing yourself ([ / ] / ±0.1s) stops auto-sync for that file, so its late answer can't overwrite yours; kept across restarts (#52, #53).
- Reloading the page during auto-sync no longer leaves it listening to nothing; closing the tab ends it (#53).
- Auto-sync no longer goes deaf when subtitles are switched off and on (or a file loads just after "no subtitles found" switched them off), or when the player starts muted (#53).

## 1.2.0 — 2026-11-14

Smarter words: a difficulty score from real-use frequency, show-aware picking, screenshots from the video itself, and finished lines only in live transcription.

### Changed
- Difficulty score: what's hard is decided by how often a word is really used (wordfreq), with the JLPT level as a nudge; the card and notebook show the score instead of "common"/"rare" (#46).
- Show-aware word picking: each episode's hard words are ranked before it plays and the top N (setting, default 40) are logged; terms made up for the show are left out (#45).
- Live transcription shows each line once, finished, instead of a draft that changes while the line is spoken; drafts are a setting now, off by default (#44).

### Fixed
- Notebook screenshots come from the video's own picture: they work while you're in another tab and never show the player's controls (falls back to a tab screenshot when a site doesn't allow it) (#43).
- Text in brackets (speaker labels （久美子）, readings like 北宇治(きたうじ)) is never underlined or logged; うじ was being logged as 氏 (#42).
- A notebook card without a screenshot shows a slim note instead of an empty frame (#42).
- Notebook screenshots no longer show the player's control bar: they wait until the pointer has left the video alone for 3 s; words you click reuse the line's clean frame instead of a shot of the paused player with the card open (#41).

## 1.1.0 — 2026-11-14

The notebook becomes a study tool: one card per word, sorting, grouping, topics, jump to scene and bulk actions.

### Notebook
- One card per word: sightings across episodes are merged ("Seen in N episodes"), with a strip to flip between them (#35).
- Sort: most seen, hardest first, newest, reading (あいう), episode order; group by show or not at all (#35).
- Search matches hiragana and katakana to each other (#35).
- Group by episode, level, type or part of speech; compact list view (#36).
- Group by topic (JMdict subject tags: music, baseball, food…) or by anime genre (AniList, cached) (#37).
- Jump to scene: opens the episode at 2 s before the line (#38).
- Bulk actions (select, then mark learned / delete / export) and a stats line (#39).
- Steadier test suite: the Whisper "skip ahead" test waits longer under load; the helper copy's lines skip notebook work early (#36).
- Anki export: one note per word. Notes from a 1.0.0 export of a word met in several episodes aren't matched; delete those in Anki if you re-export (#35).

## 1.0.0 — 2026-11-14

First versioned release. Everything up to PR #33.

### Subtitles and timing
- Japanese line under the English hardsub on streaming sites (also in cross-origin player iframes and fullscreen), loaded automatically from Jimaku via AniList, or from a file, the page's own track, or local Whisper transcription (live or prepared ahead in a hidden copy).
- Auto-sync from the video's audio (on-device voice detection), remembered per file and per show; steadier between episodes: a change of more than 0.5 s must be confirmed twice, and only small manual corrections are learned, per show (#25).
- Compare mode (Whisper vs a real file), toolbar badge, history.

### Learning tools
- Click any word for an offline JMdict card (JLPT level, meanings), with example sentences from Tatoeba and other lines from this episode (#27); works in fullscreen (#24, #32).
- Word splitting with kuromoji: names stay whole (久美子), kana words find their dictionary form (#26).
- Underlines only for genuinely challenging words: not pronouns, interjections, loanwords or words built from kanji you know; niche words one level easier included (#33).
- Replay (`R`), save (`S`) with Anki text export, study mode, listening practice, style settings.

### Study notebook
- Words and 126 N2/N1 grammar patterns harder than your level are logged by themselves with their line and a screenshot of the video (#28, #30, #32).
- Notebook page: by show and episode, search, filters, learned, delete (#29).
- Export as an Anki deck (.apkg) with the screenshots on the cards (#31).
