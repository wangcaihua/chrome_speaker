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
    'doc-title',
    'btn-toggle-outline',
    'btn-close-outline',
    'outline-sidebar',
    'outline-list',
    'btn-prev-page',
    'btn-next-page',
    'page-input',
    'page-count',
    'btn-zoom-out',
    'btn-zoom-in',
    'btn-fit-width',
    'zoom-label',
    'btn-read-page',
    'btn-summary-pdf',
    'btn-translate-pdf',
    'btn-open-local',
    'local-file-input',
    'btn-open-native',
    'viewer-main',
    'pdf-pages',
    'status-banner',
    'status-spinner',
    'status-title',
    'status-desc',
    'status-actions',
    'drop-overlay'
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
    Util: {
      transform: mulAffine
    },
    getDocument: getDocumentImpl
  };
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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(createMockPdfDoc()) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: slowFetch,
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    fetchTimeoutMs: 30,
    maxPdfBytes: 1024,
    autoInit: false
  });

  await ctrl.openPdfFromUrl('https://example.com/slow.pdf');
  assert.equal(aborted, true, 'Slow fetch must be aborted on timeout');
  assert.ok(env.elements.get('status-desc').textContent.includes('超时'));
  assert.ok(stopReadingCalls >= 1, 'cleanupCurrentDoc must stop active reading');

  // 2. Content-Length over maxPdfBytes
  const bigHeaderCtrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(createMockPdfDoc()) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (k) => (k.toLowerCase() === 'content-length' ? '5000' : 'application/pdf')
      },
      arrayBuffer: async () => makePdfBytes(100).buffer
    }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    maxPdfBytes: 1024,
    autoInit: false
  });

  await bigHeaderCtrl.openPdfFromUrl('https://example.com/huge.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 3. Actual body over maxPdfBytes (when Content-Length missing)
  const bigBodyCtrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(createMockPdfDoc()) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/pdf' },
      arrayBuffer: async () => makePdfBytes(2000).buffer
    }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    maxPdfBytes: 1024,
    autoInit: false
  });

  await bigBodyCtrl.openPdfFromUrl('https://example.com/huge-body.pdf');
  assert.ok(env.elements.get('status-desc').textContent.includes('体积过大'));

  // 4. Stale loadToken destroys late-arriving pdfDoc
  const staleDoc = createMockPdfDoc({ numPages: 2 });
  const freshDoc = createMockPdfDoc({ numPages: 4 });
  let resolveStale;
  let callCount = 0;
  const raceCtrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => {
      callCount += 1;
      if (callCount === 1) {
        return {
          promise: new Promise((r) => {
            resolveStale = r;
          }),
          destroy() {}
        };
      }
      return { promise: Promise.resolve(freshDoc), destroy() {} };
    }),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => makePdfBytes().buffer }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false
  });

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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(createMockPdfDoc()) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async (url, opts) => {
      fetchCalls.push({ url, credentials: opts.credentials });
      if (url.startsWith('file://')) {
        throw new Error('File access denied');
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        arrayBuffer: async () => Buffer.from('<html><body>Login required</body></html>').buffer
      };
    },
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false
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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false
  });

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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    maxCachedCanvases: 3,
    autoInit: true
  });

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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false
  });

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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: false
  });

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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({ ok: true }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    autoInit: true
  });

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
  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: null,
    pdfjsLib: createMockPdfjsLib(() => ({ promise: Promise.resolve(mockDoc) })),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/pdf' : '128') },
      arrayBuffer: async () => makePdfBytes(64).buffer
    }),
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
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

  const ctrl = createPdfViewerController({
    window: env.win,
    document: env.doc,
    chrome: env.chromeApi,
    pdfjsLib: createMockPdfjsLib(() => {
      if (rejectGetDoc) {
        return { promise: Promise.reject(new Error('Invalid PDF structure')), destroy() {} };
      }
      return { promise: Promise.resolve(scannedDoc), destroy() {} };
    }),
    pdfUtils,
    pdfLayout,
    defaults,
    fetch: async () => {
      if (fetchMode === '404') {
        return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => null } };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/pdf' },
        arrayBuffer: async () => new ArrayBuffer(0)
      };
    },
    IntersectionObserver: env.IntersectionObserver,
    requestAnimationFrame: (fn) => fn(),
    maxPdfBytes: 256,
    autoInit: false
  });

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

