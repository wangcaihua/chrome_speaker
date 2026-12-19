import { ChromeReaderSkipRules, ChromeReaderSplitter } from './shared-bridge';

export interface MarkdownSentence {
  text: string;
  docStart: number;
  docEnd: number;
  /** Maps each character index in `text` to its exact offset in the source Markdown document. */
  charMap: number[];
}

export interface MarkdownExtractResult {
  sentences: MarkdownSentence[];
  skippedStats: Record<string, number>;
}

interface TextSegment {
  text: string;
  charMap: number[];
}

const INLINE_CODE_SYMBOL_RE =
  ChromeReaderSkipRules.INLINE_CODE_SYMBOL_RE || /[{}[\]();=<>$/\\|+*&^%~@#]|::|->|=>/;
const isCodeLikeInlineSnippet =
  ChromeReaderSkipRules.isCodeLikeInlineSnippet ||
  ((inner: string) => inner.length > 18 || INLINE_CODE_SYMBOL_RE.test(inner));

function addStat(stats: Record<string, number>, key: string): void {
  stats[key] = (stats[key] || 0) + 1;
}

const isTableSeparatorLine = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed.includes('|') && /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmed);
};
const isTableRowLine = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.includes('|');
};
const isHorizontalRule = (line: string): boolean => /^\s*(?:[-*_]\s*){3,}$/.test(line);

function findBalancedClose(line: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 1;
  for (let j = openIdx + 1; j < line.length; j++) {
    const ch = line[j];
    if (ch === '\\' && j + 1 < line.length) {
      j += 1;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh && --depth === 0) return j;
  }
  return -1;
}

function skipInlineCodeSpan(line: string, j: number): number {
  let ticks = 1;
  while (j + ticks < line.length && line[j + ticks] === '`') ticks++;
  const closeTick = line.indexOf('`'.repeat(ticks), j + ticks);
  return closeTick !== -1 ? closeTick + ticks : -1;
}

function findClosingDoubleDelimiter(
  line: string,
  openIdx: number,
  delim: '**' | '__' | '~~' | '=='
): number {
  const len = line.length;
  if (openIdx + 2 >= len || /\s/.test(line[openIdx + 2])) return -1;
  let j = openIdx + 2;
  while (j + 1 < len) {
    if (line[j] === '\\' && j + 1 < len) {
      j += 2;
      continue;
    }
    if (line[j] === '`') {
      const afterCode = skipInlineCodeSpan(line, j);
      if (afterCode !== -1) {
        j = afterCode;
        continue;
      }
    }
    if (line.startsWith(delim, j) && j > openIdx + 2 && !/\s/.test(line[j - 1])) return j;
    j += 1;
  }
  return -1;
}

function findClosingEmphasis(line: string, openIdx: number, marker: '*' | '_'): number {
  const len = line.length;
  if (openIdx + 1 >= len || /\s/.test(line[openIdx + 1]) || line[openIdx + 1] === marker) return -1;
  if (marker === '_' && openIdx > 0 && /[a-zA-Z0-9_]/.test(line[openIdx - 1])) return -1;

  let j = openIdx + 1;
  while (j < len) {
    if (line[j] === '\\' && j + 1 < len) {
      j += 2;
      continue;
    }
    if (line[j] === '`') {
      const afterCode = skipInlineCodeSpan(line, j);
      if (afterCode !== -1) {
        j = afterCode;
        continue;
      }
    }
    if (line[j] === marker) {
      if (line[j + 1] === marker) {
        j += 2;
        continue;
      }
      const prevCh = line[j - 1];
      if (!/\s/.test(prevCh) && prevCh !== marker) {
        if (marker === '_' && j + 1 < len && /[a-zA-Z0-9_]/.test(line[j + 1])) {
          j += 1;
          continue;
        }
        return j;
      }
    }
    j += 1;
  }
  return -1;
}

function hasClosingBlock(
  lines: Array<{ text: string; start: number; end: number }>,
  startIdx: number,
  fullMarkdown: string,
  scannedEndPos: number,
  isClose: (trimmed: string) => boolean
): boolean {
  for (let k = startIdx + 1; k < lines.length; k++) {
    if (isClose(lines[k].text.trim())) return true;
  }
  let p = scannedEndPos;
  const docLen = fullMarkdown.length;
  while (p < docLen) {
    const nl = fullMarkdown.indexOf('\n', p);
    const rawEnd = nl === -1 ? docLen : nl;
    if (isClose(fullMarkdown.slice(p, rawEnd).trim())) return true;
    if (nl === -1) break;
    p = nl + 1;
  }
  return false;
}

function parseLineInline(
  line: string,
  lineDocOffset: number,
  settings: Record<string, any>,
  skippedStats: Record<string, number>,
  isLineStart = true
): TextSegment {
  const outChars: string[] = [];
  const charMap: number[] = [];
  const pushChar = (ch: string, docPos: number) => {
    outChars.push(ch);
    charMap.push(docPos);
  };
  const pushSlice = (start: number, end: number) => {
    for (let k = start; k < end; k++) pushChar(line[k], lineDocOffset + k);
  };

  let i = 0;
  const len = line.length;
  const pendingCloseStar = new Set<number>();
  const pendingCloseUnderscore = new Set<number>();
  const pendingCloseDouble = new Set<number>();

  if (isLineStart) {
    while (i < len && (line[i] === ' ' || line[i] === '\t')) i++;
    while (i < len && line[i] === '>') {
      i++;
      if (i < len && line[i] === ' ') i++;
    }
    for (const prefixRe of [/^\[![^\]]+\][+-]?\s*/, /^#{1,6}\s+/, /^(?:[-*+]\s+(?:\[[ xX]\]\s+)?)/]) {
      const m = line.slice(i).match(prefixRe);
      if (m) i += m[0].length;
    }
    const footnoteDefMatch = line.slice(i).match(/^\[\^[^\]]+\]:\s*/);
    if (footnoteDefMatch) {
      if (settings.skipCitations !== false) {
        addStat(skippedStats, 'citation');
        return { text: '', charMap: [] };
      }
      i += footnoteDefMatch[0].length;
    }
  }

  while (i < len) {
    if (line.startsWith('<!--', i)) {
      const closeIdx = line.indexOf('-->', i + 4);
      if (closeIdx !== -1) {
        i = closeIdx + 3;
        continue;
      }
    }
    if (line.startsWith('%%', i)) {
      const closeIdx = line.indexOf('%%', i + 2);
      if (closeIdx !== -1) {
        i = closeIdx + 2;
        continue;
      }
    }
    if (line.startsWith('![[', i)) {
      const closeIdx = line.indexOf(']]', i + 3);
      if (closeIdx !== -1) {
        if (settings.skipCaptions !== false) addStat(skippedStats, 'caption');
        i = closeIdx + 2;
        continue;
      }
    }
    if (line.startsWith('![', i)) {
      const closeBracket = findBalancedClose(line, i + 1, '[', ']');
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        const closeParen = findBalancedClose(line, closeBracket + 1, '(', ')');
        if (closeParen !== -1) {
          if (settings.skipCaptions !== false) addStat(skippedStats, 'caption');
          else pushSlice(i + 2, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (line.startsWith('[[', i)) {
      const closeIdx = line.indexOf(']]', i + 2);
      if (closeIdx !== -1) {
        const innerStart = i + 2;
        const inner = line.slice(innerStart, closeIdx);
        const pipeIdx = inner.indexOf('|');
        const hashIdx = inner.indexOf('#');
        if (pipeIdx !== -1) pushSlice(innerStart + pipeIdx + 1, closeIdx);
        else if (hashIdx !== -1 && hashIdx + 1 < inner.length) pushSlice(innerStart + hashIdx + 1, closeIdx);
        else pushSlice(innerStart, closeIdx);
        i = closeIdx + 2;
        continue;
      }
    }
    if (line.startsWith('[^', i)) {
      const closeIdx = line.indexOf(']', i + 2);
      if (closeIdx !== -1 && settings.skipCitations !== false) {
        addStat(skippedStats, 'citation');
        i = closeIdx + 1;
        continue;
      }
    }
    if (line[i] === '[') {
      const closeBracket = findBalancedClose(line, i, '[', ']');
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        const closeParen = findBalancedClose(line, closeBracket + 1, '(', ')');
        if (closeParen !== -1) {
          const inner = parseLineInline(line.slice(i + 1, closeBracket), lineDocOffset + i + 1, settings, skippedStats, false);
          for (let k = 0; k < inner.text.length; k++) pushChar(inner.text[k], inner.charMap[k]);
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (line.startsWith('$$', i) && (i === 0 || line[i - 1] !== '\\')) {
      const closeIdx = line.indexOf('$$', i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        if (settings.skipFormula !== false) addStat(skippedStats, 'formula');
        else pushSlice(i + 2, closeIdx);
        i = closeIdx + 2;
        continue;
      }
    }
    if (line[i] === '$' && i + 1 < len && line[i + 1] !== '$' && !/\s/.test(line[i + 1]) && (i === 0 || line[i - 1] !== '\\')) {
      let closeIdx = -1;
      for (let j = i + 1; j < len; j++) {
        if (line[j] === '$' && line[j - 1] !== '\\') {
          if (line[j + 1] === '$') {
            j += 1;
            continue;
          }
          if (!/\s/.test(line[j - 1]) && (j + 1 >= len || !/\d/.test(line[j + 1]))) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx !== -1 && closeIdx > i + 1) {
        if (settings.skipFormula !== false) addStat(skippedStats, 'formula');
        else pushSlice(i + 1, closeIdx);
        i = closeIdx + 1;
        continue;
      }
    }
    if (line[i] === '`') {
      let ticks = 1;
      while (i + ticks < len && line[i + ticks] === '`') ticks++;
      const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks);
      if (closeIdx !== -1) {
        const inner = line.slice(i + ticks, closeIdx);
        if (settings.skipCode !== false && isCodeLikeInlineSnippet(inner)) {
          addStat(skippedStats, 'code');
        } else {
          pushSlice(i + ticks, closeIdx);
        }
        i = closeIdx + ticks;
        continue;
      }
    }

    const twoChar = line.slice(i, i + 2);
    if (twoChar === '**' || twoChar === '__' || twoChar === '~~' || twoChar === '==') {
      if (pendingCloseDouble.has(i)) {
        pendingCloseDouble.delete(i);
        i += 2;
        continue;
      }
      if (i === 0 || line[i - 1] !== '\\') {
        const closeIdx = findClosingDoubleDelimiter(line, i, twoChar);
        if (closeIdx !== -1) {
          pendingCloseDouble.add(closeIdx);
          i += 2;
          continue;
        }
      }
      pushSlice(i, i + 2);
      i += 2;
      continue;
    }

    if ((line[i] === '*' || line[i] === '_') && (i === 0 || line[i - 1] !== '\\')) {
      const marker = line[i] as '*' | '_';
      const pendingSet = marker === '*' ? pendingCloseStar : pendingCloseUnderscore;
      if (pendingSet.has(i)) {
        pendingSet.delete(i);
        i += 1;
        continue;
      }
      const closeIdx = findClosingEmphasis(line, i, marker);
      if (closeIdx !== -1) {
        pendingSet.add(closeIdx);
        i += 1;
        continue;
      }
    }

    if (line[i] === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!$|~]/.test(line[i + 1])) {
      pushChar(line[i + 1], lineDocOffset + i + 1);
      i += 2;
      continue;
    }

    if (line[i] === '<') {
      const tagMatch = line.slice(i).match(/^<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/);
      if (tagMatch) {
        i += tagMatch[0].length;
        continue;
      }
    }

    pushChar(line[i], lineDocOffset + i);
    i += 1;
  }

  return { text: outChars.join(''), charMap };
}

function applyTextSkipRules(
  segment: TextSegment,
  settings: Record<string, any>,
  skippedStats: Record<string, number>
): TextSegment {
  if (!segment.text) return segment;
  const skipRanges = ChromeReaderSkipRules.findSkippedTextRanges(segment.text, settings) || [];
  if (skipRanges.length === 0) return segment;

  const outChars: string[] = [];
  const outMap: number[] = [];
  let cursor = 0;

  for (const r of skipRanges) {
    for (let k = cursor; k < r.start; k++) {
      outChars.push(segment.text[k]);
      outMap.push(segment.charMap[k]);
    }
    if (r.reason) addStat(skippedStats, r.reason);
    cursor = Math.max(cursor, r.end);
  }
  for (let k = cursor; k < segment.text.length; k++) {
    outChars.push(segment.text[k]);
    outMap.push(segment.charMap[k]);
  }

  return { text: outChars.join(''), charMap: outMap };
}

export function extractMarkdownSentences(
  fullMarkdown: string,
  rangeStart = 0,
  rangeEnd = fullMarkdown.length,
  settings: Record<string, any> = {}
): MarkdownExtractResult {
  const skippedStats: Record<string, number> = {};
  const clampedStart = Math.max(0, Math.min(rangeStart, fullMarkdown.length));
  const clampedEnd = Math.max(clampedStart, Math.min(rangeEnd, fullMarkdown.length));
  if (clampedEnd <= clampedStart) return { sentences: [], skippedStats };

  const lines: Array<{ text: string; start: number; end: number }> = [];
  let pos = 0;
  const docLen = fullMarkdown.length;
  while (pos <= docLen) {
    const nlIdx = fullMarkdown.indexOf('\n', pos);
    const rawEnd = nlIdx === -1 ? docLen : nlIdx;
    const hasCr = rawEnd > pos && fullMarkdown.charCodeAt(rawEnd - 1) === 13;
    lines.push({ text: fullMarkdown.slice(pos, hasCr ? rawEnd - 1 : rawEnd), start: pos, end: rawEnd });
    pos = rawEnd + 1;
    if (nlIdx === -1 || pos >= clampedEnd) break;
  }
  const scannedEndPos = Math.min(pos, docLen);

  const blocks: Array<{ text: string; charMap: number[] }> = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inMathBlock = false;
  let idx = 0;

  if (lines.length > 0 && lines[0].text.trim() === '---') {
    for (let j = 1; j < lines.length; j++) {
      const t = lines[j].text.trim();
      if (t === '---' || t === '...') {
        idx = j + 1;
        break;
      }
    }
  }

  while (idx < lines.length) {
    const lineObj = lines[idx];
    const trimmed = lineObj.text.trim();

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        const fc = fenceMatch[1][0];
        const fl = fenceMatch[1].length;
        const hasClose = hasClosingBlock(lines, idx, fullMarkdown, scannedEndPos, (t) => {
          const m = t.match(/^(`{3,}|~{3,})/);
          return Boolean(m && m[1][0] === fc && m[1].length >= fl && t === m[1]);
        });
        if (hasClose) {
          inFence = true;
          fenceChar = fc;
          fenceLen = fl;
          if (lineObj.end >= clampedStart && lineObj.start <= clampedEnd && settings.skipCode !== false) {
            addStat(skippedStats, 'code');
          }
          idx++;
          continue;
        }
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && trimmed === fenceMatch[1]) {
        inFence = false;
        idx++;
        continue;
      }
    }

    if (inFence && settings.skipCode !== false) {
      idx++;
      continue;
    }

    if (!inFence && trimmed.startsWith('$$')) {
      const openIdx = lineObj.text.indexOf('$$');
      if (lineObj.text.indexOf('$$', openIdx + 2) === -1) {
        if (inMathBlock) {
          inMathBlock = false;
          idx++;
          continue;
        }
        const hasClose = hasClosingBlock(
          lines,
          idx,
          fullMarkdown,
          scannedEndPos,
          (t) => t.startsWith('$$') && t.indexOf('$$', 2) === -1
        );
        if (hasClose) {
          inMathBlock = true;
          if (lineObj.end >= clampedStart && lineObj.start <= clampedEnd && settings.skipFormula !== false) {
            addStat(skippedStats, 'formula');
          }
          idx++;
          continue;
        }
      }
    }

    if (inMathBlock && settings.skipFormula !== false) {
      idx++;
      continue;
    }

    if (
      !inFence &&
      !inMathBlock &&
      settings.skipTables !== false &&
      idx + 1 < lines.length &&
      isTableRowLine(lineObj.text) &&
      isTableSeparatorLine(lines[idx + 1].text)
    ) {
      const tableStart = lineObj.start;
      idx += 2;
      while (idx < lines.length && isTableRowLine(lines[idx].text)) idx++;
      if (lines[idx - 1].end >= clampedStart && tableStart <= clampedEnd) {
        addStat(skippedStats, 'table');
      }
      continue;
    }

    if (lineObj.end <= clampedStart) {
      idx++;
      continue;
    }
    if (lineObj.start >= clampedEnd) break;

    if (!trimmed || (!inFence && !inMathBlock && isHorizontalRule(lineObj.text))) {
      idx++;
      continue;
    }

    const sliceStart = Math.max(0, clampedStart - lineObj.start);
    const sliceEnd = Math.min(lineObj.text.length, clampedEnd - lineObj.start);
    if (sliceEnd > sliceStart) {
      const parsed = parseLineInline(
        lineObj.text.slice(sliceStart, sliceEnd),
        lineObj.start + sliceStart,
        settings,
        skippedStats,
        sliceStart === 0
      );
      const cleaned = applyTextSkipRules(parsed, settings, skippedStats);
      if (cleaned.text.trim()) blocks.push(cleaned);
    }
    idx++;
  }

  const sentences: MarkdownSentence[] = [];
  for (const block of blocks) {
    const split = ChromeReaderSplitter.splitBlocksToSentences([{ text: block.text, globalStart: 0 }]);
    for (const item of split) {
      const subMap = block.charMap.slice(item.globalStart, item.globalEnd);
      if (subMap.length === 0 || !item.text || !item.text.trim()) continue;
      sentences.push({
        text: item.text,
        docStart: subMap[0],
        docEnd: subMap[subMap.length - 1] + 1,
        charMap: subMap
      });
    }
  }

  return { sentences, skippedStats };
}

export function mapSentenceWordToDocRange(
  sentence: MarkdownSentence,
  charIndex: number,
  charLength: number
): { from: number; to: number } {
  if (!sentence.charMap || sentence.charMap.length === 0) {
    return { from: sentence.docStart, to: sentence.docEnd };
  }
  const safeStart = Math.max(0, Math.min(charIndex, sentence.charMap.length - 1));
  const safeEndIdx = Math.max(
    safeStart,
    Math.min(charIndex + Math.max(1, charLength) - 1, sentence.charMap.length - 1)
  );
  const from = sentence.charMap[safeStart];
  return { from, to: Math.max(from + 1, sentence.charMap[safeEndIdx] + 1) };
}
