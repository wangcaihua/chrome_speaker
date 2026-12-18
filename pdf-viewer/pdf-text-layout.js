(function (globalScope) {
  const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
  const PAGE_NUMBER_RE = /^(?:[-–—]\s*)?(?:page\s*)?\d{1,4}(?:\s*(?:\/|of)\s*\d{1,4})?(?:\s*[-–—])?$/i;

  function mulTransform(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];
  }

  function normalizeTextItems(items, pageWidth, pageHeight, viewportTransform) {
    if (!Array.isArray(items) || !pageWidth || !pageHeight) return [];
    const hasViewportTransform = Array.isArray(viewportTransform) && viewportTransform.length >= 6;
    const normalized = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || typeof item.str !== 'string') continue;
      if (item.str.length === 0) continue;
      const tr = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : [12, 0, 0, 12, 0, 0];
      let fontSize;
      let left;
      let top;
      let height;
      if (hasViewportTransform) {
        const m = mulTransform(viewportTransform, tr);
        const tx = Number(m[4]) || 0;
        const ty = Number(m[5]) || 0;
        fontSize = Math.max(4, Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || item.height || 12);
        left = tx;
        height = Number(item.height) > 0 ? Number(item.height) : fontSize;
        top = Math.max(0, ty - fontSize * 0.85);
      } else {
        const scaleX = Math.hypot(tr[0], tr[1]);
        const scaleY = Math.hypot(tr[2], tr[3]);
        fontSize = Math.max(4, scaleY || scaleX || item.height || 12);
        left = Number(tr[4]) || 0;
        const baselineY = Number(tr[5]) || 0;
        height = Number(item.height) > 0 ? Number(item.height) : fontSize;
        top = Math.max(0, pageHeight - baselineY - height * 0.85);
      }
      const width = Number(item.width) > 0 ? Number(item.width) : Math.max(fontSize * 0.4 * item.str.length, 1);
      const bottom = top + height;
      const right = left + width;

      normalized.push({
        index: i,
        str: item.str,
        trimmed: item.str.trim(),
        hasEOL: Boolean(item.hasEOL),
        transform: tr,
        fontName: item.fontName || '',
        dir: item.dir || 'ltr',
        fontSize,
        left,
        right,
        top,
        bottom,
        width,
        height,
        centerX: (left + right) / 2,
        centerY: (top + bottom) / 2
      });
    }
    return normalized;
  }

  function detectTwoColumnLayout(items, pageWidth, pageHeight) {
    const bodyItems = items.filter(
      (it) => it.trimmed.length > 0 && it.top > pageHeight * 0.08 && it.bottom < pageHeight * 0.92
    );
    if (bodyItems.length < 16) return false;

    const midX = pageWidth / 2;
    const gutterHalf = Math.max(6, pageWidth * 0.015);
    let leftCount = 0;
    let rightCount = 0;
    let crossCount = 0;

    for (const it of bodyItems) {
      if (it.right <= midX + gutterHalf && it.width < pageWidth * 0.52) {
        leftCount += 1;
      } else if (it.left >= midX - gutterHalf && it.width < pageWidth * 0.52) {
        rightCount += 1;
      } else if (it.left < midX - gutterHalf && it.right > midX + gutterHalf) {
        crossCount += 1;
      }
    }

    const total = leftCount + rightCount + crossCount;
    if (total === 0) return false;
    const leftRatio = leftCount / total;
    const rightRatio = rightCount / total;
    const crossRatio = crossCount / total;

    return leftCount >= 6 && rightCount >= 6 && leftRatio >= 0.22 && rightRatio >= 0.22 && crossRatio <= 0.35;
  }

  function shouldInsertWordSpace(prevStr, nextStr, gap, avgFont) {
    if (!prevStr || !nextStr) return false;
    if (/\s$/.test(prevStr) || /^\s/.test(nextStr)) return false;
    const prevChar = prevStr[prevStr.length - 1];
    const nextChar = nextStr[0];
    if (CJK_CHAR_RE.test(prevChar) && CJK_CHAR_RE.test(nextChar)) return false;
    return gap > avgFont * 0.16;
  }

  function shouldInsertLineJoinSpace(lineEndStr, nextLineStartStr) {
    if (!lineEndStr || !nextLineStartStr) return false;
    if (/\s$/.test(lineEndStr) || /^\s/.test(nextLineStartStr)) return false;
    if (/[A-Za-z]-$/.test(lineEndStr) && /^[a-z]/.test(nextLineStartStr)) return false;
    const lastChar = lineEndStr[lineEndStr.length - 1];
    const firstChar = nextLineStartStr[0];
    if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar)) return false;
    return true;
  }

  function joinLineItemsText(sortedItems) {
    let text = '';
    for (let i = 0; i < sortedItems.length; i += 1) {
      const cur = sortedItems[i];
      const part = cur.str;
      if (!part) continue;
      if (i > 0 && text.length > 0) {
        const prev = sortedItems[i - 1];
        const gap = cur.left - prev.right;
        const avgFont = (prev.fontSize + cur.fontSize) / 2;
        if (shouldInsertWordSpace(text, part, gap, avgFont)) {
          text += ' ';
        }
      }
      text += part;
    }
    return text.replace(/[ \t]{2,}/g, ' ').trim();
  }

  function clusterItemsIntoLines(items) {
    if (!items.length) return [];
    const sorted = items.slice().sort((a, b) => a.top - b.top || a.left - b.left);

    const lines = [];
    for (const it of sorted) {
      const last = lines[lines.length - 1];
      const tolerance = last ? Math.max(last.fontSize, it.fontSize) * 0.48 : 0;
      if (last && Math.abs(it.centerY - last.centerY) <= tolerance) {
        last.items.push(it);
        last.left = Math.min(last.left, it.left);
        last.right = Math.max(last.right, it.right);
        last.top = Math.min(last.top, it.top);
        last.bottom = Math.max(last.bottom, it.bottom);
        last.fontSize = Math.max(last.fontSize, it.fontSize);
        last.centerY = (last.top + last.bottom) / 2;
      } else {
        lines.push({
          items: [it],
          left: it.left,
          right: it.right,
          top: it.top,
          bottom: it.bottom,
          fontSize: it.fontSize,
          centerY: it.centerY
        });
      }
    }

    return lines
      .map((line) => {
        line.items.sort((a, b) => a.left - b.left);
        line.width = Math.max(1, line.right - line.left);
        line.height = Math.max(1, line.bottom - line.top);
        line.text = joinLineItemsText(line.items);
        return line;
      })
      .filter((line) => line.text.length > 0);
  }

  function orderLinesByColumns(items, pageWidth, pageHeight, isTwoColumn) {
    if (!isTwoColumn) {
      return clusterItemsIntoLines(items).map((line) => ({ ...line, column: 'full' }));
    }

    const midX = pageWidth / 2;
    const gutterHalf = Math.max(6, pageWidth * 0.015);
    const fullItems = [];
    const colItems = [];

    for (const it of items) {
      if (it.left < midX - gutterHalf && it.right > midX + gutterHalf && it.width > pageWidth * 0.32) {
        fullItems.push(it);
      } else {
        colItems.push(it);
      }
    }

    const fullLines = clusterItemsIntoLines(fullItems).map((l) => ({ ...l, column: 'full' }));
    fullLines.sort((a, b) => a.top - b.top);

    const bands = [];
    let bandTop = -Infinity;
    for (const fl of fullLines) {
      bands.push({ top: bandTop, bottom: fl.top, fullLine: null });
      bands.push({ top: fl.top, bottom: fl.bottom, fullLine: fl });
      bandTop = fl.bottom;
    }
    bands.push({ top: bandTop, bottom: Infinity, fullLine: null });

    colItems.sort((a, b) => a.centerY - b.centerY);
    let colIdx = 0;
    const orderedLines = [];
    for (const band of bands) {
      if (band.fullLine) {
        orderedLines.push(band.fullLine);
        continue;
      }
      while (colIdx < colItems.length && colItems[colIdx].centerY < band.top) {
        colIdx += 1;
      }
      const leftItems = [];
      const rightItems = [];
      while (colIdx < colItems.length && colItems[colIdx].centerY < band.bottom) {
        const it = colItems[colIdx];
        if (it.centerX <= midX) leftItems.push(it);
        else rightItems.push(it);
        colIdx += 1;
      }
      if (!leftItems.length && !rightItems.length) continue;
      const leftLines = clusterItemsIntoLines(leftItems).map((l) => ({ ...l, column: 'left' }));
      const rightLines = clusterItemsIntoLines(rightItems).map((l) => ({ ...l, column: 'right' }));
      orderedLines.push(...leftLines, ...rightLines);
    }

    return orderedLines;
  }

  function mergeLinesToParagraphText(lines) {
    let out = '';
    for (let i = 0; i < lines.length; i += 1) {
      const cur = (lines[i].text || '').trim();
      if (!cur) continue;
      if (!out) {
        out = cur;
        continue;
      }
      // De-hyphenate English word splits across lines: "transfor-" + "mation" -> "transformation"
      if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(cur)) {
        out = out.slice(0, -1) + cur;
      } else if (shouldInsertLineJoinSpace(out, cur)) {
        out += ` ${cur}`;
      } else {
        out += cur;
      }
    }
    return out;
  }

  function isChromeLine(line, pageHeight) {
    const inHeader = line.bottom < pageHeight * 0.065;
    const inFooter = line.top > pageHeight * 0.93;
    if (!inHeader && !inFooter) return false;
    const txt = (line.text || '').trim();
    if (!txt) return true;
    if (PAGE_NUMBER_RE.test(txt)) return true;
    if (txt.length <= 60) return true;
    return false;
  }

  function groupLinesIntoParagraphs(orderedLines, pageHeight) {
    if (!orderedLines.length) return [];

    // Estimate median body font size
    const sizes = orderedLines.map((l) => l.fontSize).sort((a, b) => a - b);
    const bodyFontSize = sizes[Math.floor(sizes.length / 2)] || 12;

    const paragraphs = [];
    let current = null;

    function flush() {
      if (!current || !current.lines.length) return;
      current.text = mergeLinesToParagraphText(current.lines);
      if (current.text) paragraphs.push(current);
      current = null;
    }

    for (const line of orderedLines) {
      const chrome = isChromeLine(line, pageHeight);
      const heading = !chrome && line.fontSize >= bodyFontSize * 1.22 && line.text.length <= 160;

      if (!current) {
        current = {
          isChrome: chrome,
          isHeading: heading,
          column: line.column,
          fontSize: line.fontSize,
          lines: [line],
          text: ''
        };
        continue;
      }

      const prev = current.lines[current.lines.length - 1];
      const gapY = line.top - prev.bottom;
      const refSize = Math.max(prev.fontSize, line.fontSize, bodyFontSize);
      const sameColumn = line.column === current.column;
      const sameType = chrome === current.isChrome && heading === current.isHeading;
      const fontRatio = Math.max(prev.fontSize, line.fontSize) / Math.max(1, Math.min(prev.fontSize, line.fontSize));
      const newIndent =
        line.left - prev.left > refSize * 1.1 &&
        /[.!?。！？:：]$/.test(prev.text);

      const shouldBreak =
        !sameColumn ||
        !sameType ||
        gapY < -refSize * 0.6 ||
        gapY > refSize * 0.95 ||
        fontRatio > 1.25 ||
        newIndent ||
        heading;

      if (shouldBreak) {
        flush();
        current = {
          isChrome: chrome,
          isHeading: heading,
          column: line.column,
          fontSize: line.fontSize,
          lines: [line],
          text: ''
        };
      } else {
        current.lines.push(line);
      }
    }

    flush();
    return paragraphs;
  }

  function layoutPageText(rawItems, { pageWidth, pageHeight, viewportTransform } = {}) {
    const items = normalizeTextItems(rawItems, pageWidth, pageHeight, viewportTransform);
    if (!items.length) {
      return { isTwoColumn: false, paragraphs: [], plainText: '' };
    }
    const isTwoColumn = detectTwoColumnLayout(items, pageWidth, pageHeight);
    const orderedLines = orderLinesByColumns(items, pageWidth, pageHeight, isTwoColumn);
    const paragraphs = groupLinesIntoParagraphs(orderedLines, pageHeight);
    const plainText = paragraphs
      .filter((p) => !p.isChrome)
      .map((p) => p.text)
      .join('\n\n');

    return {
      isTwoColumn,
      paragraphs,
      plainText
    };
  }

  const exported = {
    shouldInsertWordSpace,
    shouldInsertLineJoinSpace,
    normalizeTextItems,
    detectTwoColumnLayout,
    clusterItemsIntoLines,
    orderLinesByColumns,
    mergeLinesToParagraphText,
    groupLinesIntoParagraphs,
    layoutPageText
  };

  globalScope.ChromeReaderPdfLayout = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
