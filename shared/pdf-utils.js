(function (globalScope) {
  const PDF_VIEWER_PATH = 'pdf-viewer/viewer.html';
  const NATIVE_BYPASS_TOKEN = 'cr-native-pdf';

  function safeParseUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    try {
      return new URL(rawUrl.trim());
    } catch {
      return null;
    }
  }

  function isSupportedPdfProtocol(protocol) {
    return protocol === 'http:' || protocol === 'https:' || protocol === 'file:';
  }

  function hasNativeBypassHash(rawUrl) {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed || !parsed.hash) return false;
    const hashBody = parsed.hash.replace(/^#/, '');
    if (hashBody === NATIVE_BYPASS_TOKEN) return true;
    const parts = hashBody.split('&');
    return parts.some((p) => p === NATIVE_BYPASS_TOKEN || p.startsWith(`${NATIVE_BYPASS_TOKEN}=`));
  }

  function stripNativeBypassHash(rawUrl) {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed) return typeof rawUrl === 'string' ? rawUrl : '';
    if (!parsed.hash) return parsed.href;
    const hashBody = parsed.hash.replace(/^#/, '');
    const kept = hashBody
      .split('&')
      .filter((p) => p && p !== NATIVE_BYPASS_TOKEN && !p.startsWith(`${NATIVE_BYPASS_TOKEN}=`));
    parsed.hash = kept.length > 0 ? `#${kept.join('&')}` : '';
    return parsed.href;
  }

  function appendNativeBypassHash(rawUrl) {
    const clean = stripNativeBypassHash(rawUrl);
    const parsed = safeParseUrl(clean);
    if (!parsed) return clean;
    const hashBody = parsed.hash.replace(/^#/, '');
    parsed.hash = hashBody ? `#${hashBody}&${NATIVE_BYPASS_TOKEN}` : `#${NATIVE_BYPASS_TOKEN}`;
    return parsed.href;
  }

  function isPdfViewerUrl(rawUrl, extensionOrigin) {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed || parsed.protocol !== 'chrome-extension:') return false;
    if (extensionOrigin) {
      const parsedOrigin = `${parsed.protocol}//${parsed.host}`;
      if (parsedOrigin !== extensionOrigin) return false;
    }
    return parsed.pathname === `/${PDF_VIEWER_PATH}` || parsed.pathname.endsWith(`/${PDF_VIEWER_PATH}`);
  }

  function isPdfUrl(rawUrl) {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed) return false;
    if (!isSupportedPdfProtocol(parsed.protocol)) return false;
    if (hasNativeBypassHash(rawUrl)) return false;

    const pathname = (parsed.pathname || '').toLowerCase();
    const hostname = (parsed.hostname || '').toLowerCase();

    if (/\.pdf$/i.test(pathname)) {
      return true;
    }

    // Well-known academic PDF endpoints without .pdf extension
    if (
      (hostname === 'arxiv.org' ||
        hostname === 'export.arxiv.org' ||
        hostname === 'www.arxiv.org' ||
        hostname === 'alphaxiv.org' ||
        hostname === 'www.alphaxiv.org') &&
      /^\/pdf\/[^/]+/.test(pathname)
    ) {
      return true;
    }

    if (hostname === 'openreview.net' && pathname === '/pdf' && parsed.searchParams.has('id')) {
      return true;
    }

    return false;
  }

  function isNativePdfUrl(rawUrl, extensionOrigin) {
    if (isPdfViewerUrl(rawUrl, extensionOrigin)) return false;
    return isPdfUrl(stripNativeBypassHash(rawUrl));
  }

  function buildPdfViewerUrl(sourceUrl, getUrlFn) {
    const cleanSource = stripNativeBypassHash(sourceUrl);
    const base =
      typeof getUrlFn === 'function'
        ? getUrlFn(PDF_VIEWER_PATH)
        : typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function'
          ? chrome.runtime.getURL(PDF_VIEWER_PATH)
          : PDF_VIEWER_PATH;
    if (!cleanSource) return base;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}src=${encodeURIComponent(cleanSource)}`;
  }

  function extractPdfSourceUrl(viewerUrl) {
    const parsed = safeParseUrl(viewerUrl);
    if (!parsed) return '';
    const src = parsed.searchParams.get('src') || '';
    const srcParsed = safeParseUrl(src);
    if (!srcParsed || !isSupportedPdfProtocol(srcParsed.protocol)) return '';
    return stripNativeBypassHash(srcParsed.href);
  }

  function inferPdfTitleFromUrl(sourceUrl) {
    const parsed = safeParseUrl(sourceUrl);
    if (!parsed) return 'PDF 文档';
    const segments = (parsed.pathname || '').split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    if (last) {
      try {
        const decoded = decodeURIComponent(last);
        if (decoded && decoded !== 'pdf') return decoded;
      } catch {
        if (last !== 'pdf') return last;
      }
    }
    const idParam = parsed.searchParams.get('id');
    if (idParam) return `${idParam}.pdf`;
    return parsed.hostname || 'PDF 文档';
  }

  const exported = {
    PDF_VIEWER_PATH,
    NATIVE_BYPASS_TOKEN,
    safeParseUrl,
    isSupportedPdfProtocol,
    hasNativeBypassHash,
    stripNativeBypassHash,
    appendNativeBypassHash,
    isPdfViewerUrl,
    isPdfUrl,
    isNativePdfUrl,
    buildPdfViewerUrl,
    extractPdfSourceUrl,
    inferPdfTitleFromUrl
  };

  globalScope.ChromeReaderPdfUtils = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
