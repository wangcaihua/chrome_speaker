import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const api = window.ChromeReaderPdfViewer;
if (api && typeof api.createPdfViewerController === 'function') {
  api.createPdfViewerController({
    window,
    document,
    chrome: typeof chrome !== 'undefined' ? chrome : undefined,
    pdfjsLib,
    pdfUtils: window.ChromeReaderPdfUtils,
    pdfLayout: window.ChromeReaderPdfLayout,
    defaults: window.ChromeReaderDefaults
  });
}
