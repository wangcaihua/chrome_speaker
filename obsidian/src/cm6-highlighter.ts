import { StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';
import { ChromeReaderHighlighter } from './shared-bridge';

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

function pushClampedDecoration(
  items: Array<{ from: number; to: number; mark: Decoration }>,
  range: HighlightRange | null,
  docLen: number,
  mark: Decoration
): void {
  if (!range) return;
  const from = Math.max(0, Math.min(range.from, docLen));
  const to = Math.max(from, Math.min(range.to, docLen));
  if (to > from) items.push({ from, to, mark });
}

export const readerHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    decorations = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setReaderHighlightEffect)) {
        const { sentence, word } = effect.value;
        const docLen = tr.state.doc.length;
        const items: Array<{ from: number; to: number; mark: Decoration }> = [];
        pushClampedDecoration(items, sentence, docLen, sentenceMark);
        pushClampedDecoration(items, word, docLen, wordMark);
        items.sort((a, b) => a.from - b.from || a.to - b.to);
        const builder = new RangeSetBuilder<Decoration>();
        for (const it of items) builder.add(it.from, it.to, it.mark);
        return builder.finish();
      }
    }
    return decorations;
  },
  provide: (f) => EditorView.decorations.from(f)
});

const WORD_SCROLL_THROTTLE_MS = 250;
const VALID_THEMES = new Set(['amber', 'sky', 'mint', 'lavender', 'rose']);
const CM6_SCROLL_KEYS = ['PageUp', 'PageDown', 'Home', 'End'];

function clearDocThemeAttrs(doc: Document | null | undefined): void {
  if (doc?.documentElement) {
    doc.documentElement.removeAttribute('data-cr-theme');
    doc.documentElement.removeAttribute('data-cr-dark');
  }
}

export class CM6Highlighter {
  private activeView: EditorView | null = null;
  private autoCenterEnabled = true;
  private lastSentence: HighlightRange | null = null;
  private lastWord: HighlightRange | null = null;
  private lastAutoScrollAt = 0;
  private scrollTargetWin: Window | null = null;
  private themedDocs = new Set<Document>();
  private readonly scrollTracker: {
    attach: (win?: Window | null) => void;
    detach: (resetPause?: boolean) => void;
    clear: () => void;
    isPaused: () => boolean;
    isWatching: () => boolean;
  };

  constructor(onUserScrollStateChange?: (paused: boolean) => void) {
    this.scrollTracker = ChromeReaderHighlighter.createUserScrollPauseTracker!({
      keys: CM6_SCROLL_KEYS,
      isEnabled: () => this.autoCenterEnabled,
      onStateChange: onUserScrollStateChange || (() => {})
    });
  }

  private applyThemeToDoc(doc: Document | null | undefined, normalizedTheme: string): void {
    if (!doc?.documentElement) return;
    doc.documentElement.setAttribute('data-cr-theme', normalizedTheme);
    if (doc.body?.classList?.contains('theme-dark')) {
      doc.documentElement.setAttribute('data-cr-dark', '1');
    } else {
      doc.documentElement.removeAttribute('data-cr-dark');
    }
  }

  applyTheme(themeKey: string, targetDoc?: Document | null): void {
    const normalized = VALID_THEMES.has(themeKey) ? themeKey : 'amber';
    if (targetDoc) this.themedDocs.add(targetDoc);
    if (typeof document !== 'undefined') this.applyThemeToDoc(document, normalized);
    for (const doc of Array.from(this.themedDocs)) {
      if (doc.defaultView?.closed) {
        this.themedDocs.delete(doc);
      } else {
        this.applyThemeToDoc(doc, normalized);
      }
    }
  }

  setAutoCenter(enabled: boolean): void {
    this.autoCenterEnabled = Boolean(enabled);
  }

  isUserScrollPaused(): boolean {
    return this.scrollTracker.isPaused();
  }

  private resolveTargetWindow(view?: EditorView | null): Window | null {
    const ownerWin = ((view || this.activeView)?.dom as HTMLElement | undefined)?.ownerDocument?.defaultView;
    return ownerWin || (typeof window !== 'undefined' ? window : null);
  }

  startWatchingUserScroll(view?: EditorView | null): void {
    const targetWin = this.resolveTargetWindow(view);
    if (!targetWin) return;
    if (this.scrollTracker.isWatching() && this.scrollTargetWin !== targetWin) {
      this.stopWatchingUserScroll();
    }
    this.scrollTargetWin = targetWin;
    this.scrollTracker.attach(targetWin);
  }

  stopWatchingUserScroll(): void {
    this.scrollTargetWin = null;
    if (this.scrollTracker.isWatching()) {
      this.scrollTracker.detach(true);
    }
  }

  applyDocChanges(
    view: EditorView,
    changes: { mapPos: (pos: number, assoc?: number) => number }
  ): void {
    if (this.activeView !== view || typeof changes?.mapPos !== 'function') return;
    const remap = (r: HighlightRange | null): HighlightRange | null => {
      if (!r) return null;
      const from = changes.mapPos(r.from, 1);
      return { from, to: Math.max(from, changes.mapPos(r.to, -1)) };
    };
    this.lastSentence = remap(this.lastSentence);
    this.lastWord = remap(this.lastWord);
  }

  private isViewConnected(view: EditorView | null): view is EditorView {
    return Boolean(view?.dom?.isConnected);
  }

  private clampScrollPos(view: EditorView, pos: number): number {
    return Math.max(0, Math.min(pos, view.state?.doc?.length ?? 0));
  }

  private safeDispatch(view: EditorView, effects: StateEffect<any> | StateEffect<any>[]): void {
    try {
      view.dispatch({ effects });
    } catch (err) {
      console.debug('[ObsidianReader] CM6 dispatch failed:', err);
    }
  }

  highlightSentence(view: EditorView, range: HighlightRange, options: { scroll?: boolean } = {}): void {
    if (this.activeView && this.activeView !== view) this.clear();
    if (!this.isViewConnected(view)) return;
    this.activeView = view;
    this.lastSentence = range;
    this.lastWord = null;

    if (this.scrollTracker.isWatching()) {
      const viewWin = this.resolveTargetWindow(view);
      if (viewWin && viewWin !== this.scrollTargetWin) this.startWatchingUserScroll(view);
    }

    const effects: StateEffect<any>[] = [setReaderHighlightEffect.of({ sentence: range, word: null })];
    if (options.scroll !== false && this.autoCenterEnabled && !this.isUserScrollPaused()) {
      effects.push(EditorView.scrollIntoView(this.clampScrollPos(view, range.from), { y: 'center' }));
      this.lastAutoScrollAt = Date.now();
    }
    this.safeDispatch(view, effects);
  }

  highlightWord(view: EditorView, range: HighlightRange): void {
    if (this.activeView !== view || !this.isViewConnected(view)) return;
    this.lastWord = range;
    const effects: StateEffect<any>[] = [setReaderHighlightEffect.of({ sentence: this.lastSentence, word: range })];
    const now = Date.now();
    if (this.autoCenterEnabled && !this.isUserScrollPaused() && now - this.lastAutoScrollAt >= WORD_SCROLL_THROTTLE_MS) {
      effects.push(EditorView.scrollIntoView(this.clampScrollPos(view, range.from), { y: 'center' }));
      this.lastAutoScrollAt = now;
    }
    this.safeDispatch(view, effects);
  }

  resumeCenteringAndScrollNow(): void {
    this.scrollTracker.clear();
    const target = this.lastWord || this.lastSentence;
    if (target && this.isViewConnected(this.activeView)) {
      this.safeDispatch(
        this.activeView,
        EditorView.scrollIntoView(this.clampScrollPos(this.activeView, target.from), { y: 'center' })
      );
    }
  }

  clear(): void {
    const view = this.activeView;
    this.activeView = null;
    this.lastSentence = null;
    this.lastWord = null;
    if (this.isViewConnected(view)) {
      this.safeDispatch(view, setReaderHighlightEffect.of({ sentence: null, word: null }));
    }
  }

  detachDocument(doc: Document | null | undefined): void {
    if (!doc) return;
    this.themedDocs.delete(doc);
    clearDocThemeAttrs(doc);
    if (doc.defaultView && this.scrollTargetWin === doc.defaultView) {
      this.stopWatchingUserScroll();
    }
    if ((this.activeView?.dom as HTMLElement | undefined)?.ownerDocument === doc) {
      this.clear();
    }
  }

  dispose(): void {
    this.stopWatchingUserScroll();
    this.clear();
    if (typeof document !== 'undefined') clearDocThemeAttrs(document);
    for (const doc of this.themedDocs) clearDocThemeAttrs(doc);
    this.themedDocs.clear();
  }
}
