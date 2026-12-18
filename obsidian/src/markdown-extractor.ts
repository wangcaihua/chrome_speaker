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

const INLINE_CODE_SYMBOL_RE = /[{}[\]();=<>$/\\|+*&^%~@#]|::|->|=>/;

function addStat(stats: Record<string, number>, key: string): void {
  stats[key] = (stats[key] || 0) + 1;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmed);
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.includes('|');
}

function isHorizontalRule(line: string): boolean {
  return /^\s*(?:[-*_]\s*){3,}$/.test(line);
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
    for (let k = start; k < end; k++) {
      pushChar(line[k], lineDocOffset + k);
    }
  };

  let i = 0;
  const len = line.length;

  if (isLineStart) {
    // Strip leading blockquote markers (`> `) and callout header (`[!type] title`)
    while (i < len && (line[i] === ' ' || line[i] === '\t')) i++;
    while (i < len && line[i] === '>') {
      i++;
      if (i < len && line[i] === ' ') i++;
    }
    // Obsidian callout line: `[!note]- Optional Title` -> keep Optional Title if present
    const calloutMatch = line.slice(i).match(/^\[![^\]]+\][+-]?\s*/);
    if (calloutMatch) {
      i += calloutMatch[0].length;
    }

    // Strip heading hashes (`### `)
    const headingMatch = line.slice(i).match(/^#{1,6}\s+/);
    if (headingMatch) {
      i += headingMatch[0].length;
    }

    // Strip task list / bullet prefix (`- [x] `, `- `, `* `, `+ `)
    const listMatch = line.slice(i).match(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?)/);
    if (listMatch) {
      i += listMatch[0].length;
    }

    // Skip standalone footnote definition prefix `[^1]: `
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
    // HTML comment <!-- ... -->
    if (line.startsWith('<!--', i)) {
      const closeIdx = line.indexOf('-->', i + 4);
      if (closeIdx !== -1) {
        i = closeIdx + 3;
        continue;
      }
    }

    // Obsidian comment %% ... %%
    if (line.startsWith('%%', i)) {
      const closeIdx = line.indexOf('%%', i + 2);
      if (closeIdx !== -1) {
        i = closeIdx + 2;
        continue;
      }
    }

    // Embedded wikilink ![[...]]
    if (line.startsWith('![[', i)) {
      const closeIdx = line.indexOf(']]', i + 3);
      if (closeIdx !== -1) {
        if (settings.skipCaptions !== false) {
          addStat(skippedStats, 'caption');
        }
        i = closeIdx + 2;
        continue;
      }
    }

    // Markdown image ![alt](url)
    if (line.startsWith('![', i)) {
      const closeBracket = line.indexOf(']', i + 2);
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        const closeParen = line.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          if (settings.skipCaptions !== false) {
            addStat(skippedStats, 'caption');
          } else {
            pushSlice(i + 2, closeBracket);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Wikilink [[target|alias]] or [[target]]
    if (line.startsWith('[[', i)) {
      const closeIdx = line.indexOf(']]', i + 2);
      if (closeIdx !== -1) {
        const innerStart = i + 2;
        const inner = line.slice(innerStart, closeIdx);
        const pipeIdx = inner.indexOf('|');
        if (pipeIdx !== -1) {
          pushSlice(innerStart + pipeIdx + 1, closeIdx);
        } else {
          const hashIdx = inner.indexOf('#');
          if (hashIdx !== -1 && hashIdx + 1 < inner.length) {
            pushSlice(innerStart + hashIdx + 1, closeIdx);
          } else {
            pushSlice(innerStart, closeIdx);
          }
        }
        i = closeIdx + 2;
        continue;
      }
    }

    // Footnote reference [^1]
    if (line.startsWith('[^', i)) {
      const closeIdx = line.indexOf(']', i + 2);
      if (closeIdx !== -1) {
        if (settings.skipCitations !== false) {
          addStat(skippedStats, 'citation');
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Markdown link [label](url)
    if (line[i] === '[') {
      const closeBracket = line.indexOf(']', i + 1);
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        const closeParen = line.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          pushSlice(i + 1, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline math $...$ (single line, not $$)
    if (line[i] === '$' && line[i + 1] !== '$' && (i === 0 || line[i - 1] !== '\\')) {
      let closeIdx = -1;
      for (let j = i + 1; j < len; j++) {
        if (line[j] === '$' && line[j - 1] !== '\\') {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1 && closeIdx > i + 1) {
        if (settings.skipFormula !== false) {
          addStat(skippedStats, 'formula');
        } else {
          pushSlice(i + 1, closeIdx);
        }
        i = closeIdx + 1;
        continue;
      }
    }

    // Inline code `...`
    if (line[i] === '`') {
      let ticks = 1;
      while (i + ticks < len && line[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      const closeIdx = line.indexOf(delim, i + ticks);
      if (closeIdx !== -1) {
        const inner = line.slice(i + ticks, closeIdx);
        const looksCode = inner.length > 18 || INLINE_CODE_SYMBOL_RE.test(inner);
        if (settings.skipCode !== false && looksCode) {
          addStat(skippedStats, 'code');
        } else {
          pushSlice(i + ticks, closeIdx);
        }
        i = closeIdx + ticks;
        continue;
      }
    }

    // Inline emphasis / strike / highlight delimiters (**, __, ~~, ==, *, _)
    if (
      line.startsWith('**', i) ||
      line.startsWith('__', i) ||
      line.startsWith('~~', i) ||
      line.startsWith('==', i)
    ) {
      i += 2;
      continue;
    }
    if (line[i] === '*' && (i === 0 || line[i - 1] !== '\\')) {
      i += 1;
      continue;
    }

    // Escaped markdown punctuation like \* \[ \$
    if (line[i] === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!$|~]/.test(line[i + 1])) {
      pushChar(line[i + 1], lineDocOffset + i + 1);
      i += 2;
      continue;
    }

    // Strip simple inline HTML tags like <br>, <span>, </span>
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
    if (r.start > cursor) {
      for (let k = cursor; k < r.start; k++) {
        outChars.push(segment.text[k]);
        outMap.push(segment.charMap[k]);
      }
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

/**
 * Extract readable sentences from a Markdown slice while preserving exact
 * character-level offsets back into the original Markdown document.
 */
export function extractMarkdownSentences(
  fullMarkdown: string,
  rangeStart = 0,
  rangeEnd = fullMarkdown.length,
  settings: Record<string, any> = {}
): MarkdownExtractResult {
  const skippedStats: Record<string, number> = {};
  const clampedStart = Math.max(0, Math.min(rangeStart, fullMarkdown.length));
  const clampedEnd = Math.max(clampedStart, Math.min(rangeEnd, fullMarkdown.length));
  if (clampedEnd <= clampedStart) {
    return { sentences: [], skippedStats };
  }

  // Split full document into lines with exact offsets so block-level constructs
  // (frontmatter, fenced code blocks, $$ math blocks, tables) are detected accurately.
  const lines: Array<{ text: string; start: number; end: number }> = [];
  let pos = 0;
  const rawLines = fullMarkdown.split('\n');
  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx];
    const lineText = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({ text: lineText, start: pos, end: pos + raw.length });
    pos += raw.length + 1;
  }

  const blocks: Array<{ text: string; charMap: number[] }> = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inMathBlock = false;
  let idx = 0;

  // Skip YAML frontmatter at top of document
  if (lines.length > 0 && lines[0].text.trim() === '---') {
    let fmEnd = -1;
    for (let j = 1; j < lines.length; j++) {
      const t = lines[j].text.trim();
      if (t === '---' || t === '...') {
        fmEnd = j;
        break;
      }
    }
    if (fmEnd !== -1) {
      idx = fmEnd + 1;
    }
  }

  while (idx < lines.length) {
    const lineObj = lines[idx];
    const trimmed = lineObj.text.trim();

    // Fenced code block ``` or ~~~
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        if (lineObj.end >= clampedStart && lineObj.start <= clampedEnd && settings.skipCode !== false) {
          addStat(skippedStats, 'code');
        }
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && trimmed === fenceMatch[1]) {
        inFence = false;
      }
      idx++;
      continue;
    }

    if (inFence && settings.skipCode !== false) {
      idx++;
      continue;
    }

    // Block math $$ ... $$
    if (!inFence && trimmed.startsWith('$$')) {
      if (trimmed.length > 2 && trimmed.endsWith('$$')) {
        if (settings.skipFormula !== false) {
          if (lineObj.end >= clampedStart && lineObj.start <= clampedEnd) {
            addStat(skippedStats, 'formula');
          }
          idx++;
          continue;
        }
        // When skipFormula === false, extract inner content between $$ and $$
        const openIdx = lineObj.text.indexOf('$$');
        const closeIdx = lineObj.text.lastIndexOf('$$');
        if (openIdx !== -1 && closeIdx > openIdx + 2) {
          const innerStart = Math.max(openIdx + 2, clampedStart - lineObj.start);
          const innerEnd = Math.min(closeIdx, clampedEnd - lineObj.start);
          if (innerEnd > innerStart) {
            const subLine = lineObj.text.slice(innerStart, innerEnd);
            const parsed = parseLineInline(subLine, lineObj.start + innerStart, settings, skippedStats, false);
            const cleaned = applyTextSkipRules(parsed, settings, skippedStats);
            if (cleaned.text.trim()) {
              blocks.push(cleaned);
            }
          }
        }
        idx++;
        continue;
      }
      inMathBlock = !inMathBlock;
      if (inMathBlock && lineObj.end >= clampedStart && lineObj.start <= clampedEnd && settings.skipFormula !== false) {
        addStat(skippedStats, 'formula');
      }
      idx++;
      continue;
    }

    if (inMathBlock && settings.skipFormula !== false) {
      idx++;
      continue;
    }

    // Markdown table block (header + separator + rows)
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
      while (idx < lines.length && isTableRowLine(lines[idx].text)) {
        idx++;
      }
      const tableEnd = lines[idx - 1].end;
      if (tableEnd >= clampedStart && tableStart <= clampedEnd) {
        addStat(skippedStats, 'table');
      }
      continue;
    }

    // Skip lines outside requested range
    if (lineObj.end <= clampedStart) {
      idx++;
      continue;
    }
    if (lineObj.start >= clampedEnd) {
      break;
    }

    if (!trimmed || (!inFence && !inMathBlock && isHorizontalRule(lineObj.text))) {
      idx++;
      continue;
    }

    // Clip line to [clampedStart, clampedEnd]
    const sliceStart = Math.max(0, clampedStart - lineObj.start);
    const sliceEnd = Math.min(lineObj.text.length, clampedEnd - lineObj.start);
    if (sliceEnd <= sliceStart) {
      idx++;
      continue;
    }

    const subLine = lineObj.text.slice(sliceStart, sliceEnd);
    const parsed = parseLineInline(
      subLine,
      lineObj.start + sliceStart,
      settings,
      skippedStats,
      sliceStart === 0
    );
    const cleaned = applyTextSkipRules(parsed, settings, skippedStats);

    if (cleaned.text.trim()) {
      blocks.push(cleaned);
    }
    idx++;
  }

  // Split each cleaned block into sentences via the shared ChromeReaderSplitter
  const sentences: MarkdownSentence[] = [];
  for (const block of blocks) {
    const split = ChromeReaderSplitter.splitBlocksToSentences([
      { text: block.text, globalStart: 0 }
    ]);
    for (const item of split) {
      const sStart = item.globalStart;
      const sEnd = item.globalEnd;
      const subMap = block.charMap.slice(sStart, sEnd);
      if (subMap.length === 0) continue;
      const text = item.text;
      if (!text || !text.trim()) continue;
      sentences.push({
        text,
        docStart: subMap[0],
        docEnd: subMap[subMap.length - 1] + 1,
        charMap: subMap
      });
    }
  }

  return { sentences, skippedStats };
}

/**
 * Map a TTS word boundary (charIndex, charLength) within a sentence back to
 * exact document offsets [from, to] in CodeMirror 6.
 */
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
  const to = Math.max(from + 1, sentence.charMap[safeEndIdx] + 1);
  return { from, to };
}
