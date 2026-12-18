const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const defaults = require('../shared/defaults.js');
const pdfUtils = require('../shared/pdf-utils.js');
const pdfLayout = require('../pdf-viewer/pdf-text-layout.js');
const skipRules = require('../content/skip-rules.js');
const background = require('../background.js');
const { createReaderController } = require('../content/main.js');

test('shared/pdf-utils detects PDF URLs, arXiv/OpenReview endpoints, and bypass hashes', () => {
  assert.equal(pdfUtils.isPdfUrl('https://example.com/docs/paper.pdf'), true);
  assert.equal(pdfUtils.isPdfUrl('https://example.com/docs/PAPER.PDF?download=1#page=3'), true);
  assert.equal(pdfUtils.isPdfUrl('file:///Users/demo/book.pdf'), true);
  assert.equal(pdfUtils.isPdfUrl('https://arxiv.org/pdf/2401.12345'), true);
  assert.equal(pdfUtils.isPdfUrl('https://arxiv.org/pdf/2401.12345v2'), true);
  assert.equal(pdfUtils.isPdfUrl('https://openreview.net/pdf?id=abc123'), true);

  // Non-PDF URLs
  assert.equal(pdfUtils.isPdfUrl('https://arxiv.org/abs/2401.12345'), false);
  assert.equal(pdfUtils.isPdfUrl('https://example.com/article.html'), false);
  assert.equal(pdfUtils.isPdfUrl('chrome://extensions/'), false);
  assert.equal(pdfUtils.isPdfUrl('chrome-extension://abcdef/pdf-viewer/viewer.html?src=https%3A%2F%2Fa.com%2Fb.pdf'), false);

  // Native bypass hash prevents auto-redirect loop
  const bypassed = pdfUtils.appendNativeBypassHash('https://example.com/a.pdf#page=2');
  assert.equal(bypassed, 'https://example.com/a.pdf#page=2&cr-native-pdf');
  assert.equal(pdfUtils.hasNativeBypassHash(bypassed), true);
  assert.equal(pdfUtils.isPdfUrl(bypassed), false);
  assert.equal(pdfUtils.stripNativeBypassHash(bypassed), 'https://example.com/a.pdf#page=2');

  // Viewer URL round-trip
  const viewerUrl = pdfUtils.buildPdfViewerUrl(
    'https://example.com/path/测试论文.pdf',
    (p) => `chrome-extension://testid/${p}`
  );
  assert.equal(pdfUtils.isPdfViewerUrl(viewerUrl, 'chrome-extension://testid'), true);
  assert.equal(
    pdfUtils.extractPdfSourceUrl(viewerUrl),
    'https://example.com/path/%E6%B5%8B%E8%AF%95%E8%AE%BA%E6%96%87.pdf'
  );
  assert.equal(pdfUtils.inferPdfTitleFromUrl('https://example.com/path/%E6%B5%8B%E8%AF%95%E8%AE%BA%E6%96%87.pdf'), '测试论文.pdf');
  assert.equal(pdfUtils.inferPdfTitleFromUrl('https://openreview.net/pdf?id=XYZ99'), 'XYZ99.pdf');
});

test('pdf-text-layout reorders two-column academic papers, merges hyphenated words, and filters page numbers', () => {
  const pageWidth = 600;
  const pageHeight = 800;

  function mkItem(str, left, topFromTop, width, fontSize = 11) {
    const baselineY = pageHeight - topFromTop - fontSize * 0.85;
    return {
      str,
      transform: [fontSize, 0, 0, fontSize, left, baselineY],
      width,
      height: fontSize
    };
  }

  const rawItems = [
    // Full-width title at top
    mkItem('Attention Is All You Need', 120, 80, 360, 18),
    // Left column (multiple lines)
    mkItem('Left first line with transfor-', 40, 150, 220, 11),
    mkItem('mation of sequences.', 40, 166, 180, 11),
    mkItem('Left second paragraph starts.', 40, 210, 210, 11),
    mkItem('Left line four.', 40, 226, 180, 11),
    mkItem('Left line five.', 40, 242, 180, 11),
    mkItem('Left line six.', 40, 258, 180, 11),
    mkItem('Left line seven.', 40, 274, 180, 11),
    mkItem('Left line eight.', 40, 290, 180, 11),
    // Right column (interleaved in raw PDF stream to simulate real PDFs)
    mkItem('Right first line starts here.', 330, 150, 220, 11),
    mkItem('Right second line continues.', 330, 166, 210, 11),
    mkItem('Right line three.', 330, 182, 190, 11),
    mkItem('Right line four.', 330, 198, 190, 11),
    mkItem('Right line five.', 330, 214, 190, 11),
    mkItem('Right line six.', 330, 230, 190, 11),
    mkItem('Right line seven.', 330, 246, 190, 11),
    mkItem('Right line eight.', 330, 262, 190, 11),
    // Footer page number
    mkItem('12', 295, 765, 16, 10)
  ];

  const result = pdfLayout.layoutPageText(rawItems, { pageWidth, pageHeight });
  assert.equal(result.isTwoColumn, true);

  // Plain text should exclude footer page number, keep title first, then entire left column, then right column
  assert.ok(result.plainText.startsWith('Attention Is All You Need'));
  assert.ok(result.plainText.includes('transformation of sequences.'), 'Should de-hyphenate transfor- + mation');
  const leftIdx = result.plainText.indexOf('Left line eight.');
  const rightIdx = result.plainText.indexOf('Right first line starts here.');
  assert.ok(leftIdx > 0 && rightIdx > leftIdx, 'Left column must precede right column in reading order');
  assert.ok(!/\b12\b/.test(result.plainText), 'Footer page number should be filtered from plainText');
});

test('background auto-redirects PDF tabs when pdfAutoOpen is enabled, respects bypass and toggle', async () => {
  const updatedTabs = [];
  const createdTabs = [];
  const syncData = { ...defaults.DEFAULT_SETTINGS, pdfAutoOpen: true };
  const listeners = { onUpdated: [], onMessage: [], onClicked: [] };

  const chromeMock = {
    runtime: {
      lastError: null,
      getURL: (p) => `chrome-extension://ext123/${p}`,
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      onConnect: { addListener: () => {} },
      getPlatformInfo: (cb) => cb && cb({ os: 'mac' })
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      update: () => Promise.resolve(),
      onClicked: { addListener: (fn) => listeners.onClicked.push(fn) }
    },
    tts: { getVoices: (cb) => cb([]), speak: () => {}, stop: () => {} },
    storage: {
      sync: { get: (_d, cb) => cb({ ...syncData }) },
      local: { get: (_d, cb) => cb({}) }
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onActivated: { addListener: () => {} },
      sendMessage: () => Promise.resolve({}),
      update: (tabId, props) => {
        updatedTabs.push({ tabId, props });
        return Promise.resolve();
      },
      create: (props) => {
        createdTabs.push(props);
        return Promise.resolve();
      }
    }
  };

  background.createBackgroundController({ chrome: chromeMock, fetch: async () => ({ ok: true }) });

  // 1. Auto-redirect when pdfAutoOpen = true
  listeners.onUpdated[0](5, { status: 'loading', url: 'https://arxiv.org/pdf/2401.12345' }, { id: 5 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(updatedTabs.length, 1);
  assert.equal(updatedTabs[0].tabId, 5);
  assert.equal(
    updatedTabs[0].props.url,
    'chrome-extension://ext123/pdf-viewer/viewer.html?src=https%3A%2F%2Farxiv.org%2Fpdf%2F2401.12345'
  );

  // 2. Bypass prevents auto-redirect
  const bypassResp = await new Promise((resolve) => {
    listeners.onMessage[0](
      { type: defaults.MSG.BYPASS_PDF_AUTO_OPEN, url: 'https://example.com/manual.pdf' },
      { tab: { id: 6 } },
      resolve
    );
  });
  assert.equal(bypassResp.ok, true);
  assert.ok(bypassResp.nativeUrl.includes('#cr-native-pdf'));

  listeners.onUpdated[0](6, { status: 'loading', url: 'https://example.com/manual.pdf' }, { id: 6 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(updatedTabs.length, 1, 'Bypassed PDF URL must not auto-redirect');

  // 3. Respect pdfAutoOpen = false
  syncData.pdfAutoOpen = false;
  listeners.onUpdated[0](7, { status: 'loading', url: 'https://example.com/other.pdf' }, { id: 7 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(updatedTabs.length, 1, 'Should not redirect when pdfAutoOpen is false');

  // 4. Context menu "Open in Chrome Reader PDF viewer" still works when auto-open is off
  listeners.onClicked[0](
    { menuItemId: 'chrome-reader-open-pdf-viewer', pageUrl: 'https://example.com/other.pdf' },
    { id: 7, url: 'https://example.com/other.pdf' }
  );
  assert.equal(updatedTabs.length, 2);
  assert.equal(updatedTabs[1].tabId, 7);

  // 5. MSG.OPEN_PDF_VIEWER with newTab: true opens blank local viewer
  const openResp = await new Promise((resolve) => {
    listeners.onMessage[0](
      { type: defaults.MSG.OPEN_PDF_VIEWER, url: '', newTab: true },
      {},
      resolve
    );
  });
  assert.equal(openResp.ok, true);
  assert.equal(createdTabs.length, 1);
  assert.equal(createdTabs[0].url, 'chrome-extension://ext123/pdf-viewer/viewer.html');
});

test('background dynamically shows "用 Chrome Reader 打开此 PDF" context menu for already-open native PDF tabs', () => {
  const menuUpdates = [];
  const listeners = { onInstalled: [], onActivated: [], onUpdated: [] };
  const tabsById = {
    10: { id: 10, active: true, url: 'https://arxiv.org/pdf/2512.18134v1' },
    11: { id: 11, active: false, url: 'https://example.com/normal.html' },
    12: { id: 12, active: false, url: 'chrome-extension://ext123/pdf-viewer/viewer.html?src=https%3A%2F%2Farxiv.org%2Fpdf%2F2512.18134v1' }
  };

  const chromeMock = {
    runtime: {
      lastError: null,
      getURL: (p) => `chrome-extension://ext123/${p}`,
      onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: () => {} },
      onConnect: { addListener: () => {} }
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      update: (id, props, cb) => {
        menuUpdates.push({ id, props });
        if (cb) cb();
      },
      onClicked: { addListener: () => {} }
    },
    tts: { getVoices: (cb) => cb([]), speak: () => {}, stop: () => {} },
    storage: {
      sync: { get: (_d, cb) => cb({ ...defaults.DEFAULT_SETTINGS }) },
      local: { get: (_d, cb) => cb({}) }
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
      query: (_q, cb) => cb([tabsById[10]]),
      get: (tabId, cb) => cb(tabsById[tabId]),
      sendMessage: () => Promise.resolve({}),
      update: () => Promise.resolve()
    }
  };

  background.createBackgroundController({ chrome: chromeMock, fetch: async () => ({ ok: true }) });

  // Installing while already on a native PDF tab immediately shows the PDF menu
  listeners.onInstalled[0]();
  assert.deepEqual(menuUpdates.at(-1), {
    id: 'chrome-reader-open-pdf-viewer',
    props: { visible: true }
  });

  // Switching to a normal web page hides it
  listeners.onActivated[0]({ tabId: 11 });
  assert.deepEqual(menuUpdates.at(-1), {
    id: 'chrome-reader-open-pdf-viewer',
    props: { visible: false }
  });

  // Switching back to native PDF tab shows it again
  listeners.onActivated[0]({ tabId: 10 });
  assert.deepEqual(menuUpdates.at(-1), {
    id: 'chrome-reader-open-pdf-viewer',
    props: { visible: true }
  });

  // Switching to our built-in PDF viewer hides it
  listeners.onActivated[0]({ tabId: 12 });
  assert.deepEqual(menuUpdates.at(-1), {
    id: 'chrome-reader-open-pdf-viewer',
    props: { visible: false }
  });
});

test('content/main.js uses __CR_EXTRACT_PAGE_TEXT_ASYNC__ hook for PDF full-page summary/translate', async () => {
  const toasts = [];
  let capturedPayload = null;

  let portMsgListener = null;
  const mockPort = {
    onMessage: {
      addListener: (fn) => {
        portMsgListener = fn;
      }
    },
    onDisconnect: { addListener: () => {} },
    postMessage: (msg) => {
      capturedPayload = msg;
      setTimeout(() => {
        if (portMsgListener) {
          portMsgListener({ type: 'done', summary: '核心总结内容。', translation: '核心翻译内容。' });
        }
      }, 0);
    },
    disconnect: () => {}
  };

  const win = {
    location: { hostname: 'ext123', href: 'chrome-extension://ext123/pdf-viewer/viewer.html' },
    addEventListener: () => {},
    removeEventListener: () => {},
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    __CR_EXTRACT_PAGE_TEXT_ASYNC__: async () => ({
      title: 'Attention Paper',
      text: 'This is the extracted full PDF text for AI summary.'
    })
  };

  const doc = {
    title: 'Chrome Reader PDF',
    body: { innerText: '' },
    documentElement: { setAttribute: () => {}, dataset: {} },
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const chromeApi = {
    runtime: {
      sendMessage: (_msg, cb) => cb && cb({ ok: true }),
      connect: () => mockPort,
      onMessage: { addListener: () => {} }
    },
    storage: {
      sync: { get: (_d, cb) => cb({ ...defaults.DEFAULT_SETTINGS }) },
      onChanged: { addListener: () => {} }
    }
  };

  class MockReaderUI {
    showToast(msg) {
      toasts.push(msg);
    }
    hideSelectionButton() {}
    showSelectionButton() {}
    showPlayer() {}
    hidePlayer() {}
    showSummaryLoading() {}
    updateSummaryTitle() {}
    updatePlaybackState() {}
    syncSettings() {}
    updateVoices() {}
    setVoices() {}
    setEdgeOfflineHint() {}
    updateVoiceSelect() {}
    setUserScrollPaused() {}
    hideSummaryCard() {}
    isUIEvent() {
      return false;
    }
    isPopoverOpen() {
      return false;
    }
    closePopover() {}
  }

  class MockReaderHighlighter {
    applyTheme() {}
    clear() {}
    startListeningScroll() {}
    stopListeningScroll() {}
    setAutoCenter() {}
  }

  const extractorMock = {
    extractFromSelection: () => null,
    extractFollowingFromRange: () => null,
    extractFullPageText: () => null,
    buildLiveRangesForSentence: () => []
  };

  class MockEdgeAudioPlayer {
    stop() {}
    isSupported() {
      return false;
    }
    setVolume() {}
    dispose() {}
  }

  const ctrl = createReaderController({
    window: win,
    document: doc,
    chrome: chromeApi,
    defaults,
    extractor: extractorMock,
    ReaderUI: MockReaderUI,
    Highlighter: MockReaderHighlighter,
    EdgeAudioPlayer: MockEdgeAudioPlayer
  });

  await ctrl.startSummaryReading({ scope: 'page', task: 'summary' });
  assert.ok(capturedPayload, 'Should open LLM stream port with PDF full text');
  assert.equal(capturedPayload.text, 'This is the extracted full PDF text for AI summary.');
  assert.equal(capturedPayload.title, 'Attention Paper');

  // Empty scanned PDF should show friendly toast
  win.__CR_EXTRACT_PAGE_TEXT_ASYNC__ = async () => ({
    title: 'Scanned PDF',
    text: '',
    emptyReason: '该 PDF 可能是纯图片扫描件，未检测到可选中的文本层'
  });
  ctrl.stopReading();
  await ctrl.startSummaryReading({ scope: 'page', task: 'translate' });
  assert.ok(toasts.some((t) => t.includes('纯图片扫描件')));
});

test('vendor/pdfjs and pdf-viewer runtime assets exist for offline MV3 operation', () => {
  const root = path.resolve(__dirname, '..');
  const requiredFiles = [
    'vendor/pdfjs/pdf.min.mjs',
    'vendor/pdfjs/pdf.worker.min.mjs',
    'vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
    'pdf-viewer/viewer.html',
    'pdf-viewer/viewer.css',
    'pdf-viewer/viewer.js',
    'pdf-viewer/pdf-text-layout.js',
    'shared/pdf-utils.js'
  ];
  for (const rel of requiredFiles) {
    assert.equal(fs.existsSync(path.join(root, rel)), true, `Missing required asset: ${rel}`);
  }
});

test('P3-pdf-utils: isNativePdfUrl identifies native PDFs including bypassed URLs and excludes built-in viewer', () => {
  assert.equal(typeof pdfUtils.isNativePdfUrl, 'function');
  assert.equal(pdfUtils.isNativePdfUrl('https://example.com/paper.pdf', 'chrome-extension://ext123'), true);
  assert.equal(pdfUtils.isNativePdfUrl('https://arxiv.org/pdf/2401.12345', 'chrome-extension://ext123'), true);
  assert.equal(
    pdfUtils.isNativePdfUrl('https://example.com/paper.pdf#cr-native-pdf', 'chrome-extension://ext123'),
    true
  );
  assert.equal(
    pdfUtils.isNativePdfUrl('https://example.com/paper.pdf#page=3&cr-native-pdf', 'chrome-extension://ext123'),
    true
  );
  assert.equal(
    pdfUtils.isNativePdfUrl(
      'chrome-extension://ext123/pdf-viewer/viewer.html?src=https%3A%2F%2Fexample.com%2Fpaper.pdf',
      'chrome-extension://ext123'
    ),
    false
  );
  assert.equal(
    pdfUtils.isNativePdfUrl(
      'chrome-extension://ext123/pdf-viewer/viewer.html?src=https%3A%2F%2Fexample.com%2Fpaper.pdf'
    ),
    false
  );
  assert.equal(pdfUtils.isNativePdfUrl('https://example.com/article.html', 'chrome-extension://ext123'), false);
  assert.equal(pdfUtils.isNativePdfUrl('not a valid url', 'chrome-extension://ext123'), false);
  assert.equal(pdfUtils.isNativePdfUrl('', 'chrome-extension://ext123'), false);
});

test('P1-4: pdf-text-layout normalizes rotated pages (/Rotate 90/180/270) and non-zero viewBox via viewportTransform', () => {
  // 1. /Rotate 90: viewportTransform maps user space (x, y) -> viewport (y, x)
  const rot90Transform = [0, 1, 1, 0, 0, 0];
  const rot90Items = [
    // In user space, line 2 is at x=160, line 1 is at x=100; after rot90, top is ~100 then ~160
    { str: 'Second rotated line.', transform: [0, 12, -12, 0, 160, 50], width: 140, height: 12 },
    { str: 'First rotated line.', transform: [0, 12, -12, 0, 100, 50], width: 130, height: 12 }
  ];
  const norm90 = pdfLayout.normalizeTextItems(rot90Items, 800, 600, rot90Transform);
  assert.equal(norm90.length, 2);
  assert.equal(norm90[0].left, 50);
  assert.equal(norm90[0].fontSize, 12);
  assert.ok(norm90[1].top < norm90[0].top, 'Line at x=100 should appear above line at x=160 after /Rotate 90');

  const laidOut90 = pdfLayout.layoutPageText(rot90Items, {
    pageWidth: 800,
    pageHeight: 600,
    viewportTransform: rot90Transform
  });
  assert.equal(laidOut90.isTwoColumn, false);
  assert.ok(
    laidOut90.plainText.indexOf('First rotated line.') < laidOut90.plainText.indexOf('Second rotated line.'),
    'Rotated 90 page should preserve visual top-to-bottom reading order'
  );

  // 2. Non-zero viewBox [50, 100, 650, 900] -> viewportTransform [1, 0, 0, -1, -50, 900]
  const offsetTransform = [1, 0, 0, -1, -50, 900];
  const offsetItems = [
    { str: 'Offset line one', transform: [12, 0, 0, 12, 90, 750], width: 110, height: 12 },
    { str: 'Offset line two', transform: [12, 0, 0, 12, 90, 730], width: 110, height: 12 }
  ];
  const normOffset = pdfLayout.normalizeTextItems(offsetItems, 600, 800, offsetTransform);
  assert.equal(normOffset[0].left, 40);
  assert.ok(Math.abs(normOffset[0].top - (150 - 12 * 0.85)) < 0.01);
  assert.ok(normOffset[0].top < normOffset[1].top);

  // 3. /Rotate 180: viewportTransform [-1, 0, 0, 1, 600, 0]
  const rot180Transform = [-1, 0, 0, 1, 600, 0];
  const rot180Items = [
    { str: 'Bottom line', transform: [-12, 0, 0, -12, 550, 300], width: 90, height: 12 },
    { str: 'Top line', transform: [-12, 0, 0, -12, 550, 120], width: 80, height: 12 }
  ];
  const laidOut180 = pdfLayout.layoutPageText(rot180Items, {
    pageWidth: 600,
    pageHeight: 800,
    viewportTransform: rot180Transform
  });
  assert.ok(laidOut180.plainText.indexOf('Top line') < laidOut180.plainText.indexOf('Bottom line'));
});

test('P2-1: shouldInsertWordSpace and shouldInsertLineJoinSpace handle English, CJK, whitespace, and hyphenation', () => {
  assert.equal(typeof pdfLayout.shouldInsertWordSpace, 'function');
  assert.equal(typeof pdfLayout.shouldInsertLineJoinSpace, 'function');

  // shouldInsertWordSpace
  assert.equal(pdfLayout.shouldInsertWordSpace('Hello', 'world', 4, 12), true);
  assert.equal(pdfLayout.shouldInsertWordSpace('Hello', 'world', 1, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('Hello ', 'world', 8, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('Hello', ' world', 8, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('', 'world', 8, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('Hello', '', 8, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('深度', '学习', 8, 12), false);
  assert.equal(pdfLayout.shouldInsertWordSpace('深度', 'LLM', 4, 12), true);
  assert.equal(pdfLayout.shouldInsertWordSpace('LLM', '模型', 4, 12), true);

  // shouldInsertLineJoinSpace
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('Hello', 'world'), true);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('transfor-', 'mation'), false);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('self-', 'Attention'), true);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('深度', '学习'), false);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('使用', 'Transformer'), true);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('Transformer', '模型'), true);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('Hello ', 'world'), false);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('Hello', ' world'), false);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('', 'world'), false);
  assert.equal(pdfLayout.shouldInsertLineJoinSpace('Hello', ''), false);
});

test('pdf-text-layout handles single-column layout, multi-span line joining, empty input, and header/footer chrome', () => {
  // Empty and invalid inputs
  assert.deepEqual(pdfLayout.layoutPageText([], { pageWidth: 600, pageHeight: 800 }), {
    isTwoColumn: false,
    paragraphs: [],
    plainText: ''
  });
  assert.deepEqual(pdfLayout.normalizeTextItems(null, 600, 800), []);
  assert.deepEqual(pdfLayout.clusterItemsIntoLines([]), []);
  assert.deepEqual(pdfLayout.groupLinesIntoParagraphs([], 800), []);

  const pageWidth = 600;
  const pageHeight = 800;
  function mk(str, left, topFromTop, width, fontSize = 12) {
    const baselineY = pageHeight - topFromTop - fontSize * 0.85;
    return { str, transform: [fontSize, 0, 0, fontSize, left, baselineY], width, height: fontSize };
  }

  const rawItems = [
    // Short header chrome (bottom < 0.065 * 800 = 52)
    mk('Journal of AI Research', 40, 20, 150, 10),
    // Same-line multi-span English + CJK (out of left-to-right order to verify strict weak order + intra-line sort)
    mk('world.', 140, 120, 50, 12),
    mk('Hello', 40, 120, 40, 12),
    mk('new', 95, 121, 30, 12),
    // Chinese multi-line paragraph (same line multi-span + cross-line CJK join without spaces)
    mk('深度', 40, 170, 24, 12),
    mk('学习', 72, 170, 24, 12),
    mk('模型架构', 40, 186, 48, 12),
    // Empty str item should be skipped safely
    { str: '', transform: [12, 0, 0, 12, 40, 500], width: 0, height: 12 },
    // Long footer (>60 chars) should NOT be treated as chrome
    mk('This is a very long footnote line that exceeds sixty characters in total length.', 40, 755, 480, 10),
    // Short footer chrome
    mk('Page 3 of 10', 260, 775, 70, 10)
  ];

  const res = pdfLayout.layoutPageText(rawItems, { pageWidth, pageHeight });
  assert.equal(res.isTwoColumn, false);
  assert.ok(res.plainText.includes('Hello new world.'), 'Multi-span same-line English words should merge with spaces');
  assert.ok(res.plainText.includes('深度学习模型架构'), 'Adjacent CJK spans and lines should merge without spaces');
  assert.ok(!res.plainText.includes('Journal of AI Research'), 'Short header should be marked as chrome');
  assert.ok(!res.plainText.includes('Page 3 of 10'), 'Footer page number should be marked as chrome');
  assert.ok(
    res.plainText.includes('This is a very long footnote line that exceeds sixty characters'),
    'Long footer text > 60 chars should remain readable'
  );
  const chromeParas = res.paragraphs.filter((p) => p.isChrome);
  assert.equal(chromeParas.length, 2);
});

test('P1-5: skip-rules skips [data-cr-pdf-chrome="true"] elements during cross-page reading', () => {
  const chromeEl = {
    nodeType: 1,
    tagName: 'P',
    matches: (selector) => selector.includes('[data-cr-pdf-chrome="true"]')
  };
  assert.equal(skipRules.getElementSkipReason(chromeEl), 'hidden');

  const normalPdfPara = {
    nodeType: 1,
    tagName: 'P',
    matches: () => false
  };
  assert.equal(skipRules.getElementSkipReason(normalPdfPara), null);
});
