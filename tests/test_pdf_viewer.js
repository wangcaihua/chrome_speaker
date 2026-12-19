const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pdfUtils = require('../shared/pdf-utils.js');
const pdfLayout = require('../pdf-viewer/pdf-text-layout.js');
const defaults = require('../shared/defaults.js');
const { createPdfViewerController } = require('../pdf-viewer/viewer-controller.js');

function mulAffine(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

function createFakeElement(tagName, id = '', options = {}) {
  const listeners = new Map();
  let _innerHTML = '';
  let _textContent = '';
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    className: '',
    title: '',
    type: '',
    value: '',
    max: '',
    disabled: false,
    hidden: false,
    dataset: {},
    style: {},
    attributes: {},
    children: [],
    get childNodes() {
      return this.children;
    },
    clientWidth: options.clientWidth ?? 900,
    clientHeight: options.clientHeight ?? 700,
    width: 0,
    height: 0,
    files: [],
    _rect: options.rect || { top: 0, bottom: 800, left: 0, right: 600, height: 800, width: 600 },
    _scrollIntoViewCalls: [],
    _clickCount: 0,
    _canvasCtxNull: Boolean(options.canvasCtxNull),
    _ctxCalls: { setTransform: 0, measureText: 0, fontSets: [] },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(val) {
      _innerHTML = String(val);
      if (val === '') {
        this.children = [];
      }
    },
    get textContent() {
      if (this.children.length > 0 && !_textContent) {
        return this.children.map((c) => c.textContent).join('');
      }
      return _textContent;
    },
    set textContent(val) {
      _textContent = String(val);
    },
    appendChild(child) {
      if (child && child.isFragment) {
        for (const c of child.children) {
          this.children.push(c);
        }
        child.children = [];
        return child;
      }
      this.children.push(child);
      return child;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, eventObj = {}) {
      const fns = listeners.get(type) || [];
      const evt = { preventDefault() {}, target: el, ...eventObj };
      for (const fn of fns) fn(evt);
    },
    click() {
      this._clickCount += 1;
      this.dispatchEvent('click');
    },
    scrollIntoView(arg) {
      this._scrollIntoViewCalls.push(arg);
    },
    getBoundingClientRect() {
      return this._rect;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (selector === '.cr-pdf-para' && child.className === 'cr-pdf-para') {
            results.push(child);
          } else if (selector === '.cr-pdf-span' && child.className === 'cr-pdf-span') {
            results.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    getContext() {
      if (this._canvasCtxNull) return null;
      let _font = '';
      return {
        get font() {
          return _font;
        },
        set font(v) {
          _font = v;
          el._ctxCalls.fontSets.push(v);
        },
        setTransform() {
          el._ctxCalls.setTransform += 1;
        },
        measureText(text) {
          el._ctxCalls.measureText += 1;
          return { width: String(text).length * 8 };
        }
      };
    }
  };
  return el;
}

function createTestEnv(overrides = {}) {
  const ids = [
    'doc-title', 'btn-toggle-outline', 'btn-close-outline', 'outline-sidebar', 'outline-list',
    'btn-prev-page', 'btn-next-page', 'page-input', 'page-count', 'btn-zoom-out', 'btn-zoom-in',
    'btn-fit-width', 'zoom-label', 'btn-read-page', 'btn-summary-pdf', 'btn-translate-pdf',
    'btn-open-local', 'local-file-input', 'btn-open-native', 'viewer-main', 'pdf-pages',
    'status-banner', 'status-spinner', 'status-title', 'status-desc', 'status-actions', 'drop-overlay'
  ];

  const elements = new Map();
  for (const id of ids) {
    elements.set(id, createFakeElement('div', id));
  }
  elements.get('viewer-main')._rect = { top: 0, bottom: 700, left: 0, right: 900, height: 700, width: 900 };
  elements.get('viewer-main').clientWidth = 900;

  const createdCanvases = [];
  const doc = {
    title: 'Chrome Reader PDF',
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      const el = createFakeElement(tag, '', {
        canvasCtxNull: tag === 'canvas' && overrides.canvasCtxNull
      });
      if (tag === 'canvas') createdCanvases.push(el);
      return el;
    },
    createDocumentFragment() {
      return {
        isFragment: true,
        children: [],
        appendChild(c) {
          this.children.push(c);
          return c;
        }
      };
    },
    createRange() {
      return {
        start: null,
        end: null,
        setStartBefore(node) {
          this.start = node;
        },
        setEndAfter(node) {
          this.end = node;
        }
      };
    }
  };

  const winListeners = new Map();
  const replacedUrls = [];
  const selectionRanges = [];
  const win = {
    document: doc,
    devicePixelRatio: 2,
    location: {
      href: overrides.href || 'chrome-extension://ext123/pdf-viewer/viewer.html',
      replace(url) {
        replacedUrls.push(url);
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(type, eventObj = {}) {
      const fns = winListeners.get(type) || [];
      const evt = { preventDefault() {}, ...eventObj };
      for (const fn of fns) fn(evt);
    },
    getSelection() {
      return {
        removeAllRanges() {
          selectionRanges.length = 0;
        },
        addRange(r) {
          selectionRanges.push(r);
        }
      };
    },
    __chromeReaderController: overrides.readerController || null
  };

  const observers = [];
  class FakeIntersectionObserver {
    constructor(cb, opts) {
      this.cb = cb;
      this.opts = opts;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) {
      this.observed.push(el);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(entries) {
      this.cb(entries);
    }
  }

  const chromeApi = overrides.chrome || {
    runtime: {
      lastError: null,
      getURL: (p) => `chrome-extension://ext123/${p}`,
      sendMessage: (msg, cb) => cb && cb({ ok: true, nativeUrl: `${msg.url}#cr-native-pdf` })
    }
  };

  return {
    win,
    doc,
    elements,
    observers,
    replacedUrls,
    selectionRanges,
    createdCanvases,
    chromeApi,
    IntersectionObserver: FakeIntersectionObserver
  };
}

function createMockPdfDoc({
  numPages = 3,
  metadataTitle = '',
  outline = [],
  pageSpecs = {},
  renderDelayMs = 0
} = {}) {
  let destroyed = false;
  const cleanupCalls = [];
  const renderCalls = [];
  const textContentCalls = [];
  const getPageCalls = [];

  const pages = new Map();
  for (let p = 1; p <= numPages; p += 1) {
    const spec = pageSpecs[p] || {};
    const baseWidth = spec.width !== undefined ? spec.width : 600;
    const baseHeight = spec.height !== undefined ? spec.height : 800;
    const baseTransform = spec.transform || [1, 0, 0, -1, 0, baseHeight];
    const items =
      spec.items !== undefined
        ? spec.items
        : [
            {
              str: `Page ${p} body paragraph text.`,
              transform: [12, 0, 0, 12, 50, baseHeight - 120],
              width: 220,
              height: 12,
              fontName: 'F1'
            }
          ];

    const pageObj = {
      pageNum: p,
      getViewport({ scale }) {
        return {
          width: baseWidth * scale,
          height: baseHeight * scale,
          scale,
          transform: baseTransform.map((v, idx) => (idx < 6 ? v * scale : v))
        };
      },
      async getTextContent() {
        textContentCalls.push(p);
        return {
          items,
          styles: spec.styles || { F1: { fontFamily: 'serif' } }
        };
      },
      render({ viewport }) {
        renderCalls.push({ pageNum: p, scale: viewport.scale });
        let cancelled = false;
        let rejectFn;
        let resolveFn;
        const promise = new Promise((resolve, reject) => {
          resolveFn = resolve;
          rejectFn = reject;
          const finish = () => {
            if (!cancelled) resolve();
          };
          if (renderDelayMs > 0) {
            setTimeout(finish, renderDelayMs);
          } else {
            queueMicrotask(finish);
          }
        });
        return {
          promise,
          cancel() {
            cancelled = true;
            const err = new Error('Cancelled');
            err.name = 'RenderingCancelledException';
            rejectFn(err);
          },
          _resolve: resolveFn
        };
      },
      cleanup() {
        cleanupCalls.push(p);
      }
    };
    pages.set(p, pageObj);
  }

  return {
    numPages,
    get destroyed() {
      return destroyed;
    },
    cleanupCalls,
    renderCalls,
    textContentCalls,
    getPageCalls,
    destroy() {
      destroyed = true;
    },
    async getMetadata() {
      return metadataTitle ? { info: { Title: metadataTitle } } : { info: {} };
    },
    async getOutline() {
      return outline;
    },
    async getDestination(name) {
      return [{ num: 2, name }];
    },
    async getPageIndex(ref) {
      return typeof ref.num === 'number' ? ref.num - 1 : 0;
    },
    async getPage(p) {
      getPageCalls.push(p);
      return pages.get(p);
    }
  };
}

function createMockPdfjsLib(getDocumentImpl) {
  return {
    GlobalWorkerOptions: { workerSrc: '' },
    Util: { transform: mulAffine },
    getDocument: getDocumentImpl
  };
}

function createViewer(env, docOrGetDoc = () => createMockPdfDoc(), overrides = {}) {
  const getDoc =
    typeof docOrGetDoc === 'function'
      ? docOrGetDoc
      : () => ({ promise: Promise.resolve(docOrGetDoc), destroy() {} });
  return createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(getDoc),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false,
    ...overrides
  });
}

function makePdfBytes(extraSize = 0) {
  const header = Buffer.from('%PDF-1.7\n');
  if (extraSize <= 0) return new Uint8Array(header);
  const out = new Uint8Array(header.length + extraSize);
  out.set(header, 0);
  return out;
}

test('P1-7: viewer-controller exports UMD factory, viewer.js is thin ESM entry, viewer.html loads controller', () => {
  assert.equal(typeof createPdfViewerController, 'function');
  const root = path.resolve(__dirname, '..');
  const viewerJs = fs.readFileSync(path.join(root, 'pdf-viewer/viewer.js'), 'utf8');
  const viewerHtml = fs.readFileSync(path.join(root, 'pdf-viewer/viewer.html'), 'utf8');
  assert.ok(viewerJs.split('\n').length <= 35, 'viewer.js should be a thin ESM bootstrap entry');
  assert.ok(viewerJs.includes('createPdfViewerController'), 'viewer.js must delegate to createPdfViewerController');
  const ctrlIdx = viewerHtml.indexOf('src="./viewer-controller.js"');
  const entryIdx = viewerHtml.indexOf('src="./viewer.js"');
  assert.ok(ctrlIdx > 0 && entryIdx > ctrlIdx, 'viewer.html must load viewer-controller.js before viewer.js');
});

test('P1-1 & P2-3: openPdfFromUrl enforces timeout, size limit, loadToken cancellation, and stops active reading', async () => {
  let stopReadingCalls = 0;
  const env = createTestEnv({
    readerController: {
      stopReading() {
        stopReadingCalls += 1;
      }
    }
  });

  // 1. Timeout test
  let aborted = false;
  const slowFetch = (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        aborted = true;
        const e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
      });
    });

  const ctrl = createViewer(env, createMockPdfDoc(), {
    fetch: slowFetch,
    fetchTimeoutMs: 30,
    maxPdfBytes: 1024
  });

  await ctrl.openPdfFromUrl('https://example.com/slow.pdf');
  assert.equal(aborted, true, 'Slow fetch must be aborted on timeout');
  assert.ok(env.elements.get('status-desc').textContent.includes('超时'));
  assert.ok(stopReadingCalls >= 1, 'cleanupCurrentDoc must stop active reading');

  // 2. Content-Length over maxPdfBytes
  const bigHeaderCtrl = createViewer(env, createMockPdfDoc(), {
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '5000' : 'application/pdf') },
      arrayBuffer: async () => makePdfBytes(100).buffer
    }),
    maxPdfBytes: 1024
  });

  await bigHeaderCtrl.openPdfFromUrl('https://example.com/huge.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 3. Actual body over maxPdfBytes (when Content-Length missing)
  const bigBodyCtrl = createViewer(env, createMockPdfDoc(), {
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/pdf' },
      arrayBuffer: async () => makePdfBytes(2000).buffer
    }),
    maxPdfBytes: 1024
  });

  await bigBodyCtrl.openPdfFromUrl('https://example.com/huge-body.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 4. Stale loadToken destroys late-arriving pdfDoc
  const staleDoc = createMockPdfDoc({ numPages: 2 });
  const freshDoc = createMockPdfDoc({ numPages: 4 });
  let resolveStale;
  let callCount = 0;
  const raceCtrl = createViewer(
    env,
    () => {
      callCount += 1;
      return callCount === 1
        ? { promise: new Promise((r) => { resolveStale = r; }), destroy() {} }
        : { promise: Promise.resolve(freshDoc), destroy() {} };
    },
    { fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => makePdfBytes().buffer }) }
  );

  const p1 = raceCtrl.openPdfFromData(makePdfBytes(), { title: 'Old.pdf' });
  const p2 = raceCtrl.openPdfFromData(makePdfBytes(), { title: 'New.pdf' });
  await p2;
  resolveStale(staleDoc);
  await p1;

  assert.equal(staleDoc.destroyed, true, 'Stale pdfDoc must be destroyed when loadToken is superseded');
  assert.equal(raceCtrl.state.pdfDoc, freshDoc);
  assert.equal(raceCtrl.state.numPages, 4);
});

test('P2-8: file:// uses credentials omit and http(s) HTML response without %PDF- header is rejected', async () => {
  const fetchCalls = [];
  const env = createTestEnv();

  const ctrl = createViewer(env, createMockPdfDoc(), {
    fetch: async (url, opts) => {
      fetchCalls.push({ url, credentials: opts.credentials });
      if (url.startsWith('file://')) throw new Error('File access denied');
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        arrayBuffer: async () => Buffer.from('<html><body>Login required</body></html>').buffer
      };
    }
  });

  await ctrl.openPdfFromUrl('file:///Users/demo/secret.pdf');
  assert.equal(fetchCalls[0].credentials, 'omit', 'file:// must use credentials: omit');
  assert.ok(env.elements.get('status-title').textContent.includes('允许访问文件网址'));

  await ctrl.openPdfFromUrl('https://example.com/login-wall.pdf');
  assert.equal(fetchCalls[1].credentials, 'include', 'https:// must use credentials: include');
  assert.ok(env.elements.get('status-desc').textContent.includes('HTML'));
  assert.ok(env.elements.get('status-actions').children.some((b) => b.textContent.includes('原生查看器')));
});

test('P1-2 & P2-6 & P3: canvas render dedup, applyZoom race protection, multi-size pages, and zero-width NaN% guard', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({
    numPages: 3,
    renderDelayMs: 15,
    pageSpecs: {
      1: { width: 0, height: 800 }, // zero-width triggers 612 fallback
      2: { width: 800, height: 600 }, // landscape page
      3: { width: 600, height: 800 }
    }
  });

  const ctrl = createViewer(env, mockDoc);

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'Mixed.pdf' });
  assert.ok(!env.elements.get('zoom-label').textContent.includes('NaN'), 'Zero-width page must not produce NaN%');

  // Render page 2 concurrently twice at same scale -> deduped to single render call
  const beforeRenderCount = mockDoc.renderCalls.filter((c) => c.pageNum === 2).length;
  const r1 = ctrl.renderPageCanvasAndText(2);
  const r2 = ctrl.renderPageCanvasAndText(2);
  assert.strictEqual(r1, r2, 'Concurrent render at same scale must reuse promise');
  await Promise.all([r1, r2]);
  const afterRenderCount = mockDoc.renderCalls.filter((c) => c.pageNum === 2).length;
  assert.ok(afterRenderCount - beforeRenderCount <= 1);

  // Rapid consecutive applyZoom calls -> last zoom wins, landscape page 2 preserves its own aspect ratio
  const z1 = ctrl.applyZoom(1.5);
  const z2 = ctrl.applyZoom(2.0);
  await Promise.all([z1, z2]);

  assert.equal(ctrl.state.scale, 2.0);
  const ps2 = ctrl.state.pageStates.get(2);
  assert.equal(ps2.container.style.width, '1600px', 'Landscape page 2 must scale from its own baseWidth (800 * 2)');
  assert.equal(ps2.container.style.height, '1200px', 'Landscape page 2 must scale from its own baseHeight (600 * 2)');

  // fitToWidth also guards against zero-width page
  ctrl.state.currentPage = 1;
  await ctrl.fitToWidth();
  assert.ok(Number.isFinite(ctrl.state.scale));
});

test('P1-3: offscreen canvas LRU evicts farthest pages beyond maxCachedCanvases and pagehide cleans up', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({ numPages: 8 });

  const ctrl = createViewer(env, mockDoc, { maxCachedCanvases: 3, autoInit: true });

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'Long.pdf' });

  // Move to page 7 and render pages 5, 6, 7, 8
  ctrl.state.currentPage = 7;
  await ctrl.renderPageCanvasAndText(5);
  await ctrl.renderPageCanvasAndText(6);
  await ctrl.renderPageCanvasAndText(7);
  await ctrl.renderPageCanvasAndText(8);

  assert.ok(ctrl.state.renderedCanvasPages.size <= 3, 'Cached canvases must not exceed maxCachedCanvases');
  const ps1 = ctrl.state.pageStates.get(1);
  assert.equal(ps1.canvas.width, 0, 'Farthest page 1 canvas must be evicted and zeroed');
  assert.equal(ps1.canvas.height, 0);
  assert.equal(ps1.renderedScale, 0);
  assert.ok(mockDoc.cleanupCalls.includes(1), 'Evicted page must invoke page.cleanup()');

  // pagehide triggers full cleanup
  const ps7 = ctrl.state.pageStates.get(7);
  env.win.dispatchEvent('pagehide');
  assert.equal(mockDoc.destroyed, true, 'pagehide must destroy pdfDoc');
  assert.equal(ps7.canvas.width, 0, 'pagehide must zero remaining canvases');
  assert.equal(ctrl.state.pdfDoc, null);
});

test('P1-4 & P2-1: buildTextLayerDom passes viewportTransform for rotated pages and uses unified CJK/space rules', async () => {
  const env = createTestEnv();
  const rot90Transform = [0, 1, 1, 0, 0, 0];
  const mockDoc = createMockPdfDoc({
    numPages: 2,
    pageSpecs: {
      1: {
        width: 600,
        height: 800,
        items: [
          // Chinese multi-line paragraph + English word gap
          { str: '深度', transform: [12, 0, 0, 12, 40, 680], width: 24, height: 12, fontName: 'F1' },
          { str: '学习', transform: [12, 0, 0, 12, 72, 680], width: 24, height: 12, fontName: 'F1' },
          { str: '模型架构', transform: [12, 0, 0, 12, 40, 664], width: 48, height: 12, fontName: 'F1' },
          // English two-word line + next line
          { str: 'Hello', transform: [12, 0, 0, 12, 40, 600], width: 35, height: 12, fontName: 'F1' },
          { str: 'world', transform: [12, 0, 0, 12, 85, 600], width: 35, height: 12, fontName: 'F1' },
          { str: 'today.', transform: [12, 0, 0, 12, 40, 584], width: 35, height: 12, fontName: 'F1' }
        ]
      },
      2: {
        width: 800,
        height: 600,
        transform: rot90Transform,
        items: [
          { str: 'Second rotated line.', transform: [0, 12, -12, 0, 160, 50], width: 140, height: 12, fontName: 'F1' },
          { str: 'First rotated line.', transform: [0, 12, -12, 0, 100, 50], width: 130, height: 12, fontName: 'F1' }
        ]
      }
    }
  });

  const ctrl = createViewer(env, mockDoc);

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'CJK-Rot.pdf' });

  const ps1 = ctrl.state.pageStates.get(1);
  const p1Text = ps1.textLayer.textContent;
  assert.ok(p1Text.includes('深度学习模型架构'), `CJK spans/lines must not insert extra spaces, got: ${p1Text}`);
  assert.ok(p1Text.includes('Hello world today.'), `English spans/lines must preserve spaces, got: ${p1Text}`);

  await ctrl.renderPageCanvasAndText(2);
  const ps2 = ctrl.state.pageStates.get(2);
  const p2Text = ps2.textLayer.textContent;
  assert.ok(
    p2Text.indexOf('First rotated line.') < p2Text.indexOf('Second rotated line.'),
    `Rotated page text layer must be in visual top-to-bottom order, got: ${p2Text}`
  );
});

test('P1-5: sliding window warms up pages beyond 40 when navigating to page 45', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({ numPages: 55 });

  const ctrl = createViewer(env, mockDoc);

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'Book55.pdf' });
  await new Promise((r) => setTimeout(r, 20));
  // Page 46 should not be warmed up initially
  assert.equal(ctrl.state.pageStates.get(46).textScale, 0);

  // Jump to page 45 -> should automatically warm up pages 46, 47, 48
  ctrl.scrollToPage(45);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(ctrl.state.pageStates.get(46).textScale > 0, 'Page 46 text layer must be warmed up');
  assert.ok(ctrl.state.pageStates.get(47).textScale > 0, 'Page 47 text layer must be warmed up');
  assert.ok(ctrl.state.pageStates.get(48).textScale > 0, 'Page 48 text layer must be warmed up');
});

test('P2-2, P2-4, P2-7, P2-9: full text extraction snapshots doc, binary-search scroll, scrollToPage clamping, null canvas ctx, local file error, native fallback with lastError', async () => {
  let readSelectionCalls = 0;
  const summaryCalls = [];
  const env = createTestEnv({
    canvasCtxNull: true,
    readerController: {
      startReadingCurrentSelection() {
        readSelectionCalls += 1;
      },
      startSummaryReading(opts) {
        summaryCalls.push(opts);
      },
      stopReading() {}
    }
  });

  const mockDoc = createMockPdfDoc({
    numPages: 5,
    metadataTitle: 'Real Metadata Title',
    outline: [
      {
        title: 'Chapter 1',
        dest: 'dest-ch1',
        items: [{ title: 'Section 1.1', dest: [{ num: 3 }] }]
      }
    ],
    pageSpecs: {
      4: { items: [] } // Scanned/empty page
    }
  });

  let lastErrorState = { message: 'Extension disconnected' };
  env.chromeApi.runtime = {
    get lastError() {
      return lastErrorState;
    },
    getURL: (p) => `chrome-extension://ext123/${p}`,
    sendMessage: (_msg, cb) => cb && cb(undefined)
  };

  const ctrl = createViewer(env, mockDoc, { autoInit: true });

  // Initial welcome screen when no ?src=
  assert.equal(env.elements.get('status-banner').hidden, false);
  assert.ok(env.elements.get('status-title').textContent.includes('欢迎'));

  // measureTextWidth returns 0 safely when getContext('2d') is null
  assert.equal(ctrl.measureTextWidth('Hello', 12, 'sans-serif'), 0);

  await ctrl.openPdfFromData(makePdfBytes(), {
    title: 'Fallback.pdf',
    sourceUrl: 'https://example.com/doc.pdf'
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(ctrl.state.docTitle, 'Real Metadata Title');
  assert.equal(env.elements.get('btn-toggle-outline').disabled, false);

  // Outline click navigates
  const outlineBtns = env.elements.get('outline-list').children;
  assert.equal(outlineBtns.length, 2);
  outlineBtns[0].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctrl.state.currentPage, 2);

  // scrollToPage uses Math.trunc and writes back clamped value to pageInput
  env.elements.get('page-input').value = '999';
  ctrl.scrollToPage(999.9);
  assert.equal(ctrl.state.currentPage, 5);
  assert.equal(env.elements.get('page-input').value, '5');

  ctrl.scrollToPage(2.9);
  assert.equal(ctrl.state.currentPage, 2);
  assert.equal(env.elements.get('page-input').value, '2');

  // Binary search in updateCurrentPageOnScroll
  for (let p = 1; p <= 5; p += 1) {
    const top = (p - 3) * 820;
    ctrl.state.pageStates.get(p).container._rect = {
      top,
      bottom: top + 800,
      height: 800
    };
  }
  ctrl.updateCurrentPageOnScroll();
  assert.equal(ctrl.state.currentPage, 3, 'Binary search must find page 3 overlapping focusY');

  // Gap between pages in binary search
  for (let p = 1; p <= 5; p += 1) {
    const top = (p - 3) * 900 + 260;
    ctrl.state.pageStates.get(p).container._rect = {
      top,
      bottom: top + 800,
      height: 800
    };
  }
  ctrl.updateCurrentPageOnScroll();
  assert.equal(ctrl.state.currentPage, 3);

  // Extract full text via hook (reuses cached layoutResult & cleans up offscreen pages)
  const extracted = await env.win.__CR_EXTRACT_PAGE_TEXT_ASYNC__();
  assert.ok(extracted.text.includes('Page 1 body paragraph text.'));
  assert.ok(extracted.text.includes('Page 5 body paragraph text.'));
  // Second call returns cached result
  const extracted2 = await env.win.__CR_EXTRACT_PAGE_TEXT_ASYNC__();
  assert.strictEqual(extracted2, extracted);

  // startReadingFromCurrentPage on normal page selects body paragraphs and starts reading
  ctrl.state.currentPage = 1;
  await ctrl.startReadingFromCurrentPage();
  assert.equal(readSelectionCalls, 1);

  // startReadingFromCurrentPage on scanned/empty page shows status banner
  ctrl.state.currentPage = 4;
  await ctrl.startReadingFromCurrentPage();
  assert.ok(env.elements.get('status-title').textContent.includes('未检测到可读文字'));

  // Summary / Translate toolbar buttons
  env.elements.get('btn-summary-pdf').click();
  env.elements.get('btn-translate-pdf').click();
  assert.equal(summaryCalls.length, 2);
  assert.equal(summaryCalls[0].task, 'summary');
  assert.equal(summaryCalls[1].task, 'translate');

  // Native fallback reads chrome.runtime.lastError and falls back to #cr-native-pdf
  ctrl.openInNativeViewer();
  assert.equal(env.replacedUrls.at(-1), 'https://example.com/doc.pdf#cr-native-pdf');

  // openLocalFile error handling
  await ctrl.openLocalFile({
    name: 'broken.pdf',
    arrayBuffer: async () => {
      throw new Error('Disk read error');
    }
  });
  assert.ok(env.elements.get('status-title').textContent.includes('读取本地'));
  assert.ok(env.elements.get('status-desc').textContent.includes('Disk read error'));
});

test('UI events, IntersectionObserver, drag-and-drop, init with ?src=, and native fallback without chrome API', async () => {
  const env = createTestEnv({
    href: 'chrome-extension://ext123/pdf-viewer/viewer.html?src=https%3A%2F%2Fexample.com%2Fremote.pdf'
  });
  const mockDoc = createMockPdfDoc({ numPages: 4 });
  const ctrl = createViewer(env, mockDoc, {
    chrome: null,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/pdf' : '128') },
      arrayBuffer: async () => makePdfBytes(64).buffer
    }),
    autoInit: true
  });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ctrl.state.numPages, 4);
  assert.equal(ctrl.state.sourceUrl, 'https://example.com/remote.pdf');

  // Outline toggle & close
  env.elements.get('outline-sidebar').hidden = true;
  env.elements.get('btn-toggle-outline').click();
  assert.equal(env.elements.get('outline-sidebar').hidden, false);
  env.elements.get('btn-close-outline').click();
  assert.equal(env.elements.get('outline-sidebar').hidden, true);

  // Page nav buttons & page input change
  env.elements.get('btn-next-page').click();
  assert.equal(ctrl.state.currentPage, 2);
  env.elements.get('btn-prev-page').click();
  assert.equal(ctrl.state.currentPage, 1);
  env.elements.get('page-input').value = '3';
  env.elements.get('page-input').dispatchEvent('change');
  assert.equal(ctrl.state.currentPage, 3);

  // Zoom buttons & fit width
  const beforeScale = ctrl.state.scale;
  env.elements.get('btn-zoom-in').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(ctrl.state.scale > beforeScale);
  env.elements.get('btn-zoom-out').click();
  await new Promise((r) => setTimeout(r, 15));
  env.elements.get('btn-fit-width').click();
  await new Promise((r) => setTimeout(r, 15));

  // Read page button
  env.elements.get('btn-read-page').click();
  await new Promise((r) => setTimeout(r, 15));

  // IntersectionObserver triggers page render & currentPage update
  assert.ok(env.observers.length >= 1);
  const obs = env.observers.at(-1);
  const ps4 = ctrl.state.pageStates.get(4);
  obs.trigger([
    { target: { dataset: { pageNumber: '' } }, isIntersecting: true, intersectionRatio: 0.5 },
    { target: ps4.container, isIntersecting: true, intersectionRatio: 0.6 }
  ]);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctrl.state.currentPage, 4);

  // Scroll event throttled via rAF
  for (let p = 1; p <= 4; p += 1) {
    ctrl.state.pageStates.get(p).container._rect = { top: (p - 2) * 850, bottom: (p - 2) * 850 + 800, height: 800 };
  }
  env.elements.get('viewer-main').dispatchEvent('scroll');
  assert.equal(ctrl.state.currentPage, 2);

  // Native fallback without chromeApi uses direct location.replace
  env.elements.get('btn-open-native').click();
  assert.equal(env.replacedUrls.at(-1), 'https://example.com/remote.pdf#cr-native-pdf');

  // Local file input & drag-and-drop
  env.elements.get('btn-open-local').click();
  assert.equal(env.elements.get('local-file-input')._clickCount, 1);

  const fakeFile = {
    name: 'dropped.pdf',
    type: 'application/pdf',
    arrayBuffer: async () => makePdfBytes(16).buffer
  };
  env.elements.get('local-file-input').dispatchEvent('change', { target: { files: [fakeFile], value: 'dropped.pdf' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.state.docTitle, 'dropped.pdf');

  env.win.dispatchEvent('dragenter');
  assert.equal(env.elements.get('drop-overlay').hidden, false);
  env.win.dispatchEvent('dragover');
  env.win.dispatchEvent('dragleave');
  assert.equal(env.elements.get('drop-overlay').hidden, true);
  env.win.dispatchEvent('drop', { dataTransfer: { files: [fakeFile] } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.state.docTitle, 'dropped.pdf');
});

test('Error paths, scanned PDF full-text hook, extractFullPdfTextAsync abort, and renderTask cancel-await', async () => {
  const env = createTestEnv();

  // 1. HTTP 404 & empty body & getDocument rejection
  let fetchMode = '404';
  let rejectGetDoc = false;
  const scannedDoc = createMockPdfDoc({
    numPages: 2,
    pageSpecs: {
      1: { items: [] },
      2: { items: [] }
    }
  });

  const ctrl = createViewer(
    env,
    () =>
      rejectGetDoc
        ? { promise: Promise.reject(new Error('Invalid PDF structure')), destroy() {} }
        : { promise: Promise.resolve(scannedDoc), destroy() {} },
    {
      fetch: async () =>
        fetchMode === '404'
          ? { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => null } }
          : { ok: true, status: 200, headers: { get: () => 'application/pdf' }, arrayBuffer: async () => new ArrayBuffer(0) },
      maxPdfBytes: 256
    }
  );

  await ctrl.openPdfFromUrl('https://example.com/missing.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('HTTP 404'));

  fetchMode = 'empty';
  await ctrl.openPdfFromUrl('https://example.com/empty.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('为空'));

  // Oversize data in openPdfFromData
  await ctrl.openPdfFromData(makePdfBytes(512), { title: 'Big.pdf', sourceUrl: 'https://example.com/big.pdf' });
  assert.ok(env.elements.get('status-title').textContent.includes('解析失败'));
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // Corrupted PDF in openPdfFromData
  rejectGetDoc = true;
  await ctrl.openPdfFromData(makePdfBytes(10), { title: 'Corrupt.pdf' });
  assert.ok(env.elements.get('status-desc').textContent.includes('Invalid PDF structure'));

  // Scanned PDF full-text hook returns emptyReason
  rejectGetDoc = false;
  await ctrl.openPdfFromData(makePdfBytes(10), { title: 'Scanned.pdf' });
  const hookRes = await env.win.__CR_EXTRACT_PAGE_TEXT_ASYNC__();
  assert.equal(hookRes.text, '');
  assert.ok(hookRes.emptyReason.includes('扫描件'));

  // measureTextWidth caches font across repeated calls
  const w1 = ctrl.measureTextWidth('Hello', 12, 'serif');
  const w2 = ctrl.measureTextWidth('World', 12, 'serif');
  assert.equal(w1, 40);
  assert.equal(w2, 40);

  // Cancel in-flight renderTask and await its promise before starting new render
  let cancelCalled = false;
  const ps1 = ctrl.state.pageStates.get(1);
  ps1.renderedScale = 0;
  ps1.renderTask = {
    promise: Promise.reject(Object.assign(new Error('Cancelled'), { name: 'RenderingCancelledException' })),
    cancel() {
      cancelCalled = true;
    }
  };
  await ctrl.renderPageCanvasAndText(1);
  assert.equal(cancelCalled, true, 'Existing renderTask must be cancelled and awaited before new render');

  // extractFullPdfTextAsync returns null if cleanupCurrentDoc runs mid-extraction
  ctrl.state.fullTextCache = null;
  const slowDoc = createMockPdfDoc({ numPages: 3 });
  const origGetPage = slowDoc.getPage.bind(slowDoc);
  slowDoc.getPage = async (p) => {
    await new Promise((r) => setTimeout(r, 15));
    return origGetPage(p);
  };
  ctrl.state.pdfDoc = slowDoc;
  ctrl.state.numPages = 3;
  const extractP = ctrl.extractFullPdfTextAsync();
  // Concurrent call returns same promise
  assert.strictEqual(ctrl.extractFullPdfTextAsync(), extractP);
  ctrl.cleanupCurrentDoc();
  assert.equal(await extractP, null, 'Full text extraction must abort cleanly when document is cleaned up');
});

test('S1-C [P1-1]: applyZoom releases existing high-res canvas memory and calls page.cleanup before clearing renderedCanvasPages', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({ numPages: 5 });

  const ctrl = createViewer(env, mockDoc);

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'ZoomMem.pdf' });
  await ctrl.renderPageCanvasAndText(3);
  await ctrl.renderPageCanvasAndText(4);

  const ps3 = ctrl.state.pageStates.get(3);
  const ps4 = ctrl.state.pageStates.get(4);
  assert.ok(ps3.canvas.width > 0 && ps3.canvas.height > 0, 'Page 3 canvas should be allocated before zoom');
  assert.ok(ps4.canvas.width > 0 && ps4.canvas.height > 0, 'Page 4 canvas should be allocated before zoom');

  mockDoc.cleanupCalls.length = 0;
  ctrl.state.currentPage = 1;
  await ctrl.applyZoom(2.0);

  assert.equal(ps3.canvas.width, 0, 'Page 3 canvas width must be zeroed on applyZoom');
  assert.equal(ps3.canvas.height, 0, 'Page 3 canvas height must be zeroed on applyZoom');
  assert.equal(ps4.canvas.width, 0, 'Page 4 canvas width must be zeroed on applyZoom');
  assert.equal(ps4.canvas.height, 0, 'Page 4 canvas height must be zeroed on applyZoom');
  assert.ok(mockDoc.cleanupCalls.includes(3), 'Page 3 cleanup() must be called on applyZoom');
  assert.ok(mockDoc.cleanupCalls.includes(4), 'Page 4 cleanup() must be called on applyZoom');
});

test('S1-C [P1-2]: openLocalFile pre-checks file.size, openPdfFromUrl streams & aborts oversized chunked response, openPdfFromData enforces parseTimeoutMs', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({ numPages: 2 });

  // 1. openLocalFile rejects oversized file BEFORE calling arrayBuffer()
  let arrayBufferCalled = false;
  const ctrl = createViewer(env, mockDoc, { maxPdfBytes: 1024 });

  await ctrl.openLocalFile({
    name: 'huge-local.pdf',
    size: 2048,
    arrayBuffer: async () => {
      arrayBufferCalled = true;
      return makePdfBytes(2048).buffer;
    }
  });
  assert.equal(arrayBufferCalled, false, 'Oversized local file must not invoke arrayBuffer()');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 2. openPdfFromUrl streaming chunked response aborts & cancels reader once exceeding maxPdfBytes
  let readerCancelCount = 0;
  let signalAborted = false;
  let chunkIdx = 0;
  const streamChunks = [makePdfBytes(400), new Uint8Array(400), new Uint8Array(400), new Uint8Array(400)];
  const streamCtrl = createViewer(env, mockDoc, {
    fetch: async (_url, opts) => {
      opts.signal.addEventListener('abort', () => {
        signalAborted = true;
      });
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/pdf' : null) },
        body: {
          getReader: () => ({
            read: async () =>
              chunkIdx < streamChunks.length
                ? { done: false, value: streamChunks[chunkIdx++] }
                : { done: true, value: undefined },
            cancel: async () => { readerCancelCount += 1; },
            releaseLock() {}
          })
        },
        arrayBuffer: async () => {
          throw new Error('Should use body.getReader() streaming instead of arrayBuffer()');
        }
      };
    },
    maxPdfBytes: 1024
  });

  await streamCtrl.openPdfFromUrl('https://example.com/chunked-huge.pdf');
  assert.equal(readerCancelCount, 1, 'Streaming reader must be cancelled when exceeding maxPdfBytes');
  assert.equal(signalAborted, true, 'Fetch AbortController must be aborted when stream exceeds maxPdfBytes');
  assert.equal(chunkIdx, 3, 'Should stop reading chunks immediately upon exceeding maxPdfBytes');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 3. openPdfFromData enforces parseTimeoutMs and destroys loadingTask
  let loadingTaskDestroyed = false;
  const timeoutCtrl = createViewer(
    env,
    () => ({
      promise: new Promise(() => {}),
      destroy() {
        loadingTaskDestroyed = true;
        return Promise.resolve();
      }
    }),
    { parseTimeoutMs: 25 }
  );

  await timeoutCtrl.openPdfFromData(makePdfBytes(16), {
    title: 'Hanging.pdf',
    sourceUrl: 'https://example.com/hanging.pdf'
  });
  assert.equal(loadingTaskDestroyed, true, 'Timed-out loadingTask must be destroyed');
  assert.ok(env.elements.get('status-desc').textContent.includes('超时'), 'Status desc must report parse timeout');
  assert.ok(env.elements.get('status-actions').children.some((b) => b.textContent.includes('原生查看器')));
});

test('S1-C [P2-13]: evictDistantCanvases recycles distant text layers (>5 pages) while preserving ±5 pages, and extractFullPdfTextAsync avoids retaining layoutResult for distant pages', async () => {
  const env = createTestEnv();
  const mockDoc = createMockPdfDoc({ numPages: 15 });

  const ctrl = createViewer(env, mockDoc, { maxCachedCanvases: 3 });

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'LongBook15.pdf' });
  await ctrl.renderPageCanvasAndText(1);
  await ctrl.renderPageCanvasAndText(2);
  await ctrl.ensurePageTextLayer(3);

  // Move to page 10 and render pages 9, 10, 11, 12 -> evicts distant pages (distance > 5: pages 1, 2, 3)
  ctrl.state.currentPage = 10;
  await ctrl.renderPageCanvasAndText(9);
  await ctrl.renderPageCanvasAndText(10);
  await ctrl.renderPageCanvasAndText(11);
  await ctrl.renderPageCanvasAndText(12);

  // Page 1 (dist 9 > 5) must have textLayer, textScale, layoutResult, textContent, page recycled
  const ps1 = ctrl.state.pageStates.get(1);
  assert.equal(ps1.textLayer.innerHTML, '', 'Distant page 1 textLayer must be cleared');
  assert.equal(ps1.textScale, 0, 'Distant page 1 textScale must be reset');
  assert.equal(ps1.layoutResult, null, 'Distant page 1 layoutResult must be released');
  assert.equal(ps1.textContent, null, 'Distant page 1 textContent must be released');
  assert.equal(ps1.page, null, 'Distant page 1 page handle must be released');

  // Page 3 (warmed-up text layer only, dist 7 > 5) must also be recycled
  const ps3 = ctrl.state.pageStates.get(3);
  assert.equal(ps3.textLayer.innerHTML, '', 'Distant warmed-up page 3 textLayer must be cleared');
  assert.equal(ps3.textScale, 0);
  assert.equal(ps3.layoutResult, null);
  assert.equal(ps3.page, null);

  // Page 9 (dist 1 <= 5, even if canvas evicted) must keep textLayer & layoutResult for cross-page reading
  const ps9 = ctrl.state.pageStates.get(9);
  assert.ok(ps9.textScale > 0, 'Nearby page 9 within ±5 pages must retain textScale');
  assert.ok(ps9.layoutResult !== null, 'Nearby page 9 within ±5 pages must retain layoutResult');

  // extractFullPdfTextAsync must not retain full layoutResult/textContent for distant pages (e.g. page 1, page 15? dist 5 -> page 1 dist 9)
  ctrl.state.fullTextCache = null;
  const full = await ctrl.extractFullPdfTextAsync();
  assert.ok(full.text.includes('Page 1 body paragraph text.'));
  assert.ok(full.text.includes('Page 15 body paragraph text.'));
  assert.equal(ps1.layoutResult, null, 'extractFullPdfTextAsync must not retain layoutResult for distant page 1');
  assert.equal(ps1.textContent, null, 'extractFullPdfTextAsync must not retain textContent for distant page 1');
});

test('S1-C [P2-18]: openPdfFromUrl rejects unsupported protocols before fetch and rejects non-PDF content without %PDF- magic header', async () => {
  const env = createTestEnv();
  let fetchCalled = 0;

  const ctrl = createViewer(env, createMockPdfDoc(), {
    fetch: async () => {
      fetchCalled += 1;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        arrayBuffer: async () => Buffer.from('{"error":"not a pdf"}').buffer
      };
    }
  });

  // 1. Unsupported protocols must be rejected without calling fetch
  for (const badUrl of ['javascript:alert(1)', 'data:application/pdf;base64,JVBERi0=', 'chrome-extension://abc/x.pdf', 'not-a-url']) {
    await ctrl.openPdfFromUrl(badUrl);
    assert.equal(fetchCalled, 0, `Unsupported protocol URL must not call fetch: ${badUrl}`);
    assert.equal(env.elements.get('status-banner').hidden, false);
  }

  // 2. Non-file:// response with non-PDF content-type and without %PDF- magic header must be rejected
  await ctrl.openPdfFromUrl('https://example.com/fake.pdf');
  assert.equal(fetchCalled, 1);
  assert.ok(
    env.elements.get('status-desc').textContent.includes('不是有效的 PDF'),
    `Expected invalid PDF message, got: ${env.elements.get('status-desc').textContent}`
  );
});

test('S1-C [P2-22]: concurrent load cancellation in getMetadata/getPage/catch, streaming success/empty/cancel, and applyZoom/fitToWidth cancellation', async () => {
  const env = createTestEnv();

  // 1. Concurrent loadToken cancellation during getMetadata
  let resolveMeta;
  const staleMetaDoc = createMockPdfDoc({ numPages: 2 });
  staleMetaDoc.getMetadata = () => new Promise((r) => { resolveMeta = r; });
  const freshDoc1 = createMockPdfDoc({ numPages: 3 });
  let docSeq = 0;

  const ctrl1 = createViewer(env, () => {
    docSeq += 1;
    return { promise: Promise.resolve(docSeq === 1 ? staleMetaDoc : freshDoc1), destroy() {} };
  });

  const loadMetaP1 = ctrl1.openPdfFromData(makePdfBytes(), { title: 'MetaStale.pdf' });
  await new Promise((r) => setTimeout(r, 5));
  const loadMetaP2 = ctrl1.openPdfFromData(makePdfBytes(), { title: 'MetaFresh.pdf' });
  await loadMetaP2;
  resolveMeta({ info: { Title: 'Stale Title' } });
  await loadMetaP1;
  assert.equal(staleMetaDoc.destroyed, true, 'Stale pdfDoc must be destroyed when superseded during getMetadata');
  assert.equal(ctrl1.state.pdfDoc, freshDoc1);

  // 2. Concurrent loadToken cancellation during getPage(1) & getMetadata throw fallback
  let resolveFirstPage;
  const stalePageDoc = createMockPdfDoc({ numPages: 2 });
  stalePageDoc.getMetadata = async () => { throw new Error('metadata broken'); };
  const origStaleGetPage = stalePageDoc.getPage.bind(stalePageDoc);
  stalePageDoc.getPage = (p) => new Promise((r) => {
    resolveFirstPage = () => r(origStaleGetPage(p));
  });
  const freshDoc2 = createMockPdfDoc({ numPages: 2 });
  docSeq = 0;

  const ctrl2 = createViewer(env, () => {
    docSeq += 1;
    return { promise: Promise.resolve(docSeq === 1 ? stalePageDoc : freshDoc2), destroy() {} };
  });

  const loadPageP1 = ctrl2.openPdfFromData(makePdfBytes(), { title: 'PageStale.pdf' });
  await new Promise((r) => setTimeout(r, 5));
  const loadPageP2 = ctrl2.openPdfFromData(makePdfBytes(), { title: 'PageFresh.pdf' });
  await loadPageP2;
  resolveFirstPage();
  await loadPageP1;
  assert.equal(stalePageDoc.destroyed, true, 'Stale pdfDoc must be destroyed when superseded during getPage(1)');

  // 3. Concurrent loadToken cancellation in catch block of openPdfFromData (getPage rejects after superseded)
  let rejectFirstPage;
  const staleCatchDoc = createMockPdfDoc({ numPages: 2 });
  staleCatchDoc.getPage = () => new Promise((_r, rej) => { rejectFirstPage = rej; });
  const freshDoc3 = createMockPdfDoc({ numPages: 1 });
  docSeq = 0;

  const ctrl3 = createViewer(env, () => {
    docSeq += 1;
    return { promise: Promise.resolve(docSeq === 1 ? staleCatchDoc : freshDoc3), destroy() {} };
  });

  const loadCatchP1 = ctrl3.openPdfFromData(makePdfBytes(), { title: 'CatchStale.pdf' });
  await new Promise((r) => setTimeout(r, 5));
  const loadCatchP2 = ctrl3.openPdfFromData(makePdfBytes(), { title: 'CatchFresh.pdf' });
  await loadCatchP2;
  rejectFirstPage(new Error('late failure'));
  await loadCatchP1;
  assert.equal(staleCatchDoc.destroyed, true, 'Stale pdfDoc must be destroyed in catch when loadToken superseded');
  assert.equal(ctrl3.state.pdfDoc, freshDoc3);

  // 4. Streaming normal multi-chunk (Uint8Array + Int8Array), empty stream, and mid-stream cancellation
  let streamMode = 'ok';
  let midStreamCancelCalled = false;
  let resolveMidChunk;
  const streamOkDoc = createMockPdfDoc({ numPages: 2 });
  const streamCtrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(streamOkDoc), destroy() {} })),
    pdfUtils: null, // also exercises fallback URL parsing & title without pdfUtils
    pdfLayout,
    defaults,
    fetch: async () => {
      if (streamMode === 'ok') {
        const part1 = makePdfBytes(8);
        const part2 = new Int8Array([0x20, 0x25, 0x25, 0x45, 0x4f, 0x46]);
        const list = [part1, part2];
        let i = 0;
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/octet-stream' : null) },
          body: {
            getReader() {
              return {
                async read() {
                  if (i < list.length) return { done: false, value: list[i++] };
                  return { done: true, value: undefined };
                },
                async cancel() {},
                releaseLock() {}
              };
            }
          }
        };
      }
      if (streamMode === 'empty') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/pdf' },
          body: {
            getReader() {
              return {
                async read() { return { done: true, value: undefined }; },
                releaseLock() {}
              };
            }
          }
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/pdf' },
        body: {
          getReader() {
            return {
              read() {
                return new Promise((r) => {
                  resolveMidChunk = () => r({ done: false, value: makePdfBytes(4) });
                });
              },
              async cancel() {
                midStreamCancelCalled = true;
              },
              releaseLock() {}
            };
          }
        }
      };
    },
    IntersectionObserver: null, // exercises no-IntersectionObserver guard
    autoInit: false
  });

  // Invalid URL without pdfUtils
  await streamCtrl.openPdfFromUrl('ftp://example.com/a.pdf');
  assert.equal(env.elements.get('status-banner').hidden, false);
  await streamCtrl.openPdfFromUrl(':::bad:::');
  assert.equal(env.elements.get('status-banner').hidden, false);

  // Normal multi-chunk stream with %PDF- magic header and application/octet-stream
  streamMode = 'ok';
  await streamCtrl.openPdfFromUrl('https://example.com/stream-ok.pdf');
  assert.equal(streamCtrl.state.numPages, 2);

  // Empty stream
  streamMode = 'empty';
  await streamCtrl.openPdfFromUrl('https://example.com/stream-empty.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('为空'));

  // Mid-stream cancellation when superseded by cleanupCurrentDoc
  streamMode = 'cancel';
  const midP = streamCtrl.openPdfFromUrl('https://example.com/stream-cancel.pdf');
  await new Promise((r) => setTimeout(r, 5));
  streamCtrl.cleanupCurrentDoc();
  resolveMidChunk();
  await midP;
  assert.equal(midStreamCancelCalled, true, 'Mid-stream reader must be cancelled when loadToken changes');

  // 5. applyZoom & fitToWidth edge cases and concurrent cancellation
  await streamCtrl.openPdfFromData(makePdfBytes(), { title: 'ZoomEdge.pdf' });
  const curScale = streamCtrl.state.scale;
  await streamCtrl.applyZoom(curScale); // no-op when delta < 0.01
  assert.equal(streamCtrl.state.scale, curScale);

  // fitToWidth cancelled mid-await
  let resolveFitPage;
  const origGetPageFit = streamOkDoc.getPage.bind(streamOkDoc);
  streamOkDoc.getPage = (p) => new Promise((r) => {
    resolveFitPage = () => r(origGetPageFit(p));
  });
  const fitP = streamCtrl.fitToWidth();
  await new Promise((r) => setTimeout(r, 5));
  streamCtrl.state.renderEpoch += 1;
  resolveFitPage();
  await fitP;
  streamOkDoc.getPage = origGetPageFit;

  // applyZoom when pdfDoc is null
  streamCtrl.cleanupCurrentDoc();
  await streamCtrl.applyZoom(1.5);
  await streamCtrl.fitToWidth();
  assert.equal(await streamCtrl.extractFullPdfTextAsync(), null);
  await streamCtrl.startReadingFromCurrentPage();
  await streamCtrl.openLocalFile(null);
  streamCtrl.openInNativeViewer();
  streamCtrl.updateCurrentPageOnScroll();
  await streamCtrl.renderPageCanvasAndText(1);
  await streamCtrl.ensurePageTextLayer(1);
});

test('S1-C [P2-22]: defensive catch paths, outline errors, plainText reuse, rotated zero-width spans, scroll throttle, and non-PDF drop', async () => {
  const env = createTestEnv({
    readerController: {
      stopReading() {
        throw new Error('stopReading boom');
      }
    }
  });

  const rot90Transform = [0, 1, 1, 0, 0, 0];
  const mockDoc = createMockPdfDoc({
    numPages: 12,
    pageSpecs: {
      1: {
        width: 600,
        height: 800,
        transform: rot90Transform,
        items: [
          { str: '', transform: [12, 0, 0, 12, 40, 700], width: 0, height: 12, fontName: 'F1' },
          { str: 'A', transform: [0, 12, -12, 0, 100, 50], width: 0, height: 12, fontName: 'F1' },
          { str: 'Header', transform: [12, 0, 0, 12, 40, 780], width: 60, height: 12, fontName: 'F1' }
        ]
      }
    }
  });
  mockDoc.getOutline = async () => {
    throw new Error('outline failed');
  };

  let rafCb = null;
  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({
      promise: Promise.resolve(mockDoc),
      destroy() {
        throw new Error('destroy loadingTask boom');
      }
    })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => {
      rafCb = fn;
    },
    autoInit: true
  });

  await ctrl.openPdfFromData(makePdfBytes(), { title: 'Defensive.pdf' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(env.elements.get('btn-toggle-outline').disabled, true);

  // Extract full text once (populates plainText for distant page 12), clear fullTextCache, extract again (reuses plainText!)
  const firstFull = await ctrl.extractFullPdfTextAsync();
  assert.ok(firstFull.text.includes('Page 12 body paragraph text.'));
  const ps12 = ctrl.state.pageStates.get(12);
  assert.equal(ps12.layoutResult, null);
  assert.ok(typeof ps12.plainText === 'string' && ps12.plainText.includes('Page 12'));

  const getPageCountBefore = mockDoc.getPageCalls.length;
  ctrl.state.fullTextCache = null;
  const secondFull = await ctrl.extractFullPdfTextAsync();
  assert.ok(secondFull.text.includes('Page 12 body paragraph text.'));
  assert.equal(
    mockDoc.getPageCalls.filter((p) => p === 12).length,
    mockDoc.getPageCalls.slice(0, getPageCountBefore).filter((p) => p === 12).length,
    'Second extraction should reuse cached ps.plainText for distant page 12 without re-fetching page'
  );

  // Scroll throttling: second scroll event while raf pending is skipped
  env.elements.get('viewer-main').dispatchEvent('scroll');
  env.elements.get('viewer-main').dispatchEvent('scroll');
  if (rafCb) rafCb();

  // Drop non-PDF file should be ignored
  const titleBefore = ctrl.state.docTitle;
  env.win.dispatchEvent('drop', {
    dataTransfer: { files: [{ name: 'notes.txt', type: 'text/plain' }] }
  });
  assert.equal(ctrl.state.docTitle, titleBefore);

  // Trigger throwing cleanup/cancel/destroy/abort defensive catch blocks
  const ps1 = ctrl.state.pageStates.get(1);
  ps1.renderTask = {
    cancel() {
      throw new Error('cancel boom');
    }
  };
  ps1.page = {
    cleanup() {
      throw new Error('cleanup boom');
    }
  };
  ctrl.state.activeFetchController = {
    abort() {
      throw new Error('abort boom');
    }
  };
  ctrl.state.loadingTask = {
    destroy() {
      throw new Error('loadingTask destroy boom');
    }
  };
  ctrl.state.pdfDoc = {
    destroy() {
      throw new Error('pdfDoc destroy boom');
    }
  };
  // Also exercise safeLogAsyncError with a non-cancel error
  const renderErrDoc = createMockPdfDoc({ numPages: 1 });
  const origP1 = await renderErrDoc.getPage(1);
  origP1.render = () => ({ promise: Promise.reject(new Error('GPU error')), cancel() {} });
  ctrl.cleanupCurrentDoc(); // exercises all defensive catches cleanly without throwing
  assert.equal(ctrl.state.pdfDoc, null);

  // Render error path (non-RenderingCancelledException -> safeLogAsyncError logs)
  const ctrlErr = createViewer(env, renderErrDoc);
  await ctrlErr.openPdfFromData(makePdfBytes(), { title: 'RenderErr.pdf' });
  assert.equal(ctrlErr.state.numPages, 1);
});

test('S1-C [P2-22]: openPdfFromUrl stale loadToken races, outline/zoom/textLayer cancellation races, rotated tiny span, and fallback messages', async () => {
  const env = createTestEnv();

  // 1. openPdfFromUrl stale loadToken after fetch, after arrayBuffer, and in catch
  let resolveFetch1;
  let resolveBuf2;
  let rejectFetch3;
  let fetchCallIdx = 0;
  const raceUrlCtrl = createViewer(env, () => ({ promise: Promise.resolve(createMockPdfDoc({ numPages: 1 })), destroy() {} }), {
    fetch: () => {
      fetchCallIdx += 1;
      if (fetchCallIdx === 1) {
        return new Promise((r) => {
          resolveFetch1 = () => r({ ok: true, status: 200, headers: { get: () => 'application/pdf' }, arrayBuffer: async () => makePdfBytes().buffer });
        });
      }
      if (fetchCallIdx === 2) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => 'application/pdf' },
          arrayBuffer: () => new Promise((r) => { resolveBuf2 = () => r(makePdfBytes().buffer); })
        });
      }
      return new Promise((_r, rej) => { rejectFetch3 = rej; });
    }
  });

  const u1 = raceUrlCtrl.openPdfFromUrl('https://example.com/r1.pdf');
  raceUrlCtrl.cleanupCurrentDoc();
  resolveFetch1();
  await u1;
  assert.equal(raceUrlCtrl.state.pdfDoc, null);

  const u2 = raceUrlCtrl.openPdfFromUrl('https://example.com/r2.pdf');
  await new Promise((r) => setTimeout(r, 5));
  raceUrlCtrl.cleanupCurrentDoc();
  resolveBuf2();
  await u2;
  assert.equal(raceUrlCtrl.state.pdfDoc, null);

  const u3 = raceUrlCtrl.openPdfFromUrl('https://example.com/r3.pdf');
  raceUrlCtrl.cleanupCurrentDoc();
  rejectFetch3(new Error('late network error'));
  await u3;
  assert.equal(raceUrlCtrl.state.pdfDoc, null);

  // 2. Rotated tiny span (targetWidth <= 1 && Math.abs(angle) > 0.01), empty outline title, outline stale token, zoom on last page, and fallback messages
  let resolveOutline;
  const rotDoc = createMockPdfDoc({
    numPages: 1,
    pageSpecs: {
      1: {
        width: 600,
        height: 800,
        transform: [0, 1, 1, 0, 0, 0],
        items: [
          { str: 'X', transform: [12, 0, 0, 12, 100, 50], width: 0, height: 12, fontName: 'F1' }
        ]
      }
    }
  });
  rotDoc.getOutline = () => new Promise((r) => { resolveOutline = r; });

  const ctrl = createViewer(env, rotDoc, { pdfUtils: null });

  await ctrl.openPdfFromData(makePdfBytes(), { title: '', sourceUrl: 'https://example.com/single.pdf' });
  // Check rotated tiny span got rotate() transform
  const spans = ctrl.state.pageStates.get(1).textLayer.querySelectorAll('.cr-pdf-span');
  assert.ok(spans.some((s) => (s.style.transform || '').includes('rotate(')), 'Tiny rotated span must get rotate() transform');

  // Outline resolves with untitled item
  resolveOutline([{ title: '', dest: null }]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.elements.get('outline-list').children[0].textContent, '未命名章节');

  // applyZoom with invalid nextScale falls back to 1.25; on 1-page doc skips anchorPage+1
  await ctrl.applyZoom(NaN);
  assert.equal(ctrl.state.scale, 1.25);

  // scrollToPage with NaN clamps to 1
  ctrl.scrollToPage(NaN);
  assert.equal(ctrl.state.currentPage, 1);

  // openInNativeViewer with chromeApi succeeding (lastError === null) & pdfUtils === null
  env.chromeApi.runtime.lastError = null;
  ctrl.openInNativeViewer();
  assert.equal(env.replacedUrls.at(-1), 'https://example.com/single.pdf#cr-native-pdf');

  // showStatus with empty title and non-primary action
  ctrl.showStatus({ title: '', actions: [{ label: 'Close', primary: false, onClick() {} }] });
  assert.equal(env.elements.get('status-title').textContent, '');

  // openLocalFile with unnamed file and non-Error rejection (fallback message)
  await ctrl.openLocalFile({
    name: '',
    arrayBuffer: async () => {
      throw {};
    }
  });
  assert.ok(env.elements.get('status-desc').textContent.includes('无法读取所选文件'));

  // renderOutline & warmupNearbyTextLayers when pdfDoc is null
  ctrl.cleanupCurrentDoc();
  await ctrl.renderOutline();
  ctrl.warmupNearbyTextLayers(1);
  ctrl.scrollToPage(1); // !ps early return
});

test('R2-S1C [P2-6]: openPdfFromUrl streaming pre-allocates by content-length, falls back on overflow, and aborts immediately on oversize', async () => {
  const env = createTestEnv();
  const capturedPayloads = [];
  const mockDoc = createMockPdfDoc({ numPages: 1 });

  let currentResponse = null;
  let lastSignal = null;

  const ctrl = createViewer(
    env,
    (params) => {
      capturedPayloads.push(params.data);
      return { promise: Promise.resolve(mockDoc), destroy() {} };
    },
    {
      maxPdfBytes: 64,
      fetch: async (_url, init) => {
        lastSignal = init && init.signal;
        return currentResponse;
      }
    }
  );

  function makeStreamResponse({ contentLength, chunks, onCancel }) {
    let idx = 0;
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          const lower = String(name).toLowerCase();
          if (lower === 'content-length') return contentLength !== undefined ? String(contentLength) : null;
          if (lower === 'content-type') return 'application/pdf';
          return null;
        }
      },
      body: {
        getReader() {
          return {
            async read() {
              if (idx < chunks.length) {
                return { done: false, value: chunks[idx++] };
              }
              return { done: true, value: undefined };
            },
            async cancel() {
              if (onCancel) onCancel();
            },
            releaseLock() {}
          };
        }
      }
    };
  }

  const fullBytes = new Uint8Array(16);
  fullBytes.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
  for (let i = 8; i < 16; i += 1) fullBytes[i] = 0x30 + (i - 8);

  // 1. Pre-allocated fast path: exact content-length match
  currentResponse = makeStreamResponse({
    contentLength: 16,
    chunks: [fullBytes.slice(0, 6), fullBytes.slice(6, 16)]
  });
  await ctrl.openPdfFromUrl('https://example.com/prealloc-exact.pdf');
  assert.equal(capturedPayloads.length, 1);
  assert.deepEqual(Array.from(capturedPayloads[0]), Array.from(fullBytes));
  assert.equal(capturedPayloads[0].buffer.byteLength, 16);

  // 2. Pre-allocated fast path: actual bytes < content-length uses zero-copy subarray of pre-allocated buffer
  //    Also includes an empty chunk (byteLength === 0) and a DataView chunk
  currentResponse = makeStreamResponse({
    contentLength: 32,
    chunks: [new Uint8Array(0), fullBytes.slice(0, 5), new DataView(fullBytes.buffer, 5, 11)]
  });
  await ctrl.openPdfFromUrl('https://example.com/prealloc-shorter.pdf');
  assert.equal(capturedPayloads.length, 2);
  assert.deepEqual(Array.from(capturedPayloads[1]), Array.from(fullBytes));
  assert.equal(
    capturedPayloads[1].buffer.byteLength,
    32,
    'Expected pre-allocated Uint8Array(contentLength) fast path with zero-copy subarray'
  );

  // 3. Overflow fallback: actual bytes > estimated content-length (still <= maxPdfBytes)
  //    Also exercises throwing releaseLock() defensive catch
  currentResponse = makeStreamResponse({
    contentLength: 8,
    chunks: [fullBytes.slice(0, 5), fullBytes.slice(5, 11), fullBytes.slice(11, 16)]
  });
  const origGetReader3 = currentResponse.body.getReader;
  currentResponse.body.getReader = () => {
    const r = origGetReader3();
    r.releaseLock = () => {
      throw new Error('releaseLock boom');
    };
    return r;
  };
  await ctrl.openPdfFromUrl('https://example.com/prealloc-overflow.pdf');
  assert.equal(capturedPayloads.length, 3);
  assert.deepEqual(Array.from(capturedPayloads[2]), Array.from(fullBytes));
  assert.equal(capturedPayloads[2].byteLength, 16);

  // 4. Overflow on very first chunk (preallocOffset === 0 -> direct fallback to chunks)
  currentResponse = makeStreamResponse({
    contentLength: 4,
    chunks: [fullBytes.slice(0, 10), fullBytes.slice(10, 16)]
  });
  await ctrl.openPdfFromUrl('https://example.com/prealloc-overflow-first.pdf');
  assert.equal(capturedPayloads.length, 4);
  assert.deepEqual(Array.from(capturedPayloads[3]), Array.from(fullBytes));

  // 5. Immediate oversize abort during streaming (totalBytes > maxPdfBytes)
  let cancelCalled = false;
  currentResponse = makeStreamResponse({
    contentLength: 16,
    chunks: [fullBytes.slice(0, 8), new Uint8Array(60), new Uint8Array(10)],
    onCancel() {
      cancelCalled = true;
    }
  });
  await ctrl.openPdfFromUrl('https://example.com/prealloc-oversize.pdf');
  assert.equal(capturedPayloads.length, 4, 'Oversize stream must not invoke pdfjsLib.getDocument');
  assert.equal(cancelCalled, true, 'Oversize stream must cancel reader immediately');
  assert.equal(lastSignal && lastSignal.aborted, true, 'Oversize stream must abort fetch controller');
  assert.equal(env.elements.get('status-banner').hidden, false);
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 6. Oversize stream when reader has neither cancel nor releaseLock (defensive guards)
  currentResponse = {
    ok: true,
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'application/pdf' : null) },
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (!sent) {
              sent = true;
              return { done: false, value: new Uint8Array(70) };
            }
            return { done: true, value: undefined };
          }
        };
      }
    }
  };
  await ctrl.openPdfFromUrl('https://example.com/prealloc-oversize-minimal-reader.pdf');
  assert.equal(capturedPayloads.length, 4);
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));
});
