import { StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';

export interface HighlightRange {
  from: number;
  to: number;
}

export interface ReaderHighlightPayload {
  sentence: HighlightRange | null;
  word: HighlightRange | null;
}

export const setReaderHighlightEffect = StateEffect.define<ReaderHighlightPayload>();

const sentenceMark = Decoration.mark({ class: 'cr-cm-sentence' });
const wordMark = Decoration.mark({ class: 'cr-cm-word' });

export const readerHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    decorations = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setReaderHighlightEffect)) {
        const { sentence, word } = effect.value;
        const docLen = tr.state.doc.length;
        const items: Array<{ from: number; to: number; mark: Decoration }> = [];

        if (sentence) {
          const from = Math.max(0, Math.min(sentence.from, docLen));
          const to = Math.max(from, Math.min(sentence.to, docLen));
          if (to > from) {
            items.push({ from, to, mark: sentenceMark });
          }
        }
        if (word) {
          const from = Math.max(0, Math.min(word.from, docLen));
          const to = Math.max(from, Math.min(word.to, docLen));
          if (to > from) {
            items.push({ from, to, mark: wordMark });
          }
        }

        // RangeSetBuilder requires decorations sorted by `from` ascending
        items.sort((a, b) => a.from - b.from || a.to - b.to);
        const builder = new RangeSetBuilder<Decoration>();
        for (const it of items) {
          builder.add(it.from, it.to, it.mark);
        }
        return builder.finish();
      }
    }
    return decorations;
  },
  provide: (f) => EditorView.decorations.from(f)
});

const USER_SCROLL_PAUSE_MS = 6000;
const WORD_SCROLL_THROTTLE_MS = 250;
const VALID_THEMES = new Set(['amber', 'sky', 'mint', 'lavender', 'rose']);

/**
 * CodeMirror 6 dual-layer highlighter mirroring ChromeReaderHighlighter's
 * behavior: sentence + word highlights, viewport centering, and 6s pause on user scroll.
 */
export class CM6Highlighter {
  private activeView: EditorView | null = null;
  private autoCenterEnabled = true;
  private userScrollPausedUntil = 0;
  private userScrollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSentence: HighlightRange | null = null;
  private lastWord: HighlightRange | null = null;
  private lastAutoScrollAt = 0;
  private listeningScroll = false;
  private readonly onUserScrollStateChange: (paused: boolean) => void;

  private readonly onUserInteract = () => {
    if (!this.autoCenterEnabled) return;
    const wasPaused = this.isUserScrollPaused();
    this.userScrollPausedUntil = Date.now() + USER_SCROLL_PAUSE_MS;
    if (this.userScrollTimer) clearTimeout(this.userScrollTimer);
    this.userScrollTimer = setTimeout(() => {
      this.userScrollPausedUntil = 0;
      this.userScrollTimer = null;
      this.onUserScrollStateChange(false);
    }, USER_SCROLL_PAUSE_MS);
    if (!wasPaused) {
      this.onUserScrollStateChange(true);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End') {
      this.onUserInteract();
    }
  };

  constructor(onUserScrollStateChange?: (paused: boolean) => void) {
    this.onUserScrollStateChange = onUserScrollStateChange || (() => {});
  }

  applyTheme(themeKey: string): void {
    const normalized = VALID_THEMES.has(themeKey) ? themeKey : 'amber';
    document.documentElement.setAttribute('data-cr-theme', normalized);
    const isDark = document.body.classList.contains('theme-dark');
    if (isDark) {
      document.documentElement.setAttribute('data-cr-dark', '1');
    } else {
      document.documentElement.removeAttribute('data-cr-dark');
    }
  }

  setAutoCenter(enabled: boolean): void {
    this.autoCenterEnabled = Boolean(enabled);
  }

  isUserScrollPaused(): boolean {
    return Date.now() < this.userScrollPausedUntil;
  }

  startWatchingUserScroll(): void {
    if (this.listeningScroll) return;
    this.listeningScroll = true;
    window.addEventListener('wheel', this.onUserInteract, { passive: true });
    window.addEventListener('touchmove', this.onUserInteract, { passive: true });
    window.addEventListener('keydown', this.onKeyDown, { passive: true });
  }

  stopWatchingUserScroll(): void {
    if (!this.listeningScroll) return;
    this.listeningScroll = false;
    window.removeEventListener('wheel', this.onUserInteract);
    window.removeEventListener('touchmove', this.onUserInteract);
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.userScrollTimer) {
      clearTimeout(this.userScrollTimer);
      this.userScrollTimer = null;
    }
    this.userScrollPausedUntil = 0;
    this.onUserScrollStateChange(false);
  }

  private isViewConnected(view: EditorView | null): view is EditorView {
    return Boolean(view && view.dom && view.dom.isConnected);
  }

  private clampScrollPos(view: EditorView, pos: number): number {
    const docLen = view.state?.doc?.length ?? 0;
    return Math.max(0, Math.min(pos, docLen));
  }

  highlightSentence(view: EditorView, range: HighlightRange, options: { scroll?: boolean } = {}): void {
    if (this.activeView && this.activeView !== view) {
      this.clear();
    }
    if (!this.isViewConnected(view)) {
      return;
    }
    this.activeView = view;
    this.lastSentence = range;
    this.lastWord = null;

    const effects: StateEffect<any>[] = [
      setReaderHighlightEffect.of({ sentence: range, word: null })
    ];
    if (options.scroll !== false && this.autoCenterEnabled && !this.isUserScrollPaused()) {
      const safePos = this.clampScrollPos(view, range.from);
      effects.push(EditorView.scrollIntoView(safePos, { y: 'center' }));
      this.lastAutoScrollAt = Date.now();
    }
    try {
      view.dispatch({ effects });
    } catch {
      // Editor view may be detached or mid-update
    }
  }

  highlightWord(view: EditorView, range: HighlightRange): void {
    if (this.activeView !== view) return;
    if (!this.isViewConnected(view)) return;
    this.lastWord = range;
    const effects: StateEffect<any>[] = [
      setReaderHighlightEffect.of({ sentence: this.lastSentence, word: range })
    ];
    const now = Date.now();
    if (
      this.autoCenterEnabled &&
      !this.isUserScrollPaused() &&
      now - this.lastAutoScrollAt >= WORD_SCROLL_THROTTLE_MS
    ) {
      const safePos = this.clampScrollPos(view, range.from);
      effects.push(EditorView.scrollIntoView(safePos, { y: 'center' }));
      this.lastAutoScrollAt = now;
    }
    try {
      view.dispatch({ effects });
    } catch {
      // Editor view may be detached or mid-update
    }
  }

  resumeCenteringAndScrollNow(): void {
    if (this.userScrollTimer) {
      clearTimeout(this.userScrollTimer);
      this.userScrollTimer = null;
    }
    this.userScrollPausedUntil = 0;
    this.onUserScrollStateChange(false);

    const target = this.lastWord || this.lastSentence;
    if (target && this.isViewConnected(this.activeView)) {
      const safePos = this.clampScrollPos(this.activeView, target.from);
      try {
        this.activeView.dispatch({
          effects: EditorView.scrollIntoView(safePos, { y: 'center' })
        });
      } catch {
        // Editor view may be detached or mid-update
      }
    }
  }

  clear(): void {
    const view = this.activeView;
    this.activeView = null;
    this.lastSentence = null;
    this.lastWord = null;
    if (this.isViewConnected(view)) {
      try {
        view.dispatch({
          effects: setReaderHighlightEffect.of({ sentence: null, word: null })
        });
      } catch {
        // Editor view may already be detached/destroyed
      }
    }
  }

  dispose(): void {
    this.stopWatchingUserScroll();
    this.clear();
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.removeAttribute('data-cr-theme');
      document.documentElement.removeAttribute('data-cr-dark');
    }
  }
}
