import { activeCues, currentCue, REPLAY_LEAD_S, type Cue } from './cue';
import { DEFAULT_SUB_STYLE, type SubStyle } from './subs';
import { furigana, isMarked, levelLabel, levelTitle, type Token, type WordMatch } from './dict';
import { japaneseVoice } from './speech';

/** Word lookup, provided by the content script (the dictionary lives in the background). */
export interface WordTools {
  segment(text: string): Promise<Token[]>;
  lookup(text: string, start: number): Promise<WordMatch | null>;
  /** Underline words harder than N`markAbove` (0 = off). */
  markAbove: number;
  /** "Save" in the card: the word, its reading and meaning, and the line it's in. */
  saveWord?(word: { word: string; reading?: string; meaning?: string; line: string }): void;
  /** Words you know, as the notebook logs them: not underlined. */
  known: ReadonlySet<string>;
  /** "I know this" in the card. */
  markKnown?(word: string): void;
}

/** Shown before subtitles load: nothing, so pages without Japanese subs look untouched. */
export const READY_TEXT = '';
const BADGE_MS = 1500;
/** Whisper lines below this confidence are styled as unsure. */
const UNSURE_BELOW = 0.5;
const MEDIA_EVENTS = ['timeupdate', 'seeked', 'seeking', 'play', 'pause', 'ratechange', 'loadedmetadata', 'ended', 'emptied'] as const;
/** A loop ends when the video is further than this before or after its line: you seeked away. */
const LOOP_SLACK_S = 2;

const CSS = `
/* Small, in the strip under the burned-in English subs (which sit just above the bottom edge). */
.wrap { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end;
  align-items: center; padding: 0 4% calc(1.2% + var(--jpsub-raise, 0%) + var(--jpsub-clear, 0px)); box-sizing: border-box; }
.subs { text-align: center; white-space: pre-line; color: #fff;
  font: 600 var(--jpsub-size, 16px)/1.25 "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif;
  text-shadow: 0 0 4px #000, 0 0 3px #000, 0 0 2px #000; }
.subs > div + div { margin-top: 0.1em; }
/* Listening practice: hidden until revealed (H held, or paused at a line's end in study mode). */
.subs.hide { visibility: hidden; }
/* Optional dark box behind each line (style setting). */
.subs.box > div { display: table; margin-left: auto; margin-right: auto; padding: 0.05em 0.4em; border-radius: 4px;
  background: rgba(0, 0, 0, 0.6); }
/* Machine-transcribed lines the model wasn't sure about. */
.subs > div.unsure { opacity: 0.7; font-style: italic; }
/* Draft of a line still being spoken. */
.subs > div.partial { opacity: 0.85; }
/* Words: clickable for the dictionary; ones likely new to you get a faint dotted underline. */
.w { pointer-events: auto; cursor: pointer; border-radius: 3px; }
.w:hover { background: rgba(255, 255, 255, 0.2); }
.w.mark { text-decoration: underline dotted rgba(255, 255, 255, 0.8); text-decoration-thickness: 1.5px;
  text-underline-offset: 0.2em; }
.w rt { font-size: 0.55em; font-weight: 500; line-height: 1.1; user-select: none; }
/* Keyboard word selection. */
.w.sel, .w:focus-visible { outline: 2px solid #ffd54f; outline-offset: 1px; background: rgba(255, 213, 79, 0.25); }
.card:focus-visible, .card button:focus-visible { outline: 2px solid #ffd54f; outline-offset: -2px; }
.card button:disabled { opacity: 0.6; cursor: default; }
.card { pointer-events: auto; position: relative; max-width: min(92%, 30em); margin-bottom: 0.6em;
  max-height: 60vh; overflow-y: auto;
  padding: 0.6em 2.2em 0.6em 0.8em; border-radius: 8px; background: rgba(18, 18, 18, 0.95); color: #fff;
  text-align: left; font: 400 max(13px, calc(var(--jpsub-size, 16px) * 0.9))/1.45 system-ui, "Hiragino Sans", sans-serif;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5); }
.card .head { font-size: 1.25em; font-weight: 700; }
.card .reading { margin-left: 0.5em; font-weight: 400; opacity: 0.85; }
.card .tag { margin-left: 0.6em; padding: 0 0.4em; border-radius: 4px; font-size: 0.75em; vertical-align: middle;
  background: #455a64; }
.card .tag.hard { background: #b26a00; }
.card ol { margin: 0.3em 0 0; padding-left: 1.4em; }
.card .pos { opacity: 0.6; font-size: 0.85em; }
.card .also { margin-top: 0.35em; opacity: 0.8; font-size: 0.9em; }
.card .note { margin-top: 0.35em; opacity: 0.85; font-size: 0.9em; font-style: italic; }
.card .ex { margin-top: 0.45em; font-size: 0.9em; }
.card .ex h4 { margin: 0; font-size: 0.8em; font-weight: 600; opacity: 0.6; text-transform: uppercase; letter-spacing: 0.04em; }
.card .ex .ja { margin-top: 0.15em; }
.card .ex .en { opacity: 0.7; font-size: 0.9em; }
.card .ex button { display: block; width: 100%; margin-top: 0.15em; padding: 0; border: 0; background: none; color: inherit;
  font: inherit; text-align: left; cursor: pointer; }
.card .ex button:hover .ja { text-decoration: underline; }
.card .ex .t { opacity: 0.6; margin-right: 0.5em; font-variant-numeric: tabular-nums; }
.card .save, .card .speak { margin: 0.4em 0.4em 0 0; padding: 0.15em 0.7em; border: 1px solid rgba(255, 255, 255, 0.5);
  border-radius: 4px; background: none; color: #fff; font: inherit; font-size: 0.85em; cursor: pointer; }
.card .grammar b { margin-right: 0.4em; }
.card .close { position: absolute; top: 0.3em; right: 0.4em; border: 0; background: none; color: #fff;
  font-size: 1.1em; cursor: pointer; opacity: 0.7; }
.badge { position: absolute; top: 8px; right: 8px; padding: 4px 8px; border-radius: 4px;
  font: 600 14px/1 system-ui, sans-serif; color: #fff; background: rgba(0, 0, 0, 0.7); }
.badge[hidden] { display: none; }
`;

/**
 * One overlay per frame, bound to the frame's main video.
 * The host is a manual popover so it lives in the top layer; it is re-shown after
 * fullscreen changes so it stacks above the fullscreen element. While fullscreen it also moves
 * inside the fullscreen element: Chrome makes everything else inert, so words couldn't be clicked.
 */
export class Overlay {
  private host: HTMLDivElement | null = null;
  private subsEl: HTMLDivElement | null = null;
  private badgeEl: HTMLDivElement | null = null;
  private video: HTMLVideoElement | null = null;
  private cues: Cue[] | null = null;
  private maxLines: number | undefined;
  private offset = 0;
  private raf = 0;
  private badgeTimer: ReturnType<typeof setTimeout> | undefined;
  private lastRendered: string | null = null;
  private words: WordTools | null = null;
  private readonly segments = new Map<string, Promise<Token[]>>();
  private wrapEl: HTMLDivElement | null = null;
  private card: HTMLDivElement | null = null;
  private pausedByCard = false;
  /** Keyboard word selection: the selected word and what had focus before. */
  private selection: { word: HTMLElement; back: Element | null } | null = null;
  private pausedBySelection = false;
  private studyMode = false;
  private style: SubStyle = DEFAULT_SUB_STYLE;
  private listenMode = false;
  private revealed = false;
  /** Study mode paused at a line's end: show it so you can check what you heard. */
  private revealedByStudy = false;
  /** The line study mode paused after: kept on screen until you play or seek. */
  private held: Cue | null = null;
  /** The line being looped (L). */
  private looped: Cue | null = null;
  /** Video time at the previous render, to notice a line ending during playback. */
  private prevTime: number | null = null;
  private readonly resize = new ResizeObserver(() => this.position());
  private controlsTimer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    const reposition = () => this.position();
    window.addEventListener('scroll', reposition, { passive: true, capture: true });
    window.addEventListener('resize', reposition);
    // Window capture: runs before the page's document listeners, so a player can't also seek on ← →.
    window.addEventListener('keydown', (e) => this.onSelectionKey(e), true);
    // The card closes with Esc or a click anywhere else (clicking another word opens that one).
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.card) this.dismissCard();
    }, true);
    document.addEventListener('pointerdown', (e) => {
      if (!this.card && !this.selection) return;
      const path = e.composedPath();
      if ((this.card && path.includes(this.card)) || path.some((n) => n instanceof HTMLElement && n.classList.contains('w'))) return;
      this.closeCard(true);
    }, true);
    // Voices load late: refresh an open card's Speak button when they arrive.
    window.speechSynthesis?.addEventListener('voiceschanged', () => {
      const b = this.card?.querySelector<HTMLButtonElement>('.speak');
      if (b) updateSpeak(b);
    });
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
      document.addEventListener(ev, () => {
        this.mount();
        this.raise();
        this.position();
      });
    }
  }

  get attachedVideo(): HTMLVideoElement | null {
    return this.video;
  }

  attach(video: HTMLVideoElement | null): void {
    if (video === this.video) return;
    this.stopLoop();
    this.detachVideo();
    this.video = video;
    if (!video) {
      clearInterval(this.controlsTimer);
      this.host?.remove();
      this.host = this.subsEl = this.badgeEl = this.wrapEl = this.card = null;
      this.selection = null;
      this.pausedByCard = this.pausedBySelection = false;
      return;
    }
    this.ensureHost();
    for (const ev of MEDIA_EVENTS) video.addEventListener(ev, this.onMedia);
    this.resize.observe(video);
    this.position();
    this.render();
    if (!video.paused) this.loop();
    // Player controls fade in and out on their own schedule: re-check now and then.
    clearInterval(this.controlsTimer);
    this.controlsTimer = setInterval(() => this.position(), 400);
  }

  /** `maxLines`: show only the newest N active lines (live transcription). */
  setCues(cues: Cue[] | null, maxLines?: number): void {
    this.cues = cues;
    this.maxLines = maxLines;
    const l = this.looped;
    // A track still filling up re-sends its lines: only losing the looped one counts as a change.
    if (l && (maxLines || !cues?.some((c) => c.start === l.start && c.end === l.end && c.text === l.text))) this.stopLoop();
    this.render();
  }

  /** Size, height, background and furigana of the line. */
  setStyle(style: SubStyle): void {
    const redraw = style.furigana !== this.style.furigana;
    this.style = style;
    this.position();
    if (redraw) {
      this.lastRendered = null;
      this.render();
    }
  }

  /** Listening practice: hide the line until `reveal(true)`. */
  setListenMode(on: boolean): void {
    this.listenMode = on;
    this.applyHidden();
  }

  reveal(on: boolean): void {
    this.revealed = on;
    this.applyHidden();
  }

  private applyHidden(): void {
    this.subsEl?.classList.toggle('hide', this.listenMode && !this.revealed && !this.revealedByStudy);
  }

  /** Study mode: pause when a line ends (real subtitle files only; live lines arrive late). */
  setStudyMode(on: boolean): void {
    this.studyMode = on;
  }

  /** Turns word lookup on (or off with null); re-renders with the new marking. */
  setWords(words: WordTools | null): void {
    this.words = words;
    this.lastRendered = null;
    this.render();
  }

  setOffset(seconds: number, badgeText?: string): void {
    const moved = seconds !== this.offset;
    this.offset = seconds;
    if (moved && this.looped && this.video) {
      if (this.looped.end + seconds <= 0) this.stopLoop();
      // A big offset change moves the line away from the video's time: follow it, don't count it as a seek.
      else if (this.outsideLoop(this.video.currentTime)) this.rewindLoop();
    }
    this.render();
    if (badgeText) this.flash(badgeText);
  }

  /** Repeats the line on screen (or the last one) until called again. Not for live lines. */
  toggleLoop(): void {
    if (this.looped) return this.stopLoop();
    const v = this.video;
    if (!v || !this.cues || this.maxLines) return;
    const line = this.held ?? currentCue(this.cues, v.currentTime, this.offset);
    // A line over before the video starts would rewind to 0 on every frame.
    if (!line || line.end + this.offset <= 0) return;
    this.looped = line;
    this.held = null;
    this.rewindLoop();
    if (v.paused) void v.play().catch(() => {});
    this.flash('Looping line');
  }

  stopLoop(): void {
    if (!this.looped) return;
    this.looped = null;
    this.flash('Loop off');
  }

  private rewindLoop(): void {
    this.video!.currentTime = Math.max(0, this.looped!.start + this.offset - REPLAY_LEAD_S);
  }

  private outsideLoop(t: number): boolean {
    const { start, end } = this.looped!;
    return t < start + this.offset - LOOP_SLACK_S || t > end + this.offset + LOOP_SLACK_S;
  }

  private checkLoop(): void {
    const v = this.video!;
    if (!this.looped) return;
    if (this.outsideLoop(v.currentTime)) return this.stopLoop();
    // `ended`: the line runs to (or past) the end of the video.
    if (!v.ended && (v.paused || v.currentTime < this.looped.end + this.offset)) return;
    const ended = v.ended;
    this.rewindLoop();
    if (ended) void v.play().catch(() => {});
  }

  /** A short note in the corner of the video ("Offset +0.5s", "Saved: …"). */
  flash(text: string): void {
    if (!this.badgeEl) return;
    const badge = this.badgeEl;
    badge.textContent = text;
    badge.hidden = false;
    clearTimeout(this.badgeTimer);
    this.badgeTimer = setTimeout(() => (badge.hidden = true), BADGE_MS);
  }

  private readonly onMedia = (e: Event) => {
    if (e.type === 'emptied') this.stopLoop(); // same element, another video
    if (e.type === 'seeking') this.held = null;
    if (e.type === 'play') {
      // Still paused: a late event from a play we've since paused (W or a word click right after resuming).
      if (!this.video?.paused) {
        if (this.card || this.selection) this.closeCard(false); // you pressed play: the card's done
        this.pausedByCard = this.pausedBySelection = false;
      }
      this.held = null;
      if (this.revealedByStudy) {
        this.revealedByStudy = false;
        this.applyHidden();
      }
      this.loop();
    }
    this.render();
  };

  private detachVideo(): void {
    if (!this.video) return;
    for (const ev of MEDIA_EVENTS) this.video.removeEventListener(ev, this.onMedia);
    this.resize.unobserve(this.video);
    cancelAnimationFrame(this.raf);
  }

  /** Renders every frame while playing; timeupdate alone is only ~4 Hz. */
  private loop(): void {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      this.render();
      if (this.video && !this.video.paused) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private ensureHost(): void {
    if (this.host) return;
    const host = document.createElement('div');
    host.setAttribute('data-jpsub-overlay', '');
    host.setAttribute('popover', 'manual');
    Object.assign(host.style, {
      position: 'fixed',
      inset: 'auto',
      margin: '0',
      padding: '0',
      border: '0',
      background: 'transparent',
      overflow: 'visible',
      pointerEvents: 'none',
      zIndex: '2147483647',
    } satisfies Partial<CSSStyleDeclaration>);

    // Built with DOM APIs, not innerHTML, so it works on Trusted Types pages.
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    const subs = document.createElement('div');
    subs.className = 'subs';
    subs.setAttribute('role', 'status');
    subs.setAttribute('aria-label', 'Japanese subtitles');
    const badge = document.createElement('div');
    badge.className = 'badge';
    badge.hidden = true;
    wrap.append(subs);
    root.append(style, wrap, badge);

    this.host = host;
    this.mount();
    this.subsEl = subs;
    this.wrapEl = wrap;
    this.applyHidden();
    this.badgeEl = badge;
    this.lastRendered = null;
    this.raise();
  }

  /**
   * Places the host where it can be clicked: inside the fullscreen element when that holds the
   * video (a fullscreen <video> itself can't hold children: lines still show, clicks can't reach them).
   */
  private mount(): void {
    const host = this.host;
    if (!host) return;
    const fs = document.fullscreenElement;
    const parent = fs && !(fs instanceof HTMLMediaElement) && this.video && fs.contains(this.video) ? fs : document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
  }

  /** (Re)enters the top layer so the overlay stacks above anything shown before it. */
  private raise(): void {
    const host = this.host;
    if (!host || typeof host.showPopover !== 'function') return;
    try {
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    } catch {
      // Not connected or popover unsupported: stays a fixed-position element.
    }
  }

  private position(): void {
    if (!this.host || !this.video) return;
    const r = this.video.getBoundingClientRect();
    Object.assign(this.host.style, {
      top: `${r.top}px`,
      left: `${r.left}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    const size = Math.max(12, Math.round(((r.height * 0.032) * this.style.scale) / 100));
    this.host.style.setProperty('--jpsub-size', `${size}px`);
    // Padding % is of the width; convert the raise (% of height) to px.
    this.host.style.setProperty('--jpsub-raise', `${Math.round((r.height * this.style.raise) / 100)}px`);
    this.host.style.setProperty('--jpsub-clear', `${this.controlsHeight(r)}px`);
    this.subsEl?.classList.toggle('box', this.style.box);
  }

  /**
   * Height of the player's own control bar when it's showing over the bottom of the video, so the
   * line sits above it instead of covering the seek bar. Finds the tallest wide, visible element
   * over the video's bottom edge that isn't the video or one of its ancestors (the host ignores clicks).
   */
  private controlsHeight(r: DOMRect): number {
    const video = this.video!;
    const x = r.left + r.width / 2;
    const y = Math.min(r.bottom, innerHeight) - 4;
    let top = Infinity;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === video || el.contains(video) || el === this.host) continue;
      const b = el.getBoundingClientRect();
      if (b.width < r.width * 0.5 || b.top < r.top + r.height * 0.5) continue;
      let shown = true;
      for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.1 || cs.display === 'none') shown = false;
      }
      if (shown) top = Math.min(top, b.top);
    }
    return top === Infinity ? 0 : Math.max(0, Math.round(r.bottom - top + 4));
  }

  /** Study mode: a line just ended during normal playback (not a seek) → pause. */
  private checkLineEnd(): void {
    const v = this.video!;
    const t = v.currentTime;
    const prev = this.prevTime;
    this.prevTime = t;
    if (!this.studyMode || this.looped || !this.cues || this.maxLines || v.paused || prev === null) return;
    if (t <= prev || t - prev > 0.5) return; // seeked or stalled: not "reached the end"
    const ended = this.cues.find((c) => !c.partial && c.end + this.offset > prev && c.end + this.offset <= t);
    if (!ended) return;
    v.pause();
    this.held = ended;
    this.revealedByStudy = true; // listened; now check it
    this.applyHidden();
    this.flash('Study mode: paused after the line. Play to continue, R to hear it again');
  }

  private render(): void {
    if (!this.subsEl || !this.video) return;
    this.checkLoop();
    this.checkLineEnd();
    const active = this.cues ? activeCues(this.cues, this.video.currentTime - this.offset) : [];
    if (this.held && !active.includes(this.held)) active.unshift(this.held); // study mode: keep the line to read
    const shown = this.maxLines ? active.slice(-this.maxLines) : active;
    const lines: { text: string; unsure: boolean; partial: boolean }[] = this.cues
      ? shown.map((c) => ({
          text: c.text,
          // Drafts are expected to be rough; only finished lines get the "unsure" style.
          unsure: !c.partial && c.confidence !== undefined && c.confidence < UNSURE_BELOW,
          partial: !!c.partial,
        }))
      : READY_TEXT
        ? [{ text: READY_TEXT, unsure: false, partial: false }]
        : [];
    const key = lines.map((l) => `${l.unsure ? '?' : ''}${l.partial ? '~' : ''}${l.text}`).join('\u0000');
    if (key === this.lastRendered) return;
    this.lastRendered = key;
    if (this.selection && !this.card) this.leaveSelection(false); // its word is about to be replaced
    this.subsEl.replaceChildren(
      ...lines.map(({ text, unsure, partial }) => {
        const line = document.createElement('div');
        line.textContent = text;
        if (partial) line.className = 'partial';
        if (unsure) {
          line.className = 'unsure';
          line.title = 'Transcribed by Whisper, low confidence';
        }
        if (this.words && !partial) void this.decorate(line, text, key);
        return line;
      }),
    );
  }

  /** Splits a shown line into clickable words once the dictionary answers (if it's still shown). */
  private async decorate(line: HTMLDivElement, text: string, key: string): Promise<void> {
    const words = this.words!;
    if (!this.segments.has(text)) {
      if (this.segments.size > 200) this.segments.clear();
      this.segments.set(text, words.segment(text).catch(() => []));
    }
    const tokens = await this.segments.get(text)!;
    if (this.lastRendered !== key || !line.isConnected || !tokens.length) return;
    const parts: Node[] = [];
    let at = 0;
    for (const t of tokens) {
      if (t.start > at) parts.push(document.createTextNode(text.slice(at, t.start)));
      const span = document.createElement('span');
      const marked = isMarked(t, text, words.markAbove) && !(t.word && words.known.has(t.word));
      span.className = marked ? 'w mark' : 'w';
      const surface = text.slice(t.start, t.start + t.length);
      const mode = this.style.furigana;
      if (t.reading && (mode === 'all' || (mode === 'hard' && marked))) {
        for (const [part, reading] of furigana(surface, t.reading)) {
          if (!reading) {
            span.append(part);
            continue;
          }
          const ruby = el('ruby', '', part);
          ruby.append(el('rt', '', reading));
          span.append(ruby);
        }
      } else span.textContent = surface;
      span.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.openCard(text, t.start);
      });
      parts.push(span);
      at = t.start + t.length;
    }
    if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
    line.replaceChildren(...parts);
  }

  /** W selects a word of the shown line; ← → move, Enter opens its card, Esc (or W) leaves. */
  private onSelectionKey(e: KeyboardEvent): void {
    if (!e.isTrusted || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const from = e.composedPath()[0];
    if (from instanceof HTMLElement && (from.isContentEditable || from.matches('input, textarea, select'))) return;
    // Card open: its buttons get the keys; Esc is handled with the card's own.
    if (this.card) return;
    // Focus went elsewhere (Tab, a page script): selection is over; leave focus where it is.
    if (this.selection && this.host?.shadowRoot?.activeElement !== this.selection.word) {
      this.selection.back = null;
      this.leaveSelection(false);
    }
    const sel = this.selection;
    const words = [...(this.subsEl?.querySelectorAll<HTMLElement>('.w') ?? [])];
    if (!sel) {
      if (e.code !== 'KeyW' || e.repeat || !words[0] || !this.video || this.subsEl!.classList.contains('hide')) return;
      const back = document.activeElement;
      if (!this.select(words[0], back)) return;
      if (!this.video.paused) {
        this.video.pause(); // the line must stay while you move along it
        this.pausedBySelection = true;
      }
    } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      const next = words[words.indexOf(sel.word) + (e.code === 'ArrowRight' ? 1 : -1)];
      if (next) this.select(next, sel.back);
    } else if (e.key === 'Enter') {
      if (!e.repeat) sel.word.click();
    } else if (e.key === 'Escape' || e.code === 'KeyW') this.leaveSelection(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** Focuses `word`; false when it can't take focus (outside a fullscreen <video>). */
  private select(word: HTMLElement, back: Element | null): boolean {
    word.tabIndex = -1;
    word.focus({ preventScroll: true });
    if (this.host?.shadowRoot?.activeElement !== word) return false;
    this.unmarkSelection();
    word.classList.add('sel');
    word.setAttribute('aria-current', 'true');
    this.selection = { word, back };
    return true;
  }

  private unmarkSelection(): void {
    const word = this.selection?.word;
    word?.classList.remove('sel');
    word?.removeAttribute('aria-current');
    word?.removeAttribute('tabindex');
  }

  /** Ends keyboard selection and gives focus back; `resume` plays again if selecting paused the video. */
  private leaveSelection(resume: boolean): void {
    const sel = this.selection;
    if (!sel) return;
    this.unmarkSelection();
    this.selection = null;
    (this.host?.shadowRoot?.activeElement as HTMLElement | null)?.blur();
    if (sel.back instanceof HTMLElement && sel.back !== document.body && sel.back.isConnected) {
      sel.back.focus({ preventScroll: true });
    }
    if (resume && this.pausedBySelection && this.video?.paused) void this.video.play().catch(() => {});
    this.pausedBySelection = false;
  }

  /** Esc or ✕: back to the selected word when the card was opened from the keyboard. */
  private dismissCard(): void {
    const word = this.selection?.word;
    if (!word?.isConnected) return this.closeCard(true);
    this.card?.remove();
    this.card = null;
    word.focus({ preventScroll: true });
  }

  private async openCard(text: string, start: number): Promise<void> {
    const v = this.video;
    if (!this.words || !this.wrapEl || !v) return;
    if (!v.paused) {
      v.pause();
      this.pausedByCard = true;
    }
    // Opened with Enter on the selected word (a click with the mouse ends the selection).
    const selected = this.selection?.word;
    const fromKeys = !!selected && this.host?.shadowRoot?.activeElement === selected;
    if (selected && !fromKeys) {
      this.pausedByCard ||= this.pausedBySelection; // the card now owes the resume
      this.leaveSelection(false);
    }
    const match = await this.words.lookup(text, start);
    if (!this.wrapEl || (fromKeys && this.selection?.word !== selected)) return; // selection left meanwhile
    this.card?.remove();
    const card = el('div', 'card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Dictionary');
    const close = el('button', 'close', '✕');
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dismissCard();
    });
    card.append(close);
    // Enter and Space belong to the card's buttons, not the page's player.
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
    });
    const first = match?.entries[0];
    if (match?.name) {
      // 久美子: a name, not 久 + 美 + 子. Its meaning as an ordinary word (滝 = waterfall) follows.
      const head = el('div', 'head', text.slice(start, start + match.length));
      head.append(el('span', 'reading', match.name.reading), el('span', 'tag', match.name.label));
      card.append(head);
      if (first) card.append(el('div', 'pos', 'As a word:'));
    }
    if (!match || !first) {
      if (!match?.name) card.append(el('div', 'head', text.slice(start, start + (match?.length ?? 1))), el('div', '', 'No dictionary entry.'));
    } else {
      // Words usually written in kana are shown that way, with the kanji as a hint.
      const kanaFirst = first.u === 1 || !first.k.length;
      const head = el('div', 'head', (kanaFirst ? first.r[0] : first.k[0]) ?? match.term);
      head.append(el('span', 'reading', kanaFirst ? (first.k[0] ? `(${first.k[0]})` : '') : (first.r[0] ?? '')));
      // JLPT level from the published lists; "common" or "rare" for words on none.
      const tag = el('span', levelLabel(first) === 'rare' ? 'tag hard' : 'tag', levelLabel(first));
      tag.title = levelTitle(first);
      head.append(tag);
      const senses = el('ol');
      for (const [pos, gloss] of first.s.slice(0, 3)) {
        const li = el('li', '', gloss);
        if (pos) li.append(' ', el('span', 'pos', `(${pos})`));
        senses.append(li);
      }
      card.append(head, senses);
      if (first.n) card.append(el('div', 'note', first.n));
      if (this.words.saveWord) {
        const save = el('button', 'save', 'Save');
        save.setAttribute('aria-label', 'Save word');
        const words = this.words;
        save.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.selection) card.focus(); // a disabled button drops keyboard focus
          words.saveWord!({
            word: first.k[0] ?? first.r[0] ?? match.term,
            reading: first.r[0],
            meaning: first.s.slice(0, 2).map(([, g]) => g).join(' / '),
            line: text,
          });
          save.textContent = 'Saved';
          save.disabled = true;
        });
        card.append(save);
      }
      if (this.words.markKnown && !match.name) {
        const word = (first.u ? first.r[0] : first.k[0]) ?? first.r[0] ?? match.term;
        const known = el('button', 'save known', this.words.known.has(word) ? 'Known' : 'I know this');
        known.disabled = this.words.known.has(word);
        const words = this.words;
        known.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.selection) card.focus();
          words.markKnown!(word);
          known.textContent = 'Known';
          known.disabled = true;
        });
        card.append(known);
      }
      const others = match.entries.slice(1, 3);
      if (others.length) {
        card.append(
          el('div', 'also', `Also: ${others.map((e) => `${e.k[0] ?? e.r[0]}（${e.r[0]}）${e.s[0]?.[1] ?? ''}`).join(' · ')}`),
        );
      }
      if (first.x?.length) {
        const ex = el('div', 'ex');
        ex.setAttribute('aria-label', 'Example sentences');
        ex.append(el('h4', '', 'Examples'));
        for (const [ja, en] of first.x) ex.append(el('div', 'ja', ja), el('div', 'en', en));
        card.append(ex);
      }
    }
    const spoken = match?.name?.reading ?? first?.r[0] ?? text.slice(start, start + (match?.length ?? 1));
    const speak = el('button', 'speak');
    updateSpeak(speak);
    speak.addEventListener('click', (e) => {
      e.stopPropagation();
      const voice = japaneseVoice(speechSynthesis.getVoices());
      if (!voice) return updateSpeak(speak);
      const u = new SpeechSynthesisUtterance(spoken);
      u.voice = voice;
      u.lang = 'ja-JP';
      speechSynthesis.cancel(); // pressing twice restarts, doesn't queue
      speechSynthesis.speak(u);
    });
    card.append(speak);
    if (match?.grammar?.length) {
      const gr = el('div', 'ex grammar');
      gr.setAttribute('aria-label', 'Grammar in this line');
      gr.append(el('h4', '', 'Grammar in this line'));
      for (const p of match.grammar) {
        const row = el('div');
        row.append(el('b', '', p.pattern), el('span', 'tag', `N${p.level}`), ' ', el('span', 'en', p.meaning));
        gr.append(row);
      }
      card.append(gr);
    }
    if (match?.episode?.length) {
      // Other lines with this word: click one to hear it in context.
      const ep = el('div', 'ex');
      ep.setAttribute('aria-label', 'In this episode');
      ep.append(el('h4', '', 'In this episode'));
      for (const line of match.episode) {
        const b = el('button');
        const at = Math.max(0, line.start + this.offset);
        b.append(el('span', 't', `${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, '0')}`), el('span', 'ja', line.text));
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.video) this.video.currentTime = at;
          this.closeCard(true);
        });
        ep.append(b);
      }
      card.append(ep);
    }
    this.wrapEl.insertBefore(card, this.subsEl);
    this.card = card;
    if (fromKeys) {
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
    }
  }

  /** Closes the card (and any selection); `resume` plays again if they paused the video. */
  private closeCard(resume: boolean): void {
    this.card?.remove();
    this.card = null;
    if (resume && this.pausedByCard && this.video?.paused) void this.video.play().catch(() => {});
    this.pausedByCard = false;
    this.leaveSelection(resume);
  }
}

/** The Speak button's label: off, with the reason, when no Japanese voice is installed. */
function updateSpeak(button: HTMLButtonElement): void {
  const ok = !!japaneseVoice(window.speechSynthesis?.getVoices() ?? []);
  button.disabled = !ok;
  button.textContent = ok ? 'Speak' : 'Speak (no Japanese voice installed)';
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
