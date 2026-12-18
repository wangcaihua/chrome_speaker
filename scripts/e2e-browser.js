'use strict';

/**
 * Zero-dependency real Chromium E2E smoke test.
 * Stages runtime extension files into an isolated temp directory (never polluting repo root),
 * launches local Chrome/Chromium and drives it via CDP to verify real DOM, Shadow DOM,
 * strict CSP, layout bounds, dark-background adaptation, player/Esc lifecycle, and Popup UI.
 *
 * Usage:
 *   npm run test:e2e:browser
 *   CHROME_PATH="/path/to/chrome" node scripts/e2e-browser.js
 *   ALLOW_SKIP=1 node scripts/e2e-browser.js
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const VALID_THEMES = new Set(['amber', 'sky', 'mint', 'lavender', 'rose']);
const EXTENSION_RUNTIME_ENTRIES = [
  'manifest.json',
  'rules.json',
  'background.js',
  'edge-direct.js',
  'shared',
  'content',
  'popup',
  'pdf-viewer',
  'vendor',
  'icons'
];

function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    // Linux
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    // Windows
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    localAppData ? path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : ''
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function createExtensionStagingDir() {
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-e2e-ext-'));
  try {
    for (const entry of EXTENSION_RUNTIME_ENTRIES) {
      const src = path.join(REPO_ROOT, entry);
      if (!fs.existsSync(src)) {
        throw new Error(`Missing required extension runtime asset: ${entry}`);
      }
      const dest = path.join(stagingDir, entry);
      fs.cpSync(src, dest, { recursive: true });
    }
    return stagingDir;
  } catch (err) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function startFixtureServer() {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>Chrome Reader Real Browser E2E</title>
  <link rel="stylesheet" href="/fixture.css" />
</head>
<body>
  <main id="article">
    <p id="prose">这是一段用于真实浏览器端到端冒烟测试的中文正文句子。第二句继续测试高亮与选区浮钮行为。</p>
    <pre><code id="code-block">const secret = "should_not_trigger_selection_button";</code></pre>
    <div id="editable" contenteditable="true">这是可编辑区域内的文本，划词不应弹出浮钮。</div>
    <div id="dark-box">
      <p id="dark-prose">这是深色背景区域中的文本，用于验证深色网页自适应高亮对比度。</p>
    </div>
    <div id="spacer"></div>
    <p id="bottom-prose">这是接近视口底部用于验证选区浮钮向上翻转的测试文本。</p>
    <div id="bottom-pad"></div>
  </main>
</body>
</html>`;

  const css = `
    body { margin: 0; padding: 24px; font-family: sans-serif; line-height: 1.8; background: #ffffff; color: #111827; }
    #dark-box { background: #0f172a; color: #e2e8f0; padding: 16px; margin: 16px 0; border-radius: 8px; }
    #spacer { height: 900px; }
    #bottom-pad { height: 240px; }
  `;

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/fixture.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(css);
        return;
      }
      // Strict CSP: disallow inline <style>, disallow external connect-src & blob: media-src
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self';"
      });
      res.end(html);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function waitForDevToolsPort(proc, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools URL. stderr:\n${stderr}`));
    }, timeoutMs);

    const onData = (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ wsUrl: m[1], port: Number(m[2]) });
      }
    };

    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}. stderr:\n${stderr}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.contexts = [];
    this.exceptions = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error(`CDP WS error: ${e.message || 'failed'}`)), {
        once: true
      });
    });
    this.ws.addEventListener('close', (ev) => {
      const code = ev && typeof ev.code === 'number' ? ev.code : 0;
      const reason = ev && ev.reason ? ev.reason : 'none';
      this.rejectAllPending(new Error(`CDP WebSocket closed (code=${code}, reason=${reason})`));
    });
    this.ws.addEventListener('error', (ev) => {
      this.rejectAllPending(new Error(`CDP WebSocket error: ${(ev && ev.message) || 'connection error'}`));
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Runtime.executionContextCreated' && msg.params && msg.params.context) {
        this.contexts.push(msg.params.context);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.exceptions.push({
          sessionId: msg.sessionId || null,
          details: msg.params && msg.params.exceptionDetails
        });
        console.error('[CDP exception]', JSON.stringify(msg.params.exceptionDetails));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        console.error('[CDP console.error]', JSON.stringify(msg.params.args));
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }

  rejectAllPending(reason) {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const { reject, timer } of entries) {
      clearTimeout(timer);
      reject(err);
    }
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket is not open: ${method}`));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evalInPage(sessionId, expression, contextId = undefined) {
    const params = { expression, returnByValue: true, awaitPromise: true };
    if (contextId !== undefined) params.contextId = contextId;
    const res = await this.send('Runtime.evaluate', params, sessionId);
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    this.rejectAllPending(new Error('CDP client closed'));
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  if (typeof WebSocket !== 'function') {
    console.error(
      'FAIL: 真实浏览器 E2E 需要全局 WebSocket（请使用 Node >= 22 或 `node --experimental-websocket scripts/e2e-browser.js`）。'
    );
    process.exit(1);
  }

  const chromePath = findChromeExecutable();
  if (!chromePath) {
    if (process.env.ALLOW_SKIP === '1') {
      console.log('SKIP: No local Chrome/Chromium executable found (ALLOW_SKIP=1). Set CHROME_PATH to run browser E2E.');
      process.exit(0);
    }
    console.error('FAIL: No local Chrome/Chromium executable found. Set CHROME_PATH or ALLOW_SKIP=1.');
    process.exit(1);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-e2e-profile-'));
  let extStagingDir = null;
  let server = null;
  let chromeProc = null;
  let cdp = null;

  try {
    extStagingDir = createExtensionStagingDir();
    const fixture = await startFixtureServer();
    server = fixture.server;
    const { url } = fixture;

    const chromeArgs = [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--remote-debugging-port=0',
      '--enable-unsafe-extension-debugging',
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      `--user-data-dir=${userDataDir}`,
      `--load-extension=${extStagingDir}`,
      '--window-size=1024,720',
      url
    ];

    chromeProc = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const { wsUrl } = await waitForDevToolsPort(chromeProc);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();

    // Load unpacked extension via CDP (required on modern branded Chrome where --load-extension is ignored)
    let loadedExtId = null;
    try {
      const extRes = await cdp.send('Extensions.loadUnpacked', { path: extStagingDir });
      loadedExtId = extRes && extRes.id ? extRes.id : null;
    } catch {
      // Fallback for older Chromium builds that still honor --load-extension
    }

    // 1. Wait for our extension Service Worker to be loaded first
    let swTarget = null;
    for (let i = 0; i < 30; i += 1) {
      const { targetInfos: allTargets } = await cdp.send('Target.getTargets');
      swTarget = allTargets.find(
        (t) =>
          t.type === 'service_worker' &&
          t.url.includes('background.js') &&
          (!loadedExtId || t.url.includes(loadedExtId))
      );
      if (swTarget) break;
      await sleep(150);
    }
    assert.ok(swTarget, 'Expected MV3 extension service_worker (background.js) to be loaded');
    const swExtIdMatch = swTarget.url.match(/^chrome-extension:\/\/([a-p]{32})\//);
    const extId = loadedExtId || (swExtIdMatch ? swExtIdMatch[1] : null);
    assert.ok(extId, 'Expected to resolve extension ID from loaded extension / service worker');
    console.log('✔ [1/9] MV3 extension & background.js service worker loaded from isolated staging dir');

    // Open a fresh tab AFTER extension SW is active so content_scripts inject reliably
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const { sessionId } = await cdp.send('Target.attachToTarget', {
      targetId,
      flatten: true
    });

    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);

    for (let i = 0; i < 40; i += 1) {
      const state = await cdp.evalInPage(sessionId, '({ ready: document.readyState, href: location.href })');
      if (state && state.href.startsWith(url) && state.ready === 'complete') break;
      await sleep(100);
    }
    await sleep(600);

    // 2. Select prose text -> trigger mouseup -> verify Shadow DOM selection button appears
    const proseCheck = await cdp.evalInPage(
      sessionId,
      `(async () => {
        const p = document.getElementById('prose');
        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 350));
        const host = document.getElementById('chrome-reader-host');
        const selGroup = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group');
        return {
          selText: sel.toString().slice(0, 20),
          rectCount: range.getClientRects().length,
          hasHost: Boolean(host),
          visible: Boolean(selGroup && selGroup.classList.contains('visible')),
          rect: selGroup ? selGroup.getBoundingClientRect().toJSON() : null
        };
      })()`
    );
    if (!proseCheck.hasHost) {
      console.error('DEBUG proseCheck:', JSON.stringify(proseCheck));
      console.error('DEBUG contexts:', JSON.stringify(cdp.contexts.map((c) => ({ id: c.id, name: c.name, origin: c.origin }))));
    }
    assert.equal(proseCheck.hasHost, true, 'Expected #chrome-reader-host to mount on prose selection');
    assert.equal(proseCheck.visible, true, 'Expected selection floating button group to be visible');
    assert.ok(proseCheck.rect && proseCheck.rect.width > 0, 'Expected visible selection button box');
    console.log('✔ [2/9] Prose selection mounts Shadow DOM floating button under strict CSP');

    // 3. Scroll hides selection floating button
    const afterScroll = await cdp.evalInPage(
      sessionId,
      `(async () => {
        window.scrollTo(0, 120);
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 80));
        const host = document.getElementById('chrome-reader-host');
        const selGroup = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group');
        return Boolean(selGroup && selGroup.classList.contains('visible'));
      })()`
    );
    assert.equal(afterScroll, false, 'Expected selection button to hide on scroll');
    console.log('✔ [3/9] Selection floating button hides immediately on scroll');

    // 4. Selecting inside <code> and contenteditable must NOT show floating button
    const excludedCheck = await cdp.evalInPage(
      sessionId,
      `(async () => {
        window.scrollTo(0, 0);
        const testEl = async (id) => {
          const el = document.getElementById(id);
          const range = document.createRange();
          range.selectNodeContents(el);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 240));
          const host = document.getElementById('chrome-reader-host');
          const selGroup = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group');
          return Boolean(selGroup && selGroup.classList.contains('visible'));
        };
        return {
          codeVisible: await testEl('code-block'),
          editableVisible: await testEl('editable')
        };
      })()`
    );
    assert.equal(excludedCheck.codeVisible, false, 'Must not show selection button inside <code>');
    assert.equal(excludedCheck.editableVisible, false, 'Must not show selection button inside contenteditable');
    console.log('✔ [4/9] Selection inside <code> and contenteditable suppressed cleanly');

    // 5. Strict CSP highlight check: no dynamic <style> injected AND data-cr-theme attribute set
    const cspHighlightCheck = await cdp.evalInPage(
      sessionId,
      `(() => {
        return {
          hasDynamicStyle: Boolean(document.getElementById('chrome-reader-highlight-theme')),
          crThemeAttr: document.documentElement.getAttribute('data-cr-theme')
        };
      })()`
    );
    assert.equal(cspHighlightCheck.hasDynamicStyle, false, 'Must not inject dynamic inline <style> under strict CSP');
    assert.ok(
      VALID_THEMES.has(cspHighlightCheck.crThemeAttr),
      `Expected documentElement data-cr-theme to be a valid theme, got: ${JSON.stringify(cspHighlightCheck.crThemeAttr)}`
    );
    console.log(`✔ [5/9] Zero dynamic <style> injection & static highlight theme data-cr-theme="${cspHighlightCheck.crThemeAttr}" verified`);

    // 6. Scroll #bottom-prose near bottom of viewport -> selection button flips upward inside viewport
    const bottomFlipCheck = await cdp.evalInPage(
      sessionId,
      `(async () => {
        const p = document.getElementById('bottom-prose');
        const pRect0 = p.getBoundingClientRect();
        const targetScrollY = Math.max(0, Math.round(window.scrollY + pRect0.bottom - window.innerHeight + 12));
        window.scrollTo(0, targetScrollY);
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 120));

        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 320));

        const host = document.getElementById('chrome-reader-host');
        const selGroup = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group');
        const rects = range.getClientRects();
        const lastRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
        const btnRect = selGroup ? selGroup.getBoundingClientRect() : null;
        return {
          visible: Boolean(selGroup && selGroup.classList.contains('visible')),
          innerHeight: window.innerHeight,
          proseRect: { top: lastRect.top, bottom: lastRect.bottom },
          btnRect: btnRect
            ? { top: btnRect.top, bottom: btnRect.bottom, width: btnRect.width, height: btnRect.height }
            : null
        };
      })()`
    );
    assert.equal(bottomFlipCheck.visible, true, 'Expected selection button to be visible for #bottom-prose');
    assert.ok(bottomFlipCheck.btnRect && bottomFlipCheck.btnRect.width > 0, 'Expected non-empty flipped button rect');
    assert.ok(
      bottomFlipCheck.btnRect.bottom <= bottomFlipCheck.proseRect.top + 4,
      `Expected selection button to flip upward (btn.bottom=${bottomFlipCheck.btnRect.bottom} <= prose.top+4=${bottomFlipCheck.proseRect.top + 4})`
    );
    assert.ok(
      bottomFlipCheck.btnRect.top >= 0 && bottomFlipCheck.btnRect.bottom <= bottomFlipCheck.innerHeight,
      `Expected flipped selection button within viewport (top=${bottomFlipCheck.btnRect.top}, bottom=${bottomFlipCheck.btnRect.bottom}, vh=${bottomFlipCheck.innerHeight})`
    );
    console.log('✔ [6/9] Selection near bottom viewport flips floating button upward inside bounds');

    // 7. Click "朗读" button -> floating player (.cr-player.visible) mounts in viewport; Escape closes it
    const playerEscCheck = await cdp.evalInPage(
      sessionId,
      `(async () => {
        window.scrollTo(0, 0);
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 100));

        const p = document.getElementById('prose');
        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 300));

        const host = document.getElementById('chrome-reader-host');
        const readBtn = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group .cr-sel-btn');
        if (!readBtn) return { clicked: false };
        readBtn.click();
        await new Promise((r) => setTimeout(r, 180));

        const player = host.shadowRoot.querySelector('.cr-player');
        const playerVisibleBefore = Boolean(player && player.classList.contains('visible'));
        const rect = player ? player.getBoundingClientRect() : null;
        const inViewport = Boolean(
          rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= window.innerWidth + 1 &&
            rect.bottom <= window.innerHeight + 1
        );

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 120));
        const playerVisibleAfter = Boolean(player && player.classList.contains('visible'));

        return {
          clicked: true,
          playerVisibleBefore,
          inViewport,
          playerRect: rect
            ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
            : null,
          playerVisibleAfter
        };
      })()`
    );
    assert.equal(playerEscCheck.clicked, true, 'Expected to find and click selection "朗读" button');
    assert.equal(playerEscCheck.playerVisibleBefore, true, 'Expected .cr-player.visible after clicking "朗读"');
    assert.equal(
      playerEscCheck.inViewport,
      true,
      `Expected floating player inside viewport, got rect=${JSON.stringify(playerEscCheck.playerRect)}`
    );
    assert.equal(playerEscCheck.playerVisibleAfter, false, 'Expected .cr-player to close after pressing Escape');
    console.log('✔ [7/9] Clicking "朗读" mounts floating player in viewport and Escape closes it');

    // 8. Select #dark-prose inside #dark-box (#0f172a) and click "朗读" -> data-cr-dark="1"
    const darkModeCheck = await cdp.evalInPage(
      sessionId,
      `(async () => {
        const darkBox = document.getElementById('dark-box');
        const darkProse = document.getElementById('dark-prose');
        darkBox.scrollIntoView({ block: 'center' });
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 100));

        const range = document.createRange();
        range.selectNodeContents(darkProse);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        darkProse.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 300));

        const host = document.getElementById('chrome-reader-host');
        const readBtn = host && host.shadowRoot && host.shadowRoot.querySelector('.cr-sel-group .cr-sel-btn');
        if (!readBtn) return { clicked: false };
        readBtn.click();
        await new Promise((r) => setTimeout(r, 180));

        const crDarkAttr = document.documentElement.getAttribute('data-cr-dark');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 100));

        return {
          clicked: true,
          crDarkAttr
        };
      })()`
    );
    assert.equal(darkModeCheck.clicked, true, 'Expected to find and click "朗读" on #dark-prose');
    assert.equal(darkModeCheck.crDarkAttr, '1', 'Expected data-cr-dark="1" when reading dark background #dark-box');
    console.log('✔ [8/9] Dark background (#dark-box) reading activates data-cr-dark="1"');

    // 9. Open extension popup page and verify DOM renders cleanly with zero uncaught exceptions
    const popupUrl = `chrome-extension://${extId}/popup/popup.html`;
    const { targetId: popupTargetId } = await cdp.send('Target.createTarget', { url: popupUrl });
    const { sessionId: popupSessionId } = await cdp.send('Target.attachToTarget', {
      targetId: popupTargetId,
      flatten: true
    });
    await cdp.send('Page.enable', {}, popupSessionId);
    await cdp.send('Runtime.enable', {}, popupSessionId);

    for (let i = 0; i < 40; i += 1) {
      const state = await cdp.evalInPage(popupSessionId, '({ ready: document.readyState, href: location.href })');
      if (state && state.href.startsWith(popupUrl) && state.ready === 'complete') break;
      await sleep(100);
    }
    await sleep(300);

    const popupCheck = await cdp.evalInPage(
      popupSessionId,
      `(() => {
        const clip = document.getElementById('opt-clipboard-compat');
        const btnTestLlm = document.getElementById('btn-test-llm');
        const llmStatus = document.getElementById('llm-test-status');
        const title = document.querySelector('h1');
        return {
          href: location.href,
          readyState: document.readyState,
          hasTitle: Boolean(title && title.textContent && title.textContent.includes('Chrome Reader')),
          hasClipboardCompat: Boolean(clip && clip.tagName === 'INPUT' && clip.type === 'checkbox'),
          hasBtnTestLlm: Boolean(btnTestLlm && btnTestLlm.tagName === 'BUTTON'),
          hasLlmTestStatus: Boolean(llmStatus)
        };
      })()`
    );
    const popupExceptions = cdp.exceptions.filter((e) => e.sessionId === popupSessionId);
    assert.equal(popupCheck.hasTitle, true, 'Expected Popup title "Chrome Reader" to render');
    assert.equal(popupCheck.hasClipboardCompat, true, 'Expected #opt-clipboard-compat checkbox in Popup DOM');
    assert.equal(popupCheck.hasBtnTestLlm, true, 'Expected #btn-test-llm button in Popup DOM');
    assert.equal(popupCheck.hasLlmTestStatus, true, 'Expected #llm-test-status element in Popup DOM');
    assert.equal(
      popupExceptions.length,
      0,
      `Expected zero uncaught exceptions in Popup, got: ${JSON.stringify(popupExceptions)}`
    );
    console.log('✔ [9/9] Extension popup.html rendered cleanly with key controls and zero uncaught exceptions');

    const pageExceptions = cdp.exceptions.filter((e) => e.sessionId === sessionId);
    assert.equal(
      pageExceptions.length,
      0,
      `Expected zero uncaught exceptions in main test page, got: ${JSON.stringify(pageExceptions)}`
    );

    console.log('\nPASS: All 9 real-Chromium E2E assertions succeeded!');
  } finally {
    if (cdp) cdp.close();
    if (chromeProc) {
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    if (server) {
      try {
        server.close();
      } catch {
        // ignore
      }
    }
    await sleep(300);
    for (const dir of [userDataDir, extStagingDir]) {
      if (!dir) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup race with exiting browser
      }
    }
  }
}

run().catch((err) => {
  console.error('FAIL:', err && err.stack ? err.stack : err);
  process.exit(1);
});
