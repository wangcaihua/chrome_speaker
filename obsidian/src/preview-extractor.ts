import { MarkdownView } from 'obsidian';
import { ChromeReaderExtractor } from './shared-bridge';

export const PREVIEW_NON_CONTENT_SELECTOR =
  '.mod-header, .metadata-container, .frontmatter, .frontmatter-container, .mod-footer, .embedded-backlinks';

export type PreviewRangeBuilder = (
  start: number,
  end: number,
  sentence?: any,
  sentenceIdx?: number
) => Range[];

export function getPreviewContainer(mdView: MarkdownView): HTMLElement | null {
  const container = mdView.previewMode?.containerEl;
  if (!container) return null;
  if (typeof container.querySelector === 'function') {
    const sizer =
      container.querySelector('.markdown-preview-sizer') ||
      container.querySelector('.markdown-preview-view');
    if (sizer) return sizer as HTMLElement;
  }
  return container;
}

export function isPreviewChromeBlock(el: any): boolean {
  if (!el || el.nodeType !== 1) return true;
  if (typeof el.matches === 'function') {
    try {
      if (el.matches(PREVIEW_NON_CONTENT_SELECTOR)) return true;
    } catch {
      // Ignore invalid selector in stub environments
    }
  }
  const cls = typeof el.className === 'string' ? el.className : '';
  return /\b(mod-header|metadata-container|frontmatter|frontmatter-container|mod-footer|embedded-backlinks)\b/.test(
    cls
  );
}

export function collectPreviewContentElements(
  previewRoot: HTMLElement,
  startTarget?: Node | null
): HTMLElement[] {
  const rawChildren = Array.from(previewRoot.childNodes || []).filter(
    (n: any) => n && n.nodeType === 1 && !isPreviewChromeBlock(n)
  ) as HTMLElement[];

  if (!startTarget || rawChildren.length === 0) {
    return rawChildren;
  }

  const startIdx = rawChildren.findIndex(
    (child) =>
      child === startTarget ||
      (typeof child.contains === 'function' && child.contains(startTarget))
  );
  if (startIdx >= 0) {
    return rawChildren.slice(startIdx);
  }
  return rawChildren;
}

/**
 * Scan childNodes backwards in O(1) typical time to locate the last non-chrome content block.
 */
export function findLastPreviewContentElement(previewRoot: HTMLElement): HTMLElement | null {
  const children = previewRoot.childNodes || [];
  for (let i = children.length - 1; i >= 0; i--) {
    const node = children[i] as any;
    if (node && node.nodeType === 1 && !isPreviewChromeBlock(node)) {
      return node as HTMLElement;
    }
  }
  return null;
}

export function createSelectionFromRange(range: Range, text = ''): any {
  return {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => text
  };
}

export function extractPreviewElementsOrFull(
  previewContainer: HTMLElement,
  startTarget: Node | null,
  settings: Record<string, any>,
  extractor: any = ChromeReaderExtractor
): any {
  const contentEls = collectPreviewContentElements(previewContainer, startTarget);
  if (contentEls.length > 0 && typeof extractor.extractFromElements === 'function') {
    const res = extractor.extractFromElements(contentEls, settings);
    if (res && res.sentences && res.sentences.length > 0) {
      return res;
    }
  }

  const fullRange = document.createRange();
  fullRange.selectNodeContents(previewContainer);
  return extractor.extractFromSelection(
    createSelectionFromRange(fullRange, previewContainer.textContent || ''),
    settings
  );
}

/**
 * Create a live DOM Range builder for Reading View sentences with virtual-scroll
 * relocation fallback. Safely resolves local sentence index even when a global
 * `sentenceIdx` is passed for continuation batches.
 */
export function createPreviewRangeBuilder(
  segments: any[],
  allSentences: any[],
  extractor: any = ChromeReaderExtractor
): PreviewRangeBuilder {
  const relocatedCache = new WeakMap<object, any[]>();
  return (start: number, end: number, sentence?: any, sentenceIdx?: number): Range[] => {
    let ranges: Range[] = extractor.buildDomRanges(segments, start, end);
    if (ranges.length > 0 || !sentence) return ranges;

    const cached = relocatedCache.get(sentence);
    if (cached && cached.some((seg) => seg && seg.node && seg.node.isConnected)) {
      ranges = extractor.buildDomRanges(cached, start, end);
      if (ranges.length > 0) return ranges;
    }

    if (typeof extractor.relocateSentenceSegments === 'function') {
      const idx =
        typeof sentenceIdx === 'number' && allSentences[sentenceIdx] === sentence
          ? sentenceIdx
          : allSentences.indexOf(sentence);
      const prevText = idx > 0 && allSentences[idx - 1] ? allSentences[idx - 1].text : '';
      const nextText =
        idx >= 0 && idx + 1 < allSentences.length && allSentences[idx + 1]
          ? allSentences[idx + 1].text
          : '';
      const nearY = typeof window !== 'undefined' ? (window.innerHeight || 0) / 2 : 400;
      const relocated = extractor.relocateSentenceSegments(sentence, {
        prevText,
        nextText,
        nearY
      });
      if (Array.isArray(relocated) && relocated.length > 0) {
        relocatedCache.set(sentence, relocated);
        return extractor.buildDomRanges(relocated, start, end);
      }
    }
    return [];
  };
}

/**
 * Extract readable sentences strictly after `(endNode, endOffset)` up to the last
 * non-chrome content block in `previewContainer`, avoiding footer/backlinks chrome.
 */
export function extractPreviewContinuation(
  previewContainer: HTMLElement | null,
  endNode: Node | null,
  endOffset: number,
  settings: Record<string, any>,
  extractor: any = ChromeReaderExtractor
): any | null {
  if (!previewContainer || !endNode) return null;
  const endNodeAny = endNode as any;
  if (endNodeAny.isConnected === false) return null;
  if (typeof previewContainer.contains === 'function' && !previewContainer.contains(endNode)) {
    return null;
  }

  const lastContentEl = findLastPreviewContentElement(previewContainer);
  let afterRange: Range;
  try {
    afterRange = document.createRange();
    const maxOff =
      endNode.nodeType === 3
        ? (endNode.nodeValue || '').length
        : endNode.childNodes.length;
    afterRange.setStart(endNode, Math.min(endOffset, maxOff));
    if (lastContentEl && typeof afterRange.setEndAfter === 'function') {
      afterRange.setEndAfter(lastContentEl);
    } else {
      afterRange.setEnd(previewContainer, previewContainer.childNodes.length);
    }
    if (afterRange.collapsed) return null;
  } catch (err) {
    console.warn('[ObsidianReader] Failed to build preview continuation range:', err);
    return null;
  }

  const rest = extractor.extractFromSelection(createSelectionFromRange(afterRange, ''), settings);
  if (!rest || !Array.isArray(rest.sentences) || rest.sentences.length === 0) {
    return null;
  }
  return rest;
}
