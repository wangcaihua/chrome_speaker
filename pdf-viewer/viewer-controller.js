(function (globalScope) {
  const MIN_SCALE = 0.5;
  const MAX_SCALE = 3.0;
  const ZOOM_STEP = 0.15;
  const DEFAULT_BASE_WIDTH = 612;
  const DEFAULT_BASE_HEIGHT = 792;
  const DEFAULT_FETCH_TIMEOUT_MS = 30000;
  const DEFAULT_MAX_PDF_BYTES = 100 * 1024 * 1024;
  const DEFAULT_MAX_CACHED_CANVASES = 10;

  function isPdfMagicHeader(bytes) {
    return (
      Boolean(bytes) &&
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  function safeCancelRenderTask(task) {
    if (task && typeof task.cancel === 'function') {
      try {
        task.cancel();
      } catch {
        // ignore cancel error
      }
    }
  }

  function safeLogAsyncError(err) {
    if (err && err.name === 'RenderingCancelledException') return;
    console.debug('[ChromeReader PDF] Async action error:', err);
  }

  function createPdfViewerController(deps = {}) {
    const win = deps.window || (typeof window !== 'undefined' ? window : globalScope);
    const doc = deps.document || win.document;
    const chromeApi = deps.chrome !== undefined ? deps.chrome : typeof chrome !== 'undefined' ? chrome : null;
    const pdfjsLib = deps.pdfjsLib;
    const pdfUtils = deps.pdfUtils !== undefined ? deps.pdfUtils : win.ChromeReaderPdfUtils || null;
    const pdfLayout = deps.pdfLayout !== undefined ? deps.pdfLayout : win.ChromeReaderPdfLayout || null;
    const defaults = deps.defaults !== undefined ? deps.defaults : win.ChromeReaderDefaults || {};
    const MSG = defaults.MSG || {};
    const fetchImpl =
      deps.fetch ||
      (typeof win.fetch === 'function' ? win.fetch.bind(win) : globalScope.fetch);
    const IntersectionObserverCtor =
      deps.IntersectionObserver !== undefined ? deps.IntersectionObserver : win.IntersectionObserver;
    const raf =
      deps.requestAnimationFrame ||
      (typeof win.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame.bind(win)
        : (fn) => setTimeout(fn, 0));
    const fetchTimeoutMs =
      typeof deps.fetchTimeoutMs === 'number' && deps.fetchTimeoutMs > 0
        ? deps.fetchTimeoutMs
        : DEFAULT_FETCH_TIMEOUT_MS;
    const maxPdfBytes =
      typeof deps.maxPdfBytes === 'number' && deps.maxPdfBytes > 0
        ? deps.maxPdfBytes
        : DEFAULT_MAX_PDF_BYTES;
    const maxCachedCanvases =
      typeof deps.maxCachedCanvases === 'number' && deps.maxCachedCanvases > 0
        ? deps.maxCachedCanvases
        : DEFAULT_MAX_CACHED_CANVASES;
    const autoInit = deps.autoInit !== false;

    function getExtUrl(relPath) {
      if (chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getURL === 'function') {
        return chromeApi.runtime.getURL(relPath);
      }
      return `../${relPath}`;
    }

    if (pdfjsLib && pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = getExtUrl('vendor/pdfjs/pdf.worker.min.mjs');
    }

    const dom = {
      docTitle: doc.getElementById('doc-title'),
      btnToggleOutline: doc.getElementById('btn-toggle-outline'),
      btnCloseOutline: doc.getElementById('btn-close-outline'),
      outlineSidebar: doc.getElementById('outline-sidebar'),
      outlineList: doc.getElementById('outline-list'),
      btnPrevPage: doc.getElementById('btn-prev-page'),
      btnNextPage: doc.getElementById('btn-next-page'),
      pageInput: doc.getElementById('page-input'),
      pageCount: doc.getElementById('page-count'),
      btnZoomOut: doc.getElementById('btn-zoom-out'),
      btnZoomIn: doc.getElementById('btn-zoom-in'),
      btnFitWidth: doc.getElementById('btn-fit-width'),
      zoomLabel: doc.getElementById('zoom-label'),
      btnReadPage: doc.getElementById('btn-read-page'),
      btnSummaryPdf: doc.getElementById('btn-summary-pdf'),
      btnTranslatePdf: doc.getElementById('btn-translate-pdf'),
      btnOpenLocal: doc.getElementById('btn-open-local'),
      localFileInput: doc.getElementById('local-file-input'),
      btnOpenNative: doc.getElementById('btn-open-native'),
      viewerMain: doc.getElementById('viewer-main'),
      pdfPages: doc.getElementById('pdf-pages'),
      statusBanner: doc.getElementById('status-banner'),
      statusSpinner: doc.getElementById('status-spinner'),
      statusTitle: doc.getElementById('status-title'),
      statusDesc: doc.getElementById('status-desc'),
      statusActions: doc.getElementById('status-actions'),
      dropOverlay: doc.getElementById('drop-overlay')
    };

    const state = {
      sourceUrl: '',
      docTitle: 'Chrome Reader PDF',
      pdfDoc: null,
      numPages: 0,
      currentPage: 1,
      scale: 1.25,
      renderEpoch: 0,
      loadToken: 0,
      activeFetchController: null,
      loadingTask: null,
      pageStates: new Map(),
      renderedCanvasPages: new Set(),
      fullTextCache: null,
      fullTextPromise: null,
      observer: null
    };

    let measureCanvasCtx = null;
    let measureCtxChecked = false;
    let lastMeasureFont = '';

    function measureTextWidth(text, fontSize, fontFamily) {
      if (!measureCtxChecked) {
        const c = doc.createElement('canvas');
        measureCanvasCtx = c && typeof c.getContext === 'function' ? c.getContext('2d') : null;
        measureCtxChecked = true;
      }
      if (!measureCanvasCtx) return 0;
      const font = `${fontSize}px ${fontFamily || 'sans-serif'}`;
      if (font !== lastMeasureFont) {
        measureCanvasCtx.font = font;
        lastMeasureFont = font;
      }
      return measureCanvasCtx.measureText(text).width;
    }

    function showStatus({ title, desc = '', loading = false, actions = [] }) {
      dom.statusTitle.textContent = title || '';
      dom.statusDesc.textContent = desc || '';
      dom.statusSpinner.hidden = !loading;
      dom.statusActions.innerHTML = '';
      for (const act of actions) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `tb-btn ${act.primary ? 'primary-btn' : ''}`;
        btn.textContent = act.label;
        btn.addEventListener('click', act.onClick);
        dom.statusActions.appendChild(btn);
      }
      dom.statusBanner.hidden = false;
    }

    function hideStatus() {
      dom.statusBanner.hidden = true;
    }

    function buildPdfErrorActions(sourceUrl = state.sourceUrl) {
      const actions = [
        {
          label: '📂 选择本地 PDF 文件',
          primary: true,
          onClick: () => dom.localFileInput.click()
        }
      ];
      if (sourceUrl) {
        actions.push({
          label: '↗ 用原生查看器打开',
          onClick: openInNativeViewer
        });
      }
      return actions;
    }

    function setDocumentTitle(title) {
      const clean = (title || 'Chrome Reader PDF').trim();
      state.docTitle = clean;
      dom.docTitle.textContent = clean;
      dom.docTitle.title = clean;
      doc.title = `${clean} - Chrome Reader`;
    }

    function updateToolbarState() {
      const hasDoc = Boolean(state.pdfDoc && state.numPages > 0);
      dom.pageCount.textContent = String(state.numPages);
      dom.pageInput.max = String(Math.max(1, state.numPages));
      dom.pageInput.value = String(state.currentPage);
      dom.pageInput.disabled = !hasDoc;
      dom.btnPrevPage.disabled = !hasDoc || state.currentPage <= 1;
      dom.btnNextPage.disabled = !hasDoc || state.currentPage >= state.numPages;
      dom.btnReadPage.disabled = !hasDoc;
      dom.btnSummaryPdf.disabled = !hasDoc;
      dom.btnTranslatePdf.disabled = !hasDoc;
      const pct = Number.isFinite(state.scale) ? Math.round(state.scale * 100) : 100;
      dom.zoomLabel.textContent = `${pct}%`;
      dom.btnOpenNative.style.display = state.sourceUrl ? 'inline-flex' : 'none';
    }

    function setCurrentPage(pageNum, { warmup = true } = {}) {
      if (pageNum === state.currentPage) return;
      state.currentPage = pageNum;
      updateToolbarState();
      if (warmup && state.pdfDoc) {
        warmupNearbyTextLayers(pageNum, state.renderEpoch);
      }
    }

    function evictDistantCanvases() {
      while (state.renderedCanvasPages.size > maxCachedCanvases) {
        let victim = null;
        let maxDist = -1;
        for (const p of state.renderedCanvasPages) {
          const dist = Math.abs(p - state.currentPage);
          if (dist > maxDist) {
            maxDist = dist;
            victim = p;
          }
        }
        if (victim === null) break;
        state.renderedCanvasPages.delete(victim);
        const ps = state.pageStates.get(victim);
        if (ps) {
          safeCancelRenderTask(ps.renderTask);
          ps.renderTask = null;
          ps.canvas.width = 0;
          ps.canvas.height = 0;
          ps.renderedScale = 0;
          ps.textContent = null;
          if (ps.page && typeof ps.page.cleanup === 'function') {
            try {
              ps.page.cleanup();
            } catch {
              // ignore cleanup error
            }
          }
        }
      }
    }

    function cleanupCurrentDoc() {
      state.loadToken += 1;
      state.renderEpoch += 1;

      if (state.activeFetchController) {
        try {
          state.activeFetchController.abort();
        } catch {
          // ignore abort error
        }
        state.activeFetchController = null;
      }

      if (state.loadingTask) {
        try {
          if (typeof state.loadingTask.destroy === 'function') {
            Promise.resolve(state.loadingTask.destroy()).catch(() => {});
          }
        } catch {
          // ignore destroy error
        }
        state.loadingTask = null;
      }

      if (win.__chromeReaderController && typeof win.__chromeReaderController.stopReading === 'function') {
        try {
          win.__chromeReaderController.stopReading();
        } catch {
          // ignore stopReading error
        }
      }

      if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
      }

      for (const ps of state.pageStates.values()) {
        safeCancelRenderTask(ps.renderTask);
        ps.renderTask = null;
        ps.renderPromise = null;
        ps.renderingScale = 0;
        ps.canvas.width = 0;
        ps.canvas.height = 0;
        ps.renderedScale = 0;
        if (ps.page && typeof ps.page.cleanup === 'function') {
          try {
            ps.page.cleanup();
          } catch {
            // ignore cleanup error
          }
        }
      }

      state.pageStates.clear();
      state.renderedCanvasPages.clear();
      state.fullTextCache = null;
      state.fullTextPromise = null;
      dom.pdfPages.innerHTML = '';
      dom.outlineList.innerHTML = '';
      dom.outlineSidebar.hidden = true;
      dom.btnToggleOutline.disabled = true;

      if (state.pdfDoc) {
        try {
          state.pdfDoc.destroy();
        } catch {
          // ignore destroy error
        }
        state.pdfDoc = null;
      }
      state.numPages = 0;
      state.currentPage = 1;
      updateToolbarState();
    }

    function createPageShell(pageNum, width, height, baseWidth, baseHeight, parentNode) {
      const container = doc.createElement('section');
      container.className = 'cr-pdf-page';
      container.dataset.pageNumber = String(pageNum);
      container.style.width = `${Math.round(width)}px`;
      container.style.height = `${Math.round(height)}px`;

      const canvas = doc.createElement('canvas');
      canvas.className = 'cr-pdf-canvas';
      canvas.setAttribute('aria-hidden', 'true');

      const textLayer = doc.createElement('div');
      textLayer.className = 'cr-pdf-text-layer';
      textLayer.dataset.pageNumber = String(pageNum);

      const badge = doc.createElement('div');
      badge.className = 'cr-pdf-page-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = `第 ${pageNum} / ${state.numPages} 页`;

      container.appendChild(canvas);
      container.appendChild(textLayer);
      container.appendChild(badge);
      (parentNode || dom.pdfPages).appendChild(container);

      const ps = {
        pageNum,
        container,
        canvas,
        textLayer,
        badge,
        baseWidth: baseWidth > 0 ? baseWidth : DEFAULT_BASE_WIDTH,
        baseHeight: baseHeight > 0 ? baseHeight : DEFAULT_BASE_HEIGHT,
        renderedScale: 0,
        textScale: 0,
        renderingScale: 0,
        renderingEpoch: 0,
        renderPromise: null,
        renderTask: null,
        page: null,
        textContent: null,
        layoutResult: null
      };
      state.pageStates.set(pageNum, ps);
      return ps;
    }

    async function getPageTextContentCached(pageNum, existingPage = null) {
      if (!state.pdfDoc) return null;
      const ps = state.pageStates.get(pageNum);
      if (ps && ps.textContent) return ps.textContent;
      const page = existingPage || (await state.pdfDoc.getPage(pageNum));
      const content = await page.getTextContent({ includeMarkedContent: false });
      if (ps && state.pageStates.get(pageNum) === ps) {
        ps.textContent = content;
      }
      return content;
    }

    function buildTextLayerDom(ps, page, viewport, textContent) {
      const baseViewport = page.getViewport({ scale: 1 });
      let layout = ps.layoutResult;
      if (!layout) {
        layout = pdfLayout.layoutPageText(textContent.items, {
          pageWidth: baseViewport.width,
          pageHeight: baseViewport.height,
          viewportTransform: baseViewport.transform
        });
        ps.layoutResult = layout;
      }

      const frag = doc.createDocumentFragment();
      const styles = textContent.styles || {};

      for (const para of layout.paragraphs) {
        const pEl = doc.createElement('p');
        pEl.className = 'cr-pdf-para';
        if (para.isChrome) pEl.dataset.crPdfChrome = 'true';
        if (para.isHeading) pEl.dataset.crPdfHeading = 'true';

        for (let li = 0; li < para.lines.length; li += 1) {
          const line = para.lines[li];
          for (let ii = 0; ii < line.items.length; ii += 1) {
            const item = line.items[ii];
            if (!item.str) continue;

            const span = doc.createElement('span');
            span.className = 'cr-pdf-span';

            let displayStr = item.str;
            if (ii < line.items.length - 1) {
              const nextItem = line.items[ii + 1];
              const gap = nextItem.left - item.right;
              const avgFont = (item.fontSize + nextItem.fontSize) / 2;
              if (pdfLayout.shouldInsertWordSpace(displayStr, nextItem.str, gap, avgFont)) {
                displayStr += ' ';
              }
            } else if (li < para.lines.length - 1) {
              const nextLine = para.lines[li + 1];
              const nextFirstStr = nextLine && nextLine.items && nextLine.items[0] ? nextLine.items[0].str : '';
              if (pdfLayout.shouldInsertLineJoinSpace(displayStr, nextFirstStr)) {
                displayStr += ' ';
              }
            }
            span.textContent = displayStr;

            const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
            const fontHeight = Math.max(4, Math.hypot(tx[2], tx[3]) || item.fontSize * viewport.scale);
            const angle = Math.atan2(tx[1], tx[0]);
            const fontStyle = styles[item.fontName];
            const fontFamily = (fontStyle && fontStyle.fontFamily) || 'sans-serif';

            span.style.left = `${tx[4].toFixed(2)}px`;
            span.style.top = `${(tx[5] - fontHeight * 0.85).toFixed(2)}px`;
            span.style.fontSize = `${fontHeight.toFixed(2)}px`;
            span.style.fontFamily = fontFamily;

            const targetWidth = item.width * viewport.scale;
            if (targetWidth > 1 && item.str.trim().length > 0) {
              const naturalWidth = measureTextWidth(item.str, fontHeight, fontFamily);
              if (naturalWidth > 0) {
                const scaleX = Math.max(0.4, Math.min(2.5, targetWidth / naturalWidth));
                if (Math.abs(angle) > 0.01) {
                  span.style.transform = `rotate(${angle.toFixed(4)}rad) scaleX(${scaleX.toFixed(3)})`;
                } else if (Math.abs(scaleX - 1) > 0.02) {
                  span.style.transform = `scaleX(${scaleX.toFixed(3)})`;
                }
              }
            } else if (Math.abs(angle) > 0.01) {
              span.style.transform = `rotate(${angle.toFixed(4)}rad)`;
            }

            pEl.appendChild(span);
          }
        }

        if (pEl.childNodes.length > 0) {
          frag.appendChild(pEl);
        }
      }

      ps.textLayer.innerHTML = '';
      ps.textLayer.appendChild(frag);
      ps.textScale = viewport.scale;
    }

    async function ensurePageTextLayer(pageNum) {
      if (!state.pdfDoc) return;
      const ps = state.pageStates.get(pageNum);
      if (!ps || ps.textScale === state.scale) return;
      const epoch = state.renderEpoch;
      const page = await state.pdfDoc.getPage(pageNum);
      if (epoch !== state.renderEpoch || !state.pdfDoc) return;
      ps.page = page;
      const baseVp = page.getViewport({ scale: 1 });
      if (baseVp.width > 0 && baseVp.height > 0) {
        ps.baseWidth = baseVp.width;
        ps.baseHeight = baseVp.height;
      }
      const viewport = page.getViewport({ scale: state.scale });
      ps.container.style.width = `${Math.round(viewport.width)}px`;
      ps.container.style.height = `${Math.round(viewport.height)}px`;
      const textContent = await getPageTextContentCached(pageNum, page);
      if (epoch !== state.renderEpoch || !state.pdfDoc || !textContent) return;
      buildTextLayerDom(ps, page, viewport, textContent);
    }

    function warmupNearbyTextLayers(centerPage, epoch = state.renderEpoch) {
      if (!state.pdfDoc || !state.numPages) return;
      const start = Math.max(1, centerPage + 1);
      const end = Math.min(state.numPages, centerPage + 3);
      for (let p = start; p <= end; p += 1) {
        if (epoch !== state.renderEpoch || !state.pdfDoc) return;
        const ps = state.pageStates.get(p);
        if (ps && ps.textScale !== state.scale) {
          ensurePageTextLayer(p).catch(safeLogAsyncError);
        }
      }
    }

    function renderPageCanvasAndText(pageNum) {
      if (!state.pdfDoc) return Promise.resolve();
      const ps = state.pageStates.get(pageNum);
      if (!ps) return Promise.resolve();
      const epoch = state.renderEpoch;
      const targetScale = state.scale;

      if (ps.renderedScale === targetScale && ps.textScale === targetScale) {
        return Promise.resolve();
      }

      if (ps.renderPromise && ps.renderingScale === targetScale && ps.renderingEpoch === epoch) {
        return ps.renderPromise;
      }

      const run = (async () => {
        const page = await state.pdfDoc.getPage(pageNum);
        if (epoch !== state.renderEpoch || !state.pdfDoc) return;

        ps.page = page;
        const baseVp = page.getViewport({ scale: 1 });
        if (baseVp.width > 0 && baseVp.height > 0) {
          ps.baseWidth = baseVp.width;
          ps.baseHeight = baseVp.height;
        }
        const viewport = page.getViewport({ scale: targetScale });
        ps.container.style.width = `${Math.round(viewport.width)}px`;
        ps.container.style.height = `${Math.round(viewport.height)}px`;

        if (ps.renderedScale !== targetScale) {
          if (ps.renderTask) {
            const oldTask = ps.renderTask;
            safeCancelRenderTask(oldTask);
            await Promise.resolve(oldTask.promise).catch(() => {});
            if (epoch !== state.renderEpoch || !state.pdfDoc) return;
          }

          const dpr = Math.min(win.devicePixelRatio || 1, 2.5);
          ps.canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
          ps.canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
          const ctx = ps.canvas.getContext('2d', { alpha: false });
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const task = page.render({ canvasContext: ctx, viewport });
            ps.renderTask = task;
            try {
              await task.promise;
              if (epoch === state.renderEpoch && state.pdfDoc) {
                ps.renderedScale = targetScale;
                state.renderedCanvasPages.add(pageNum);
                evictDistantCanvases();
              }
            } catch (err) {
              safeLogAsyncError(err);
            } finally {
              if (ps.renderTask === task) ps.renderTask = null;
            }
          }
        }

        if (epoch !== state.renderEpoch || !state.pdfDoc) return;
        if (ps.textScale !== targetScale) {
          const textContent = await getPageTextContentCached(pageNum, page);
          if (epoch !== state.renderEpoch || !state.pdfDoc || !textContent) return;
          buildTextLayerDom(ps, page, viewport, textContent);
        }
      })().finally(() => {
        if (ps.renderPromise === run) {
          ps.renderPromise = null;
          ps.renderingScale = 0;
          ps.renderingEpoch = 0;
        }
      });

      ps.renderPromise = run;
      ps.renderingScale = targetScale;
      ps.renderingEpoch = epoch;
      return run;
    }

    function setupIntersectionObserver() {
      if (state.observer) state.observer.disconnect();
      if (typeof IntersectionObserverCtor !== 'function') return;
      state.observer = new IntersectionObserverCtor(
        (entries) => {
          let topVisiblePage = null;
          let bestRatio = -1;
          for (const entry of entries) {
            const pageNum = Number(entry.target.dataset.pageNumber);
            if (!pageNum) continue;
            if (entry.isIntersecting) {
              renderPageCanvasAndText(pageNum).catch(safeLogAsyncError);
              if (entry.intersectionRatio > bestRatio) {
                bestRatio = entry.intersectionRatio;
                topVisiblePage = pageNum;
              }
            }
          }
          if (topVisiblePage !== null) {
            setCurrentPage(topVisiblePage);
          }
        },
        {
          root: dom.viewerMain,
          rootMargin: '700px 0px',
          threshold: [0.05, 0.25, 0.5]
        }
      );

      for (const ps of state.pageStates.values()) {
        state.observer.observe(ps.container);
      }
    }

    async function renderOutline() {
      if (!state.pdfDoc) return;
      const targetDoc = state.pdfDoc;
      const token = state.loadToken;
      try {
        const outline = await targetDoc.getOutline();
        if (token !== state.loadToken || state.pdfDoc !== targetDoc) return;
        if (!Array.isArray(outline) || outline.length === 0) {
          dom.btnToggleOutline.disabled = true;
          dom.outlineSidebar.hidden = true;
          return;
        }

        const frag = doc.createDocumentFragment();
        const walk = (items, depth) => {
          for (const item of items) {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'outline-item';
            btn.style.paddingLeft = `${8 + Math.min(depth, 4) * 14}px`;
            btn.textContent = item.title || '未命名章节';
            btn.title = item.title || '';
            btn.addEventListener('click', () => {
              (async () => {
                if (!state.pdfDoc) return;
                let dest = item.dest;
                if (typeof dest === 'string') {
                  dest = await state.pdfDoc.getDestination(dest);
                }
                if (Array.isArray(dest) && dest[0] && state.pdfDoc) {
                  const pageIdx = await state.pdfDoc.getPageIndex(dest[0]);
                  scrollToPage(pageIdx + 1);
                }
              })().catch(safeLogAsyncError);
            });
            frag.appendChild(btn);
            if (Array.isArray(item.items) && item.items.length > 0) {
              walk(item.items, depth + 1);
            }
          }
        };

        walk(outline, 0);
        dom.outlineList.innerHTML = '';
        dom.outlineList.appendChild(frag);
        dom.btnToggleOutline.disabled = false;
      } catch {
        dom.btnToggleOutline.disabled = true;
      }
    }

    function scrollToPage(pageNum) {
      const parsed = Math.trunc(Number(pageNum));
      const clamped = Math.max(1, Math.min(state.numPages || 1, Number.isFinite(parsed) ? parsed : 1));
      dom.pageInput.value = String(clamped);
      const ps = state.pageStates.get(clamped);
      if (!ps) return;
      state.currentPage = clamped;
      updateToolbarState();
      ps.container.scrollIntoView({ behavior: 'smooth', block: 'start' });
      renderPageCanvasAndText(clamped).catch(safeLogAsyncError);
      warmupNearbyTextLayers(clamped, state.renderEpoch);
    }

    function updateCurrentPageOnScroll() {
      if (!state.numPages) return;
      const mainRect = dom.viewerMain.getBoundingClientRect();
      const focusY = mainRect.top + mainRect.height * 0.35;

      let lo = 1;
      let hi = state.numPages;
      let found = null;

      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const ps = state.pageStates.get(mid);
        if (!ps) break;
        const r = ps.container.getBoundingClientRect();
        if (r.top <= focusY && r.bottom >= focusY) {
          found = mid;
          break;
        }
        if (r.bottom < focusY) {
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      let closestPage = found;
      if (closestPage === null) {
        const candidates = [];
        if (hi >= 1 && hi <= state.numPages) candidates.push(hi);
        if (lo >= 1 && lo <= state.numPages) candidates.push(lo);
        let minDist = Infinity;
        closestPage = state.currentPage;
        for (const p of candidates) {
          const ps = state.pageStates.get(p);
          if (!ps) continue;
          const r = ps.container.getBoundingClientRect();
          const dist = Math.min(Math.abs(r.top - focusY), Math.abs(r.bottom - focusY));
          if (dist < minDist) {
            minDist = dist;
            closestPage = p;
          }
        }
      }

      setCurrentPage(closestPage);
    }

    async function applyZoom(nextScale) {
      const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number(nextScale) || 1.25));
      if (Math.abs(clamped - state.scale) < 0.01) return;
      const anchorPage = state.currentPage;
      state.scale = clamped;
      state.renderEpoch += 1;
      const epoch = state.renderEpoch;
      updateToolbarState();

      for (const ps of state.pageStates.values()) {
        safeCancelRenderTask(ps.renderTask);
        ps.renderPromise = null;
        ps.renderingScale = 0;
        ps.renderingEpoch = 0;
      }

      if (!state.pdfDoc) return;
      const firstPage = await state.pdfDoc.getPage(1);
      if (epoch !== state.renderEpoch || !state.pdfDoc) return;
      const firstBaseVp = firstPage.getViewport({ scale: 1 });
      const fallbackW = firstBaseVp.width > 0 ? firstBaseVp.width : DEFAULT_BASE_WIDTH;
      const fallbackH = firstBaseVp.height > 0 ? firstBaseVp.height : DEFAULT_BASE_HEIGHT;

      for (const ps of state.pageStates.values()) {
        ps.renderedScale = 0;
        ps.textScale = 0;
        const bw = ps.baseWidth > 0 ? ps.baseWidth : fallbackW;
        const bh = ps.baseHeight > 0 ? ps.baseHeight : fallbackH;
        ps.container.style.width = `${Math.round(bw * state.scale)}px`;
        ps.container.style.height = `${Math.round(bh * state.scale)}px`;
      }
      state.renderedCanvasPages.clear();

      const targetPs = state.pageStates.get(anchorPage);
      if (targetPs) {
        targetPs.container.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
      await renderPageCanvasAndText(anchorPage);
      if (epoch !== state.renderEpoch || !state.pdfDoc) return;
      if (anchorPage + 1 <= state.numPages) {
        renderPageCanvasAndText(anchorPage + 1).catch(safeLogAsyncError);
      }
      warmupNearbyTextLayers(anchorPage, epoch);
    }

    async function fitToWidth() {
      if (!state.pdfDoc) return;
      const epoch = state.renderEpoch;
      const page = await state.pdfDoc.getPage(state.currentPage || 1);
      if (epoch !== state.renderEpoch || !state.pdfDoc) return;
      const vp1 = page.getViewport({ scale: 1 });
      const safeWidth = vp1.width > 0 ? vp1.width : DEFAULT_BASE_WIDTH;
      const availWidth = Math.max(320, dom.viewerMain.clientWidth - 48);
      const ideal = Math.max(MIN_SCALE, Math.min(MAX_SCALE, availWidth / safeWidth));
      await applyZoom(ideal);
    }

    function extractFullPdfTextAsync() {
      if (!state.pdfDoc) return Promise.resolve(null);
      if (state.fullTextCache) return Promise.resolve(state.fullTextCache);
      if (state.fullTextPromise) return state.fullTextPromise;

      const targetDoc = state.pdfDoc;
      const token = state.loadToken;
      const totalPages = state.numPages;
      const docTitle = state.docTitle;

      const promise = (async () => {
        const pageTexts = [];
        for (let p = 1; p <= totalPages; p += 1) {
          if (token !== state.loadToken || state.pdfDoc !== targetDoc) return null;
          const ps = state.pageStates.get(p);
          let layout = ps && ps.layoutResult ? ps.layoutResult : null;
          if (!layout) {
            const page = await targetDoc.getPage(p);
            if (token !== state.loadToken || state.pdfDoc !== targetDoc) return null;
            const vp = page.getViewport({ scale: 1 });
            const content = await page.getTextContent({ includeMarkedContent: false });
            if (token !== state.loadToken || state.pdfDoc !== targetDoc) return null;
            layout = pdfLayout.layoutPageText(content.items, {
              pageWidth: vp.width,
              pageHeight: vp.height,
              viewportTransform: vp.transform
            });
            if (ps && state.pageStates.get(p) === ps) {
              ps.layoutResult = layout;
            }
            if (!state.renderedCanvasPages.has(p) && typeof page.cleanup === 'function') {
              try {
                page.cleanup();
              } catch {
                // ignore cleanup error
              }
            }
          }
          if (layout && layout.plainText && layout.plainText.trim()) {
            pageTexts.push(layout.plainText.trim());
          }
        }
        if (token !== state.loadToken || state.pdfDoc !== targetDoc) return null;
        const combined = pageTexts.join('\n\n').trim();
        const result = {
          title: docTitle,
          text: combined,
          pageCount: totalPages
        };
        state.fullTextCache = result;
        return result;
      })().finally(() => {
        if (state.fullTextPromise === promise) {
          state.fullTextPromise = null;
        }
      });

      state.fullTextPromise = promise;
      return promise;
    }

    win.__CR_EXTRACT_PAGE_TEXT_ASYNC__ = async () => {
      const res = await extractFullPdfTextAsync();
      if (!res || !res.text || res.text.length < 10) {
        return {
          title: state.docTitle,
          text: '',
          emptyReason: '该 PDF 可能是纯图片扫描件，未检测到可选中的文本层'
        };
      }
      return res;
    };

    async function startReadingFromCurrentPage() {
      if (!state.pdfDoc) return;
      const pageNum = state.currentPage || 1;
      await ensurePageTextLayer(pageNum);
      if (pageNum + 1 <= state.numPages) {
        ensurePageTextLayer(pageNum + 1).catch(safeLogAsyncError);
      }

      const ps = state.pageStates.get(pageNum);
      if (!ps) return;

      const bodyParas = Array.from(ps.textLayer.querySelectorAll('.cr-pdf-para')).filter(
        (p) => p.dataset.crPdfChrome !== 'true' && (p.textContent || '').trim().length > 0
      );

      if (bodyParas.length === 0) {
        showStatus({
          title: '当前页未检测到可读文字',
          desc: '该页面可能是纯图片、图表或扫描页，请翻到正文页再试。',
          loading: false,
          actions: [{ label: '知道了', primary: true, onClick: hideStatus }]
        });
        return;
      }

      const range = doc.createRange();
      range.setStartBefore(bodyParas[0]);
      range.setEndAfter(bodyParas[bodyParas.length - 1]);
      const sel = win.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);

      const ctrl = win.__chromeReaderController;
      if (ctrl && typeof ctrl.startReadingCurrentSelection === 'function') {
        ctrl.startReadingCurrentSelection({ clearNativeSelection: true });
      }
    }

    async function openPdfFromData(data, { title, sourceUrl = '' }) {
      cleanupCurrentDoc();
      const token = state.loadToken;
      state.sourceUrl = sourceUrl;
      setDocumentTitle(title);
      showStatus({
        title: '正在解析 PDF 文档...',
        desc: title,
        loading: true
      });

      let pdfDoc = null;
      try {
        if (data && data.byteLength > maxPdfBytes) {
          throw new Error(
            `PDF 文件体积过大（超过 ${Math.max(1, Math.round(maxPdfBytes / (1024 * 1024)))}MB），请改用 Chrome 原生查看器打开`
          );
        }

        const loadingTask = pdfjsLib.getDocument({
          data,
          cMapUrl: getExtUrl('vendor/pdfjs/cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: getExtUrl('vendor/pdfjs/standard_fonts/'),
          useSystemFonts: true
        });
        state.loadingTask = loadingTask;
        pdfDoc = await loadingTask.promise;
        if (state.loadingTask === loadingTask) {
          state.loadingTask = null;
        }
        if (token !== state.loadToken) {
          try {
            pdfDoc.destroy();
          } catch {
            // ignore
          }
          return;
        }

        state.pdfDoc = pdfDoc;
        state.numPages = pdfDoc.numPages;
        state.currentPage = 1;

        try {
          const meta = await pdfDoc.getMetadata();
          if (token !== state.loadToken) {
            try {
              pdfDoc.destroy();
            } catch {
              // ignore
            }
            return;
          }
          const metaTitle = meta && meta.info && meta.info.Title && String(meta.info.Title).trim();
          if (metaTitle && metaTitle.length >= 2 && metaTitle.length <= 140) {
            setDocumentTitle(metaTitle);
          }
        } catch {
          // keep inferred title
        }

        const firstPage = await pdfDoc.getPage(1);
        if (token !== state.loadToken) {
          try {
            pdfDoc.destroy();
          } catch {
            // ignore
          }
          return;
        }

        const baseVp = firstPage.getViewport({ scale: 1 });
        const safeBaseW = baseVp.width > 0 ? baseVp.width : DEFAULT_BASE_WIDTH;
        const safeBaseH = baseVp.height > 0 ? baseVp.height : DEFAULT_BASE_HEIGHT;
        const availWidth = Math.max(360, dom.viewerMain.clientWidth - 64);
        state.scale = Math.max(0.85, Math.min(1.6, Math.min(availWidth / safeBaseW, 1.35)));
        const firstW = safeBaseW * state.scale;
        const firstH = safeBaseH * state.scale;

        const shellsFrag = doc.createDocumentFragment();
        for (let p = 1; p <= state.numPages; p += 1) {
          createPageShell(p, firstW, firstH, safeBaseW, safeBaseH, shellsFrag);
        }
        dom.pdfPages.appendChild(shellsFrag);

        hideStatus();
        updateToolbarState();
        setupIntersectionObserver();

        await renderPageCanvasAndText(1);
        if (token !== state.loadToken) return;
        if (state.numPages >= 2) {
          renderPageCanvasAndText(2).catch(safeLogAsyncError);
        }
        renderOutline().catch(safeLogAsyncError);
        warmupNearbyTextLayers(1, state.renderEpoch);
      } catch (err) {
        if (token !== state.loadToken) {
          if (pdfDoc) {
            try {
              pdfDoc.destroy();
            } catch {
              // ignore
            }
          }
          return;
        }
        console.error('[ChromeReader PDF] Load failed:', err);
        showStatus({
          title: 'PDF 解析失败',
          desc: (err && err.message) || '该文件可能已损坏、受密码保护或暂不支持。',
          loading: false,
          actions: buildPdfErrorActions(state.sourceUrl)
        });
      }
    }

    async function openPdfFromUrl(sourceUrl) {
      cleanupCurrentDoc();
      const token = state.loadToken;
      const title = pdfUtils ? pdfUtils.inferPdfTitleFromUrl(sourceUrl) : 'PDF 文档';
      state.sourceUrl = sourceUrl;
      setDocumentTitle(title);
      updateToolbarState();

      showStatus({
        title: '正在加载 PDF...',
        desc: sourceUrl,
        loading: true
      });

      const controller = new AbortController();
      state.activeFetchController = controller;
      let timedOut = false;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, fetchTimeoutMs);

      const isFileUrl = sourceUrl.startsWith('file://');

      try {
        const resp = await fetchImpl(sourceUrl, {
          credentials: isFileUrl ? 'omit' : 'include',
          signal: controller.signal
        });
        if (token !== state.loadToken) return;

        if (!resp.ok && resp.status !== 0) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText || ''}`.trim());
        }

        const contentLengthRaw = resp.headers && typeof resp.headers.get === 'function'
          ? resp.headers.get('content-length')
          : null;
        const contentLength = contentLengthRaw ? Number(contentLengthRaw) : 0;
        if (Number.isFinite(contentLength) && contentLength > maxPdfBytes) {
          throw new Error(
            `PDF 文件体积过大（超过 ${Math.max(1, Math.round(maxPdfBytes / (1024 * 1024)))}MB），请改用 Chrome 原生查看器打开`
          );
        }

        const contentType = (
          (resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '') || ''
        ).toLowerCase();

        const arrayBuffer = await resp.arrayBuffer();
        if (token !== state.loadToken) return;

        if (!arrayBuffer || arrayBuffer.byteLength === 0) {
          throw new Error('返回的 PDF 文件为空');
        }
        if (arrayBuffer.byteLength > maxPdfBytes) {
          throw new Error(
            `PDF 文件体积过大（超过 ${Math.max(1, Math.round(maxPdfBytes / (1024 * 1024)))}MB），请改用 Chrome 原生查看器打开`
          );
        }

        const bytes = new Uint8Array(arrayBuffer);
        if (!isFileUrl && contentType.includes('text/html') && !isPdfMagicHeader(bytes)) {
          throw new Error('服务器返回了 HTML 页面（可能需要登录或跳转验证），而非 PDF 文件');
        }

        await openPdfFromData(bytes, { title, sourceUrl });
      } catch (err) {
        if (token !== state.loadToken) return;
        const effectiveErr = timedOut
          ? new Error(`加载超时（超过 ${Math.max(1, Math.round(fetchTimeoutMs / 1000))} 秒）`)
          : err;
        console.error('[ChromeReader PDF] Fetch failed:', effectiveErr);
        const errSummary = (effectiveErr && effectiveErr.message) || '网络或跨域限制';
        const desc = isFileUrl
          ? `读取本地 file:// PDF 需要开启浏览器文件访问权限（${errSummary}）：\n1. 打开 chrome://extensions/ 找到 Chrome Reader\n2. 点击「详细信息」→ 开启「允许访问文件网址」后刷新本页\n\n或者直接点击下方按钮手动选择该 PDF 文件（无需改权限）：`
          : `无法直接拉取此 PDF（${errSummary}）。\n你可以切回 Chrome 原生查看器查看，或下载后拖入本页面打开。`;

        showStatus({
          title: isFileUrl ? '需要开启「允许访问文件网址」权限' : '加载 PDF 失败',
          desc,
          loading: false,
          actions: buildPdfErrorActions(sourceUrl)
        });
      } finally {
        clearTimeout(timeoutId);
        if (state.activeFetchController === controller) {
          state.activeFetchController = null;
        }
      }
    }

    async function openLocalFile(file) {
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        await openPdfFromData(new Uint8Array(buf), {
          title: file.name || '本地 PDF',
          sourceUrl: ''
        });
      } catch (err) {
        console.error('[ChromeReader PDF] Local file read failed:', err);
        showStatus({
          title: '读取本地 PDF 文件失败',
          desc: (err && err.message) || '无法读取所选文件，请重试。',
          loading: false,
          actions: buildPdfErrorActions('')
        });
      }
    }

    function openInNativeViewer() {
      if (!state.sourceUrl) return;
      const fallbackUrl = pdfUtils
        ? pdfUtils.appendNativeBypassHash(state.sourceUrl)
        : `${state.sourceUrl}#cr-native-pdf`;

      if (chromeApi && chromeApi.runtime && typeof chromeApi.runtime.sendMessage === 'function') {
        chromeApi.runtime.sendMessage(
          { type: MSG.BYPASS_PDF_AUTO_OPEN || 'CR_BYPASS_PDF_AUTO_OPEN', url: state.sourceUrl },
          (resp) => {
            const lastErr = chromeApi.runtime.lastError;
            const target = (!lastErr && resp && resp.nativeUrl) || fallbackUrl;
            win.location.replace(target);
          }
        );
      } else {
        win.location.replace(fallbackUrl);
      }
    }

    function bindEvents() {
      dom.btnToggleOutline.addEventListener('click', () => {
        dom.outlineSidebar.hidden = !dom.outlineSidebar.hidden;
      });
      dom.btnCloseOutline.addEventListener('click', () => {
        dom.outlineSidebar.hidden = true;
      });

      dom.btnPrevPage.addEventListener('click', () => scrollToPage(state.currentPage - 1));
      dom.btnNextPage.addEventListener('click', () => scrollToPage(state.currentPage + 1));
      dom.pageInput.addEventListener('change', () => scrollToPage(Number(dom.pageInput.value)));

      dom.btnZoomOut.addEventListener('click', () => {
        applyZoom(state.scale - ZOOM_STEP).catch(safeLogAsyncError);
      });
      dom.btnZoomIn.addEventListener('click', () => {
        applyZoom(state.scale + ZOOM_STEP).catch(safeLogAsyncError);
      });
      dom.btnFitWidth.addEventListener('click', () => {
        fitToWidth().catch(safeLogAsyncError);
      });

      dom.btnReadPage.addEventListener('click', () => {
        startReadingFromCurrentPage().catch(safeLogAsyncError);
      });
      dom.btnSummaryPdf.addEventListener('click', () => {
        const ctrl = win.__chromeReaderController;
        if (ctrl && typeof ctrl.startSummaryReading === 'function') {
          ctrl.startSummaryReading({ scope: 'page', task: 'summary', silentIfEmpty: false });
        }
      });
      dom.btnTranslatePdf.addEventListener('click', () => {
        const ctrl = win.__chromeReaderController;
        if (ctrl && typeof ctrl.startSummaryReading === 'function') {
          ctrl.startSummaryReading({ scope: 'page', task: 'translate', silentIfEmpty: false });
        }
      });

      dom.btnOpenLocal.addEventListener('click', () => dom.localFileInput.click());
      dom.localFileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) openLocalFile(file).catch(safeLogAsyncError);
        e.target.value = '';
      });

      dom.btnOpenNative.addEventListener('click', () => openInNativeViewer());

      let scrollTicking = false;
      dom.viewerMain.addEventListener('scroll', () => {
        if (scrollTicking) return;
        scrollTicking = true;
        raf(() => {
          scrollTicking = false;
          updateCurrentPageOnScroll();
        });
      });

      let dragDepth = 0;
      win.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragDepth += 1;
        dom.dropOverlay.hidden = false;
      });
      win.addEventListener('dragover', (e) => {
        e.preventDefault();
      });
      win.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dom.dropOverlay.hidden = true;
      });
      win.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        dom.dropOverlay.hidden = true;
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file && (/\.pdf$/i.test(file.name) || file.type === 'application/pdf')) {
          openLocalFile(file).catch(safeLogAsyncError);
        }
      });

      win.addEventListener('pagehide', cleanupCurrentDoc);
    }

    function init() {
      bindEvents();
      const src = pdfUtils ? pdfUtils.extractPdfSourceUrl(win.location.href) : '';
      if (src) {
        openPdfFromUrl(src).catch(safeLogAsyncError);
      } else {
        updateToolbarState();
        showStatus({
          title: '欢迎使用 Chrome Reader PDF 阅读器',
          desc: '支持划词朗读、双层高亮跟随、跨页连读、AI 全文/划词说重点与译读。\n直接将本地 PDF 文件拖入窗口，或点击下方按钮打开文件。',
          loading: false,
          actions: [
            {
              label: '📂 选择本地 PDF 文件',
              primary: true,
              onClick: () => dom.localFileInput.click()
            }
          ]
        });
      }
    }

    if (autoInit) {
      init();
    }

    return {
      state,
      dom,
      init,
      cleanupCurrentDoc,
      openPdfFromUrl,
      openPdfFromData,
      openLocalFile,
      openInNativeViewer,
      renderPageCanvasAndText,
      ensurePageTextLayer,
      warmupNearbyTextLayers,
      evictDistantCanvases,
      applyZoom,
      fitToWidth,
      scrollToPage,
      updateCurrentPageOnScroll,
      extractFullPdfTextAsync,
      startReadingFromCurrentPage,
      renderOutline,
      showStatus,
      hideStatus,
      buildPdfErrorActions,
      measureTextWidth
    };
  }

  const exported = {
    createPdfViewerController
  };

  globalScope.ChromeReaderPdfViewer = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
