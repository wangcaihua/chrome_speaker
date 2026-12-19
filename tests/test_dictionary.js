const test = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');
const textMetrics = require('../shared/text-metrics.js');
const llmClient = require('../shared/llm-client.js');
const background = require('../background.js');
const EdgeAudioPlayer = require('../content/edge-player.js');
const ReaderUI = require('../content/ui.js');
const { createReaderController } = require('../content/main.js');

function createSseStream(chunks) {
  const encoder = new TextEncoder();
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(encoder.encode(chunks[idx++]));
      } else {
        controller.close();
      }
    }
  });
}

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._set = new Set();
      this._el = el;
    }
    add(...names) {
      for (const n of names) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) {
          this._set.delete(name);
          return false;
        }
        this._set.add(name);
        return true;
      }
      if (force) this._set.add(name);
      else this._set.delete(name);
      return Boolean(force);
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.id = '';
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.listeners = {};
      this._textContent = '';
      this._innerHTML = '';
      this.disabled = false;
      this.title = '';
      this.type = '';
      this.value = '';
      this.checked = false;
      this.shadowRoot = null;
    }
    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get textContent() {
      if (this.children.length > 0) {
        return this._textContent + this.children.map((c) => c.textContent).join('');
      }
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      // Parse id="..." elements for querySelector in FakeElement
      const idMatches = [...this._innerHTML.matchAll(/<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi)];
      for (const m of idMatches) {
        const child = new FakeElement(m[1]);
        child.id = m[2];
        this.appendChild(child);
      }
    }
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    }
    addEventListener(evt, fn) {
      if (!this.listeners[evt]) this.listeners[evt] = [];
      this.listeners[evt].push(fn);
    }
    removeEventListener(evt, fn) {
      if (!this.listeners[evt]) return;
      this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn);
    }
    click() {
      const ev = {
        target: this,
        preventDefault() {},
        stopPropagation() {},
        composedPath: () => [this]
      };
      for (const fn of this.listeners.click || []) fn(ev);
    }
    attachShadow() {
      const shadow = new FakeElement('SHADOW-ROOT');
      this.shadowRoot = shadow;
      return shadow;
    }
    querySelector(sel) {
      const all = this.querySelectorAll(sel);
      return all[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (el) => {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const attr = sel.slice(1, -1);
          return el.getAttribute(attr) !== null;
        }
        return false;
      };
      const walk = (node) => {
        for (const c of node.children || []) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const body = new FakeElement('body');
  const document = {
    body,
    documentElement: body,
    activeElement: null,
    listeners: {},
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    hasFocus: () => true,
    addEventListener(evt, fn) {
      if (!this.listeners[evt]) this.listeners[evt] = [];
      this.listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (!this.listeners[evt]) return;
      this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn);
    }
  };
  return { document, body, FakeElement };
}

test('getSelectionActionVisibility enforces the 3-tier Chinese vs non-Chinese action matrix', () => {
  // 1. 长度 <= 5
  const zhShort = defaults.getSelectionActionVisibility('人工智能'); // 4 chars
  assert.deepEqual(
    { r: zhShort.showRead, d: zhShort.showDictionary, t: zhShort.showTranslate, s: zhShort.showSummary },
    { r: true, d: false, t: false, s: false }
  );

  const enShort1 = defaults.getSelectionActionVisibility('resilient'); // 1 word -> ONLY 查词
  assert.deepEqual(
    { r: enShort1.showRead, d: enShort1.showDictionary, t: enShort1.showTranslate, s: enShort1.showSummary },
    { r: false, d: true, t: false, s: false }
  );

  const enShort5 = defaults.getSelectionActionVisibility('take it for granted now'); // 5 words (boundary <= 5) -> ONLY 查词
  assert.deepEqual(
    { r: enShort5.showRead, d: enShort5.showDictionary, t: enShort5.showTranslate, s: enShort5.showSummary },
    { r: false, d: true, t: false, s: false }
  );

  const jaShort5 = defaults.getSelectionActionVisibility('ありがとう'); // 5 kana (non-Latin <= 5) -> 朗读 + 翻译, NOT English dictionary
  assert.deepEqual(
    { r: jaShort5.showRead, d: jaShort5.showDictionary, t: jaShort5.showTranslate, s: jaShort5.showSummary },
    { r: true, d: false, t: true, s: false }
  );

  // 2. 长度在 5 ~ 20 之间
  const zhMid = defaults.getSelectionActionVisibility('这是一段十二个字的中文测试句'); // 14 chars
  assert.deepEqual(
    { r: zhMid.showRead, d: zhMid.showDictionary, t: zhMid.showTranslate, s: zhMid.showSummary },
    { r: true, d: false, t: false, s: false }
  );

  const zhExact20 = defaults.getSelectionActionVisibility('一二三四五六七八九十一二三四五六七八九十'); // 20 chars
  assert.deepEqual(
    { r: zhExact20.showRead, d: zhExact20.showDictionary, t: zhExact20.showTranslate, s: zhExact20.showSummary },
    { r: true, d: false, t: false, s: false }
  );

  const enMid = defaults.getSelectionActionVisibility(
    'The system is designed to be resilient against network failures.'
  ); // 10 words
  assert.deepEqual(
    { r: enMid.showRead, d: enMid.showDictionary, t: enMid.showTranslate, s: enMid.showSummary },
    { r: true, d: false, t: true, s: false }
  );

  // 3. 长度 > 20
  const zhLong = defaults.getSelectionActionVisibility(
    '人工智能正在深刻改变软件工程的开发范式与协作方式和效率。'
  ); // 26 chars
  assert.deepEqual(
    { r: zhLong.showRead, d: zhLong.showDictionary, t: zhLong.showTranslate, s: zhLong.showSummary },
    { r: true, d: false, t: false, s: true }
  );

  const enLong = defaults.getSelectionActionVisibility(
    'Large language models are rapidly transforming how software engineers design, build, test, debug, review, document, and maintain complex distributed systems across modern cloud platforms today.'
  ); // 26 words
  assert.deepEqual(
    { r: enLong.showRead, d: enLong.showDictionary, t: enLong.showTranslate, s: enLong.showSummary },
    { r: true, d: false, t: true, s: true }
  );

  // URLs/emails (including non-http schemes like chrome:// and file://) should not trigger dictionary (keeps 朗读 visible)
  assert.equal(defaults.isEnglishDictionaryCandidate('https://example.com/test'), false);
  assert.equal(defaults.isEnglishDictionaryCandidate('user@example.com'), false);
  assert.equal(defaults.isEnglishDictionaryCandidate('chrome://extensions'), false);
  assert.equal(defaults.isEnglishDictionaryCandidate('file:///tmp/a'), false);
  assert.equal(defaults.getSelectionActionVisibility('https://example.com/test').showRead, true);
  assert.equal(defaults.getSelectionActionVisibility('chrome://extensions').showRead, true);
  assert.equal(defaults.getSelectionActionVisibility('file:///tmp/a').showRead, true);
});

test('getSelectionActionVisibility handles mixed Chinese/English, punctuation, single-kana Japanese, and huge inputs fast', () => {
  // Mixed Chinese tech sentences must be classified as Chinese (not non-Chinese!)
  const mixedZh1 = defaults.getSelectionActionVisibility(
    '使用 Transformer 和 FlashAttention 优化 LLM 推理'
  );
  assert.equal(mixedZh1.isForeign, false);
  assert.equal(mixedZh1.showDictionary, false);
  assert.equal(mixedZh1.showTranslate, false);

  const mixedZh2 = defaults.getSelectionActionVisibility('用 Chrome Reader 朗读');
  assert.equal(mixedZh2.isForeign, false);
  assert.equal(mixedZh2.showDictionary, false);
  assert.equal(mixedZh2.showTranslate, false);

  const mixedZhDigits = defaults.getSelectionActionVisibility('第 2026 版 v1.2 发布（Beta）');
  assert.equal(mixedZhDigits.isForeign, false);
  assert.equal(mixedZhDigits.showTranslate, false);

  // Chinese transliterated names with Katakana middle dot (・) must stay Chinese
  const middleDotZh = defaults.getSelectionActionVisibility('阿尔伯特・爱因斯坦・测试');
  assert.equal(middleDotZh.isForeign, false);
  assert.equal(middleDotZh.showTranslate, false);

  // Single-kana Japanese short words must be detected as non-Chinese -> 朗读 + 翻译, NOT English dictionary
  const ja1 = defaults.getSelectionActionVisibility('見る');
  assert.equal(ja1.isForeign, true);
  assert.equal(ja1.showRead, true);
  assert.equal(ja1.showDictionary, false);
  assert.equal(ja1.showTranslate, true);

  // Non-Latin short words (Korean, Thai, Cyrillic, Arabic) must NOT trigger English-only dictionary
  for (const sample of ['한국어', 'สวัสดี', 'привет', 'مرحبا']) {
    const vis = defaults.getSelectionActionVisibility(sample);
    assert.deepEqual(
      { f: vis.isForeign, r: vis.showRead, d: vis.showDictionary, t: vis.showTranslate },
      { f: true, r: true, d: false, t: true },
      `expected non-Latin short word "${sample}" to show Read + Translate without Dictionary`
    );
  }

  // Long Chinese sentence with 2-3 quoted kana/hangul chars must stay Chinese (not Japanese/Korean!)
  const zhWithKana = defaults.analyzeTextMetrics(
    '这篇文章讨论了日本动漫（アニメ）的发展历程与文化影响力。'
  );
  assert.equal(zhWithKana.isJapaneseOrKorean, false);
  assert.equal(zhWithKana.isForeign, false);
  assert.equal(zhWithKana.langHint, 'zh-CN');

  const zhWithHangul = defaults.analyzeTextMetrics(
    '这篇文章深入介绍了韩国流行音乐（한류）在亚洲市场的发展历史。'
  );
  assert.equal(zhWithHangul.isJapaneseOrKorean, false);
  assert.equal(zhWithHangul.isForeign, false);
  assert.equal(zhWithHangul.langHint, 'zh-CN');

  // Genuine long Japanese sentence (>= 15% kana ratio) stays Japanese
  const jaLong = defaults.analyzeTextMetrics(
    'この記事は日本のアニメ文化と現代社会について詳しく解説しています。'
  );
  assert.equal(jaLong.isJapaneseOrKorean, true);
  assert.equal(jaLong.isForeign, true);
  assert.equal(jaLong.langHint, 'ja-JP');

  // Genuine long pure Korean sentence (hanCount === 0) stays Korean
  const koLong = defaults.analyzeTextMetrics(
    '이 문서는 한국어 자연어 처리 기술의 발전 과정을 설명합니다.'
  );
  assert.equal(koLong.isJapaneseOrKorean, true);
  assert.equal(koLong.isForeign, true);
  assert.equal(koLong.langHint, 'ko-KR');

  // English-dominant with parenthetical Chinese -> non-Chinese, but no dictionary lookup
  const mixedEn = defaults.getSelectionActionVisibility('Large language models (大模型) are great');
  assert.equal(mixedEn.isForeign, true);
  assert.equal(mixedEn.showTranslate, true);
  assert.equal(mixedEn.showDictionary, false);

  // Hyphenated / apostrophe words count as 1 word, while double-hyphen (--) splits words
  assert.equal(defaults.getSelectionActionVisibility('state-of-the-art').unitLength, 1);
  assert.equal(defaults.getSelectionActionVisibility("don't").unitLength, 1);
  assert.equal(defaults.getSelectionActionVisibility('performance--which').unitLength, 2);

  // Numbers count as 1 unit per number token (including decimals/thousands)
  const zhFinancial = defaults.getSelectionActionVisibility(
    'Q1 营收 120.5 亿，Q2 营收 150 亿，Q3 营收 1,800 万，同比增 25%。'
  );
  assert.equal(zhFinancial.isForeign, false);
  assert.equal(zhFinancial.showSummary, true); // 12 han + 3 foreign + 7 number tokens = 22 > 20

  // Mixed English-dominant sentence retains Chinese character count in unitLength
  const mixedEnLong = defaults.getSelectionActionVisibility(
    'Large language models (大语言模型，涵盖开源与闭源) are rapidly transforming how modern software engineering teams build and ship products.'
  );
  assert.equal(mixedEnLong.isForeign, true);
  assert.equal(mixedEnLong.showSummary, true); // 16 foreign words + 12 han = 28 > 20

  // Leading punctuation divider (600 chars of '=') does not starve lexical unit counting
  const padded = '='.repeat(600) + ' ' + '人工智能正在深刻改变软件工程的开发范式与协作方式和效率。';
  const paddedRes = defaults.getSelectionActionVisibility(padded);
  assert.equal(paddedRes.isForeign, false);
  assert.equal(paddedRes.showSummary, true);

  // Non-Latin scripts (Arabic, Greek) detected as non-Chinese
  assert.equal(defaults.getSelectionActionVisibility('مرحبا بالعالم').isForeign, true);
  assert.equal(defaults.getSelectionActionVisibility('Καλημέρα').isForeign, true);

  // Bounded O(512) scan stays sub-millisecond even on 100k-char selections
  const hugeText = 'Large language models are reshaping engineering. '.repeat(2500);
  const t0 = performance.now();
  const hugeRes = defaults.getSelectionActionVisibility(hugeText);
  const elapsedMs = performance.now() - t0;
  assert.equal(hugeRes.isForeign, true);
  assert.equal(hugeRes.showSummary, true);
  assert.equal(hugeRes.showTranslate, true);
  assert.equal(hugeRes.showDictionary, false);
  assert.ok(elapsedMs < 20, `expected <20ms for 100k chars, got ${elapsedMs.toFixed(2)}ms`);
});

test('shared/text-metrics.js exports reusable analyzeTextMetrics, countTextUnits, isForeignText, and detectLanguageHint', () => {
  assert.equal(textMetrics.countTextUnits('人工智能'), 4);
  assert.equal(textMetrics.countTextUnits('state-of-the-art model'), 2);
  assert.equal(textMetrics.isForeignText('用 Chrome Reader 朗读'), false);
  assert.equal(textMetrics.isForeignText('resilient architecture'), true);

  assert.equal(textMetrics.detectLanguageHint('用 Chrome Reader 朗读'), 'zh-CN');
  assert.equal(textMetrics.detectLanguageHint('resilient architecture'), 'en-US');
  assert.equal(textMetrics.detectLanguageHint('ありがとう'), 'ja-JP');
  assert.equal(textMetrics.detectLanguageHint('한국어 텍스트'), 'ko-KR');

  // Re-exported identically from shared/defaults.js
  assert.equal(defaults.analyzeTextMetrics, textMetrics.analyzeTextMetrics);
  assert.equal(defaults.countTextUnits, textMetrics.countTextUnits);
  assert.equal(defaults.isForeignText, textMetrics.isForeignText);
  assert.equal(defaults.detectLanguageHint, textMetrics.detectLanguageHint);
  assert.equal(defaults.getSelectionActionVisibility, textMetrics.getSelectionActionVisibility);
});

test('parsePartialDictionaryJson incrementally parses streaming JSON and tracks example completion', () => {
  // Chunk 1: partial word & phonetic
  const p1 = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","phonetic":{"us":"/rɪˈzɪliənt/","uk":'
  );
  assert.equal(p1.word, 'resilient');
  assert.equal(p1.phonetic.us, '/rɪˈzɪliənt/');
  assert.equal(p1.phonetic.uk, '');
  assert.equal(p1.isComplete, false);

  // Chunk 2: streaming first example English sentence (not finished yet -> enComplete must be false)
  const p2 = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","phonetic":{"us":"/rɪˈzɪliənt/","uk":"/rɪˈzɪliənt/"},"meanings":[{"pos":"adj.","zh":"有复原力的"}],"tips":["re-(回)+sil(跳)"],"examples":[{"en":"Our system is resil'
  );
  assert.equal(p2.meanings.length, 1);
  assert.equal(p2.tips[0], 're-(回)+sil(跳)');
  assert.equal(p2.examples.length, 1);
  assert.equal(p2.examples[0].en, 'Our system is resil');
  assert.equal(p2.examples[0].enComplete, false);

  // Chunk 3: first example zh started -> first example enComplete is now true!
  const p3 = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","examples":[{"en":"Our system is resilient.","zh":"我们的系'
  );
  assert.equal(p3.examples[0].en, 'Our system is resilient.');
  assert.equal(p3.examples[0].zh, '我们的系');
  assert.equal(p3.examples[0].enComplete, true);

  // Final JSON wrapped in markdown fences
  const pFinal = defaults.parsePartialDictionaryJson(
    '```json\n{"word":"resilient","phonetic":{"us":"/rɪˈzɪliənt/","uk":"/rɪˈzɪliənt/"},"lemma":"","context_meaning":"具备容错能力的","meanings":[{"pos":"adj.","zh":"有复原力的"}],"tips":["词根记忆"],"examples":[{"en":"Our system is resilient.","zh":"我们的系统很稳健。"},{"en":"Children are resilient.","zh":"孩子很有韧性。"}]}\n```',
    { isFinal: true }
  );
  assert.equal(pFinal.isComplete, true);
  assert.equal(pFinal.context_meaning, '具备容错能力的');
  assert.equal(pFinal.examples.length, 2);
  assert.equal(pFinal.examples[0].enComplete, true);
  assert.equal(pFinal.examples[1].enComplete, true);

  // Handles <think>...</think>, trailing prose after '}', inner trailing commas, and raw newlines in strings
  const noisy = `<think>Thinking about {"Ray": "distributed"}</think>\n\`\`\`json\n{\n  "word": "Ray",\n  "phonetic": { "us": "/reɪ/", "uk": "/reɪ/", },\n  "meanings": [{ "pos": "n.", "zh": "射线；\n分布式框架", }],\n  "tips": ["光线一束叫 ray",],\n  "examples": [{ "en": "Ray scales Python workloads.", "zh": "Ray 可扩展 Python 任务。", }],\n}\n\`\`\`\n希望这能帮到你！`;
  const pNoisy = defaults.parsePartialDictionaryJson(noisy, { isFinal: true });
  assert.ok(pNoisy);
  assert.equal(pNoisy.word, 'Ray');
  assert.equal(pNoisy.phonetic.us, '/reɪ/');
  assert.equal(pNoisy.meanings.length, 1);
  assert.equal(pNoisy.examples.length, 1);

  // Unclosed <think> block returns null instead of parsing braces inside thinking
  assert.equal(defaults.parsePartialDictionaryJson('<think>considering {"word":"Ray"}'), null);

  // Multi-word phrase suppresses phonetic even if model outputs it
  const multiWord = defaults.parsePartialDictionaryJson(
    '{"word":"take it for granted","phonetic":{"us":"/teɪk ɪt/","uk":"/teɪk ɪt/"},"meanings":[{"pos":"phr.","zh":"认为理所当然"}]}',
    { isFinal: true }
  );
  assert.equal(multiWord.phonetic.us, '');
  assert.equal(multiWord.phonetic.uk, '');

  // Single alphanumeric/hyphenated token keeps phonetic
  const alnumWord = defaults.parsePartialDictionaryJson(
    '{"word":"web3","phonetic":{"us":"/web θriː/","uk":"/web θriː/"},"meanings":[{"pos":"n.","zh":"第三代互联网"}]}',
    { isFinal: true }
  );
  assert.equal(alnumWord.phonetic.us, '/web θriː/');
  assert.equal(alnumWord.phonetic.uk, '/web θriː/');

  const covidWord = defaults.parsePartialDictionaryJson(
    '{"word":"COVID-19","phonetic":{"us":"/ˌkoʊvɪd naɪnˈtiːn/","uk":"/ˌkəʊvɪd naɪnˈtiːn/"},"meanings":[{"pos":"n.","zh":"新冠病毒"}]}',
    { isFinal: true }
  );
  assert.equal(covidWord.phonetic.us, '/ˌkoʊvɪd naɪnˈtiːn/');
  assert.equal(covidWord.phonetic.uk, '/ˌkəʊvɪd naɪnˈtiːn/');

  // Partial JSON arrays must NEVER lose completed string elements during dangling-key cleanup
  const partialTips1 = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","tips":["tip1", "tip2"'
  );
  assert.deepEqual(partialTips1.tips, ['tip1', 'tip2']);

  const partialTips2 = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","tips":["tip1", "tip2", "tip3",'
  );
  assert.deepEqual(partialTips2.tips, ['tip1', 'tip2', 'tip3']);

  // Dangling keys inside objects (including objects nested inside arrays) are still cleaned up
  const danglingObjKey = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","phonetic":{"us":"/r/","uk"'
  );
  assert.equal(danglingObjKey.phonetic.us, '/r/');
  assert.equal(danglingObjKey.phonetic.uk, '');

  const danglingNestedObjKey = defaults.parsePartialDictionaryJson(
    '{"word":"resilient","meanings":[{"pos":"adj.","zh"'
  );
  assert.deepEqual(danglingNestedObjKey.meanings, [{ pos: 'adj.', zh: '' }]);
});

test('shared/text-metrics.js and shared/defaults.js cover empty/whitespace, escapes, malformed JSON, and utility helpers', () => {
  // Empty and whitespace-only inputs in text-metrics
  const emptyMetrics = textMetrics.analyzeTextMetrics('');
  assert.equal(emptyMetrics.nonWsCount, 0);
  assert.equal(emptyMetrics.latinLetterCount, 0);
  assert.equal(emptyMetrics.isForeign, false);

  const wsMetrics = textMetrics.analyzeTextMetrics('   \t\n\u3000\u200b  ');
  assert.equal(wsMetrics.nonWsCount, 0);
  assert.equal(wsMetrics.latinLetterCount, 0);

  const emptyVis = textMetrics.getSelectionActionVisibility('   ');
  assert.deepEqual(emptyVis, {
    isForeign: false,
    unitLength: 0,
    showRead: false,
    showDictionary: false,
    showTranslate: false,
    showSummary: false
  });

  // Latin-extended characters count toward latinLetterCount
  const cafeMetrics = textMetrics.analyzeTextMetrics('café résumé');
  assert.equal(cafeMetrics.latinLetterCount, 10);
  assert.equal(textMetrics.getSelectionActionVisibility('café').showDictionary, true);

  // defaults.js utility helpers
  assert.equal(defaults.normalizeEngine('system'), 'system');
  assert.equal(defaults.normalizeEngine('edge'), 'edge-direct');
  assert.equal(defaults.normalizeEngine('edge-direct'), 'edge-direct');
  assert.equal(defaults.normalizeEngine('unknown'), 'edge-direct');
  assert.equal(defaults.isEdgeEngine('system'), false);
  assert.equal(defaults.isEdgeEngine('edge'), true);
  assert.equal(defaults.sanitizeTextForTts('foo_bar＿baz'), 'foo bar baz');
  assert.equal(defaults.normalizeSelectedText('  hello\u00ad\u200b\n  world  '), 'hello world');

  // repairPartialJson / parsePartialDictionaryJson edge cases:
  // 1. Escaped quotes/backslashes, raw \r and \t inside strings
  const withEscapes = defaults.parsePartialDictionaryJson(
    '{"word":"quote","tips":["say \\"hi\\"\\\\ok","a\rb\tc"]}',
    { isFinal: true }
  );
  assert.equal(withEscapes.word, 'quote');
  assert.deepEqual(withEscapes.tips, ['say "hi"\\ok', 'a\rb\tc']);

  // 2. Truncated inside string ending with lone backslash or incomplete \uXX
  const trailingEscape = defaults.parsePartialDictionaryJson('{"word":"resilient","lemma":"abc\\');
  assert.equal(trailingEscape.word, 'resilient');
  assert.equal(trailingEscape.lemma, 'abc');

  const trailingUnicode = defaults.parsePartialDictionaryJson('{"word":"resilient","lemma":"abc\\u12');
  assert.equal(trailingUnicode.lemma, 'abc');

  // 3. Closed root with invalid JSON falls through to repair / returns null cleanly
  assert.equal(defaults.parsePartialDictionaryJson('{invalid json}'), null);
  assert.equal(defaults.parsePartialDictionaryJson('   '), null);
  assert.equal(defaults.parsePartialDictionaryJson('no braces here'), null);
});

test('lookupDictionaryStreamWithOpenAI enforces structured JSON prompt, length cap, and streams raw JSON', async () => {
  assert.ok(!/synonyms/i.test(llmClient.DEFAULT_DICTIONARY_SYSTEM_PROMPT));
  assert.equal(llmClient.DEFAULT_DICTIONARY_MAX_TOKENS, 1024);

  let capturedPayload = null;
  const fullJson = JSON.stringify({
    word: 'resilient',
    phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
    lemma: '',
    context_meaning: '具备容错能力的',
    meanings: [{ pos: 'adj.', zh: '有弹性的；有复原力的' }],
    tips: ['词根 re-(回)+sil(跳)→压下去还能弹回来'],
    examples: [
      { en: 'Our system is resilient against failures.', zh: '我们的系统能抵御故障。' },
      { en: 'Children are often very resilient.', zh: '孩子往往很有韧性。' }
    ]
  });
  const partA = fullJson.slice(0, 60);
  const partB = fullJson.slice(60);

  const mockFetch = async (_url, opts) => {
    capturedPayload = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: createSseStream([
        `data: ${JSON.stringify({ choices: [{ delta: { content: partA } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: partB } }] })}\n\n`,
        'data: [DONE]\n\n'
      ])
    };
  };

  const deltas = [];
  const res = await llmClient.lookupDictionaryStreamWithOpenAI({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test-key',
    model: 'gpt-4o-mini',
    text: 'resilient',
    context: 'The system is resilient against network failures.',
    onDelta: (d) => deltas.push(d),
    fetchImpl: mockFetch
  });

  assert.equal(capturedPayload.max_tokens, 1024);
  assert.equal(capturedPayload.temperature, 0.2);
  assert.equal(capturedPayload.stream, true);
  assert.match(capturedPayload.messages[1].content, /查询词：resilient/);
  assert.match(capturedPayload.messages[1].content, /所在原句：The system is resilient/);
  assert.equal(deltas.join(''), fullJson);
  assert.equal(res.dictionary.word, 'resilient');
  assert.equal(res.dictionary.examples.length, 2);
});

test('ReaderUI dictionary card renders streaming fields and enables example TTS only when complete', () => {
  const { document } = createFakeDom();
  const prevDoc = global.document;
  const prevWin = global.window;
  global.document = document;
  global.window = { innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false }) };

  try {
    const spokeWords = [];
    const spokeExamples = [];
    let closedCount = 0;

    const ui = new ReaderUI({
      onDictionarySpeakWord: (w) => spokeWords.push(w),
      onDictionarySpeakExample: (en, key) => spokeExamples.push({ en, key }),
      onDictionaryClose: () => {
        closedCount += 1;
      }
    });

    ui.showSelectionButton(100, 120, {
      showRead: false,
      showDictionary: true,
      showTranslate: false,
      showSummary: false
    });
    assert.equal(ui.els.selBtn.style.display, 'none');
    assert.equal(ui.els.selDictBtn.style.display, '');
    assert.equal(ui.els.selTranslateBtn.style.display, 'none');
    assert.equal(ui.els.selSummaryBtn.style.display, 'none');

    ui.showDictionaryCard({ word: 'resilient', anchorRect: { left: 100, top: 100, bottom: 120 } });
    assert.equal(ui.els.dictCard.classList.contains('visible'), true);
    assert.equal(ui.els.dictWord.textContent, 'resilient');

    // Streaming update: example 0 still incomplete -> button disabled
    ui.updateDictionaryCard({
      isStreaming: true,
      data: {
        word: 'resilient',
        phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
        lemma: '',
        context_meaning: '具备容错能力的',
        meanings: [{ pos: 'adj.', zh: '有复原力的' }],
        tips: ['词根记忆'],
        examples: [{ en: 'Our system is resil', zh: '', enComplete: false }]
      }
    });
    let exBtn = ui.els.dictBody.querySelector('[data-dict-speak-key]');
    assert.equal(exBtn.disabled, true);
    exBtn.click();
    assert.equal(spokeExamples.length, 0);

    // Final update: example 0 complete -> button enabled and click triggers TTS callback
    ui.updateDictionaryCard({
      isStreaming: false,
      data: {
        word: 'resilient',
        phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
        lemma: '',
        context_meaning: '具备容错能力的',
        meanings: [{ pos: 'adj.', zh: '有复原力的' }],
        tips: ['词根记忆'],
        examples: [{ en: 'Our system is resilient.', zh: '我们的系统很稳健。', enComplete: true }]
      }
    });
    exBtn = ui.els.dictBody.querySelector('[data-dict-speak-key]');
    assert.equal(exBtn.disabled, false);
    exBtn.click();
    assert.deepEqual(spokeExamples, [{ en: 'Our system is resilient.', key: 'example-0' }]);

    // Word speak button & close button
    ui.els.dictSpeakWordBtn.click();
    assert.deepEqual(spokeWords, ['resilient']);

    ui.setDictionarySpeakingKey('example-0');
    assert.equal(exBtn.classList.contains('speaking'), true);

    ui.els.dictCloseBtn.click();
    assert.equal(closedCount, 1);
    assert.equal(ui.els.dictCard.classList.contains('visible'), false);

    // Multi-word phrase must NOT display phonetic in UI even if passed in data
    ui.showDictionaryCard({ word: 'Ray cluster' });
    ui.updateDictionaryCard({
      isStreaming: false,
      data: {
        word: 'Ray cluster',
        phonetic: { us: '/reɪ ˈklʌstər/', uk: '/reɪ ˈklʌstər/' },
        meanings: [{ pos: 'phr.', zh: 'Ray 集群' }]
      }
    });
    assert.equal(ui.els.dictPhonetic.textContent, '');
  } finally {
    global.document = prevDoc;
    global.window = prevWin;
  }
});

test('main controller prefetches word Edge TTS in parallel without auto-playing, and plays word/examples only when clicked', async () => {
  const { document } = createFakeDom();
  const prefetchCalls = [];
  const spokeCalls = [];
  let stopCount = 0;

  let holdAudioEnd = false;
  let disconnectCount = 0;
  const speakingKeys = [];

  class MockEdgePlayer {
    unlock() {}
    stop() {
      stopCount += 1;
    }
    dispose() {}
    clearPrefetchCache() {}
    prefetch(text, options) {
      prefetchCalls.push({ text, voice: options.voice, rate: options.rate });
    }
    async speak(text, options, callbacks) {
      spokeCalls.push({ text, voice: options.voice, rate: options.rate });
      if (!holdAudioEnd) {
        callbacks && callbacks.onEnd && callbacks.onEnd();
      }
    }
  }

  let portOnMessage = null;
  let portPosted = [];
  const mockChrome = {
    storage: {
      sync: {
        get: (_keys, cb) =>
          cb &&
          cb({
            ttsEngine: 'edge-direct',
            edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
            rate: 1.5
          }),
        set: (_obj, cb) => cb && cb()
      },
      onChanged: { addListener() {} }
    },
    runtime: {
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage: (_msg, cb) => cb && cb({ ok: true, voices: defaults.EDGE_DEFAULT_VOICES }),
      connect: ({ name }) => {
        assert.equal(name, 'cr-llm-stream');
        return {
          onMessage: {
            addListener(fn) {
              portOnMessage = fn;
            }
          },
          onDisconnect: { addListener() {} },
          postMessage(msg) {
            portPosted.push(msg);
          },
          disconnect() {
            disconnectCount += 1;
          }
        };
      }
    }
  };

  let capturedUiCallbacks = null;
  const uiUpdates = [];
  class MockUI {
    constructor(cbs) {
      capturedUiCallbacks = cbs;
    }
    setVoices() {}
    syncSettings() {}
    hideSelectionButton() {}
    showToast() {}
    showDictionaryCard(opts) {
      uiUpdates.push({ type: 'show', ...opts });
    }
    updateDictionaryCard(opts) {
      uiUpdates.push({ type: 'update', ...opts });
    }
    setDictionarySpeakingKey(key) {
      speakingKeys.push(key);
    }
    hideDictionaryCard() {}
  }

  const fakeWin = {
    top: null,
    location: { hostname: 'example.com' },
    innerWidth: 1280,
    innerHeight: 800,
    getSelection: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  fakeWin.top = fakeWin;

  const ctrl = createReaderController({
    window: fakeWin,
    document,
    chrome: mockChrome,
    defaults,
    extractor: {
      extractFromSelection: () => [],
      extractFromElements: () => [],
      extractFromPlainText: () => [],
      extractAfterPosition: () => [],
      extractFullPageText: () => '',
      relocateSentenceSegments: () => [],
      buildDomRanges: () => []
    },
    splitter: { splitSentences: () => [] },
    Highlighter: class {
      clear() {}
    },
    EdgeAudioPlayer: MockEdgePlayer,
    ReaderUI: MockUI
  });

  // Trigger dictionary lookup
  const started = ctrl.startDictionaryLookup({
    word: 'resilient',
    contextSentence: 'The service is resilient to outages.'
  });
  assert.equal(started, true);

  // 1. Parallel Edge TTS prefetch fired silently for the word, WITHOUT auto-playing!
  assert.equal(prefetchCalls.length, 1);
  assert.equal(prefetchCalls[0].text, 'resilient');
  assert.equal(prefetchCalls[0].voice, 'en-US-JennyNeural');
  assert.equal(prefetchCalls[0].rate, 1.0);
  assert.equal(spokeCalls.length, 0);

  // 2. Parallel LLM stream request sent with task='dictionary' and context
  assert.equal(portPosted.length, 1);
  assert.deepEqual(portPosted[0], {
    task: 'dictionary',
    text: 'resilient',
    context: 'The service is resilient to outages.'
  });

  // 3. Simulate streaming JSON deltas + done
  portOnMessage({
    type: 'delta',
    delta: '{"word":"resilient","meanings":[{"pos":"adj.","zh":"有复原'
  });
  portOnMessage({
    type: 'done',
    dictionary: {
      word: 'resilient',
      phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
      lemma: '',
      context_meaning: '能抵御故障的',
      meanings: [{ pos: 'adj.', zh: '有复原力的' }],
      tips: ['词根记忆'],
      examples: [
        { en: 'Our system is resilient.', zh: '我们的系统很稳健。', enComplete: true }
      ]
    }
  });

  // Still 0 speak calls — nothing auto-played!
  assert.equal(spokeCalls.length, 0);
  assert.ok(uiUpdates.some((u) => u.type === 'update' && u.isStreaming === true));
  assert.ok(uiUpdates.some((u) => u.type === 'update' && u.isStreaming === false));

  // 4. User clicks the word speak button -> plays prefetched word audio
  capturedUiCallbacks.onDictionarySpeakWord('resilient');
  assert.equal(spokeCalls.length, 1);
  assert.equal(spokeCalls[0].text, 'resilient');
  assert.equal(spokeCalls[0].voice, 'en-US-JennyNeural');
  assert.equal(spokeCalls[0].rate, 1.0);

  // 5. User clicks the example speak button -> requests & plays example audio on demand
  capturedUiCallbacks.onDictionarySpeakExample('Our system is resilient.', 'example-0');
  assert.equal(spokeCalls.length, 2);
  assert.equal(spokeCalls[1].text, 'Our system is resilient.');
  assert.equal(spokeCalls[1].voice, 'en-US-JennyNeural');

  // Verify cancel disconnects active lookup, stops active dictionary audio, and clears speaking key
  holdAudioEnd = true;
  capturedUiCallbacks.onDictionarySpeakWord('resilient');
  ctrl.cancelDictionaryLookup();
  assert.equal(stopCount, 1);
  assert.equal(speakingKeys[speakingKeys.length - 1], '');
  ctrl.startDictionaryLookup({ word: 'resilient', contextSentence: '' });
  const beforeDisconnect = disconnectCount;
  ctrl.cancelDictionaryLookup();
  assert.equal(disconnectCount, beforeDisconnect + 1);
});

test('background cr-llm-stream handles task=dictionary and returns structured dictionary payload', async () => {
  let connectListener = null;
  const mockChrome = {
    runtime: {
      lastError: null,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
      onConnect: {
        addListener(fn) {
          connectListener = fn;
        }
      },
      getPlatformInfo: (cb) => cb && cb({ os: 'mac' })
    },
    storage: {
      sync: {
        get: (_keys, cb) =>
          cb({
            llmBaseUrl: 'https://api.openai.com/v1',
            llmModel: 'gpt-4o-mini',
            llmTemperature: 0.3,
            llmMaxTokens: 800
          })
      },
      local: {
        get: (_keys, cb) => cb({ cr_llm_api_key: 'sk-bg-test' })
      },
      session: {
        get: (_keys, cb) => cb({}),
        set: (_obj, cb) => cb && cb(),
        remove: (_keys, cb) => cb && cb()
      }
    },
    tabs: {
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
      query: (_q, cb) => cb && cb([])
    },
    windows: { onFocusChanged: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      update: (_id, _p, cb) => cb && cb(),
      onClicked: { addListener() {} }
    },
    tts: {
      stop() {},
      speak() {},
      getVoices: (cb) => cb([])
    }
  };

  const fullJson = JSON.stringify({
    word: 'ephemeral',
    phonetic: { us: '/ɪˈfemərəl/', uk: '/ɪˈfemərəl/' },
    lemma: '',
    context_meaning: '短暂的',
    meanings: [{ pos: 'adj.', zh: '短暂的；转瞬即逝的' }],
    tips: ['epi-(在…上)+hemera(一天)→只活一天的'],
    examples: [
      { en: 'Fame is often ephemeral in the digital age.', zh: '数字时代的名气往往转瞬即逝。' },
      { en: 'Spring blossoms are beautiful but ephemeral.', zh: '春花虽美却很短暂。' }
    ]
  });

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: createSseStream([
      `data: ${JSON.stringify({ choices: [{ delta: { content: fullJson } }] })}\n\n`,
      'data: [DONE]\n\n'
    ])
  });

  background.createBackgroundController({ chrome: mockChrome, fetch: mockFetch });
  assert.equal(typeof connectListener, 'function');

  let onPortMsg = null;
  const posted = [];
  let resolveDone;
  const donePromise = new Promise((r) => {
    resolveDone = r;
  });

  connectListener({
    name: 'cr-llm-stream',
    sender: { tab: { id: 1 }, frameId: 0 },
    onMessage: {
      addListener(fn) {
        onPortMsg = fn;
      }
    },
    onDisconnect: { addListener() {} },
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'done' || msg.type === 'error') resolveDone(msg);
    }
  });

  onPortMsg({ task: 'dictionary', text: 'ephemeral', context: 'Their success was ephemeral.' });
  const finalMsg = await donePromise;

  assert.equal(finalMsg.type, 'done');
  assert.equal(finalMsg.dictionary.word, 'ephemeral');
  assert.equal(finalMsg.dictionary.examples.length, 2);
  assert.ok(posted.some((m) => m.type === 'delta'));
});

test('EdgeAudioPlayer caches streamed example audio in proxy mode so clicking replay makes 0 extra TTS calls', async () => {
  let connectCount = 0;
  let playDecodedCount = 0;

  const mockChrome = {
    runtime: {
      connect({ name }) {
        assert.equal(name, 'cr-edge-tts');
        connectCount += 1;
        let msgListener = null;
        return {
          onMessage: {
            addListener(fn) {
              msgListener = fn;
            }
          },
          onDisconnect: { addListener() {} },
          disconnect() {
            disconnectCount += 1;
          },
          postMessage() {
            queueMicrotask(() => {
              msgListener({ type: 'audio', bytes: new Uint8Array([1, 2, 3, 4]) });
              msgListener({ type: 'done' });
            });
          }
        };
      }
    }
  };

  const player = new EdgeAudioPlayer({ chromeApi: mockChrome });
  player.useBackgroundProxy = true;
  player.mseSupported = false;
  player._playDecodedBytes = async (_token, bytes, _b, _v, _onWord, onEnd) => {
    playDecodedCount += 1;
    assert.equal(bytes.byteLength, 4);
    onEnd && onEnd();
  };

  const opts = { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0, volume: 1.0 };
  const sentence = 'Our system is resilient against network failures.';

  // 1st click: fetches via TTS stream and caches audio
  await new Promise((resolve) => {
    player.speak(sentence, opts, { onEnd: resolve });
  });
  assert.equal(connectCount, 1);
  assert.equal(playDecodedCount, 1);

  // 2nd click: plays straight from cache without requesting TTS again
  await new Promise((resolve) => {
    player.speak(sentence, opts, { onEnd: resolve });
  });
  assert.equal(connectCount, 1);
  assert.equal(playDecodedCount, 2);
});

test('extractCenteredSentence extracts bounded context sentences and centers long sentences around the selected word', () => {
  // Re-exported identically from shared/defaults.js
  assert.equal(typeof textMetrics.extractCenteredSentence, 'function');
  assert.equal(defaults.extractCenteredSentence, textMetrics.extractCenteredSentence);

  // English sentence boundaries (., !, ?) without splitting on version dots (v1.2)
  const para =
    'First sentence! Release v1.2 makes the system resilient against outages. Third sentence?';
  const word = 'resilient';
  const idx = para.indexOf(word);
  assert.equal(
    textMetrics.extractCenteredSentence(para, idx, idx + word.length, word),
    'Release v1.2 makes the system resilient against outages.'
  );

  // Newline and CJK punctuation boundaries (。, ！, ？)
  const cjkPara = '第一句。这里讨论 resilient 架构的容错能力！下一句？';
  const cjkIdx = cjkPara.indexOf('resilient');
  assert.equal(
    textMetrics.extractCenteredSentence(cjkPara, cjkIdx, cjkIdx + 9, 'resilient'),
    '这里讨论 resilient 架构的容错能力！'
  );

  const newlinePara = 'Line one\nThe service stays resilient under load\nLine three';
  const nlIdx = newlinePara.indexOf('resilient');
  assert.equal(
    textMetrics.extractCenteredSentence(newlinePara, nlIdx, nlIdx + 9, 'resilient'),
    'The service stays resilient under load'
  );

  // Long (>280 chars) sentence with selected word near the END -> centering window keeps the word
  const longPrefix = 'word '.repeat(75); // 375 chars
  const longNearEnd = `${longPrefix}makes the distributed system resilient today.`;
  const endIdx = longNearEnd.indexOf('resilient');
  const centeredEnd = textMetrics.extractCenteredSentence(
    longNearEnd,
    endIdx,
    endIdx + 9,
    'resilient'
  );
  assert.ok(centeredEnd.length <= 280, `expected <= 280 chars, got ${centeredEnd.length}`);
  assert.ok(centeredEnd.includes('resilient'), 'centered window near end must retain selected word');

  // Long (>280 chars) sentence with selected word in the MIDDLE -> centered around the word
  const longMid = `${'alpha '.repeat(40)}resilient ${'omega '.repeat(40)}`;
  const midIdx = longMid.indexOf('resilient');
  const centeredMid = textMetrics.extractCenteredSentence(
    longMid,
    midIdx,
    midIdx + 9,
    'resilient',
    100
  );
  assert.ok(centeredMid.length <= 100);
  assert.ok(centeredMid.includes('resilient'));
  assert.ok(centeredMid.includes('alpha'));
  assert.ok(centeredMid.includes('omega'));

  // Empty, whitespace-only, or sentence equal to selectedWord (case-insensitive) -> ''
  assert.equal(textMetrics.extractCenteredSentence('', 0, 0, 'resilient'), '');
  assert.equal(textMetrics.extractCenteredSentence('   ', 0, 3, 'resilient'), '');
  assert.equal(textMetrics.extractCenteredSentence('Resilient', 0, 9, 'resilient'), '');
  assert.equal(textMetrics.extractCenteredSentence('  RESILIENT  ', 2, 11, 'resilient'), '');

  // Clamped out-of-bounds indices
  const shortSent = 'A resilient system.';
  assert.equal(
    textMetrics.extractCenteredSentence(shortSent, -5, 999, 'resilient'),
    'A resilient system.'
  );
});

test('extractDomRangeContextSentence walks up to 6 ancestors for block context and delegates to extractCenteredSentence', () => {
  assert.equal(typeof textMetrics.extractDomRangeContextSentence, 'function');
  assert.equal(defaults.extractDomRangeContextSentence, textMetrics.extractDomRangeContextSentence);

  // Text node -> <span> -> <p> -> <div>
  const outerDiv = { tagName: 'DIV', textContent: 'Outer wrapper with lots of unrelated text.', parentElement: null };
  const pNode = {
    tagName: 'P',
    textContent: 'First sentence. Our distributed system is resilient against network partitions. Last sentence.',
    parentElement: outerDiv
  };
  const spanNode = { tagName: 'SPAN', textContent: 'resilient', parentElement: pNode };
  const textNode = { nodeType: 3, textContent: 'resilient', parentElement: spanNode };

  const extracted = textMetrics.extractDomRangeContextSentence(
    { commonAncestorContainer: textNode },
    'resilient'
  );
  assert.equal(extracted, 'Our distributed system is resilient against network partitions.');

  // Long (>280 chars) sentence inside <p> where selected word is near the end
  const longP = {
    tagName: 'P',
    textContent: `${'prefix '.repeat(50)}makes the cluster ephemeral in practice.`,
    parentElement: null
  };
  const longExtracted = textMetrics.extractDomRangeContextSentence(
    { commonAncestorContainer: longP },
    'ephemeral'
  );
  assert.ok(longExtracted.length <= 280);
  assert.ok(longExtracted.includes('ephemeral'));

  // Stops after 6 ancestor levels (7th level is not reached)
  let deepChain = { tagName: 'P', textContent: 'This sentence contains resilient clearly.', parentElement: null };
  for (let i = 0; i < 6; i++) {
    deepChain = { tagName: 'SPAN', textContent: 'resilient', parentElement: deepChain };
  }
  assert.equal(
    textMetrics.extractDomRangeContextSentence({ commonAncestorContainer: deepChain }, 'resilient'),
    ''
  );

  // Skips containers > 1600 chars
  const hugeP = {
    tagName: 'P',
    textContent: `${'a '.repeat(900)}resilient system.`,
    parentElement: null
  };
  assert.equal(
    textMetrics.extractDomRangeContextSentence({ commonAncestorContainer: hugeP }, 'resilient'),
    ''
  );

  // Guard cases: null range, empty word, word absent in container, throwing getter
  assert.equal(textMetrics.extractDomRangeContextSentence(null, 'resilient'), '');
  assert.equal(textMetrics.extractDomRangeContextSentence({ commonAncestorContainer: pNode }, ''), '');
  assert.equal(
    textMetrics.extractDomRangeContextSentence({ commonAncestorContainer: pNode }, 'nonexistent'),
    ''
  );
  const throwingRange = {
    get commonAncestorContainer() {
      throw new Error('detached');
    }
  };
  assert.equal(textMetrics.extractDomRangeContextSentence(throwingRange, 'resilient'), '');
});

test('resolveDictionaryVoice, resolveDictionaryRate, and resolveDictionaryMaxTokens enforce dictionary config rules', () => {
  // resolveDictionaryVoice
  assert.equal(defaults.resolveDictionaryVoice('en-US-AndrewNeural'), 'en-US-AndrewNeural');
  assert.equal(defaults.resolveDictionaryVoice('EN-GB-SoniaNeural'), 'EN-GB-SoniaNeural');
  assert.equal(defaults.resolveDictionaryVoice('  en-US-AriaNeural  '), 'en-US-AriaNeural');
  assert.equal(
    defaults.resolveDictionaryVoice('zh-CN-XiaoxiaoNeural'),
    defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE
  );
  assert.equal(
    defaults.resolveDictionaryVoice('ja-JP-NanamiNeural'),
    defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE
  );
  assert.equal(defaults.resolveDictionaryVoice(''), defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE);
  assert.equal(defaults.resolveDictionaryVoice(null), defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE);
  assert.equal(
    defaults.resolveDictionaryVoice(undefined),
    defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE
  );

  // resolveDictionaryRate
  assert.equal(defaults.resolveDictionaryRate('word', 1.5), 1.0);
  assert.equal(defaults.resolveDictionaryRate('word', 0.5), 1.0);
  assert.equal(defaults.resolveDictionaryRate('word', undefined), 1.0);
  assert.equal(defaults.resolveDictionaryRate('example-0', 1.5), 1.15);
  assert.equal(defaults.resolveDictionaryRate('example-0', 1.15), 1.15);
  assert.equal(defaults.resolveDictionaryRate('example-0', 1.05), 1.05);
  assert.equal(defaults.resolveDictionaryRate('example-0', 0.85), 0.85);
  assert.equal(defaults.resolveDictionaryRate('example-0', 0.5), 0.85);
  assert.equal(defaults.resolveDictionaryRate('example-0', undefined), 1.0);
  assert.equal(defaults.resolveDictionaryRate('example-0', 0), 1.0);
  assert.equal(defaults.resolveDictionaryRate('example-0', 'bad'), 1.0);

  // resolveDictionaryMaxTokens
  assert.equal(defaults.resolveDictionaryMaxTokens(800), 1024);
  assert.equal(defaults.resolveDictionaryMaxTokens(1024), 1024);
  assert.equal(defaults.resolveDictionaryMaxTokens(1500), 1500);
  assert.equal(defaults.resolveDictionaryMaxTokens(2048), 2048);
  assert.equal(defaults.resolveDictionaryMaxTokens(4096), 2048);
  assert.equal(defaults.resolveDictionaryMaxTokens(undefined), 1024);
  assert.equal(defaults.resolveDictionaryMaxTokens(0), 1024);
  assert.equal(defaults.resolveDictionaryMaxTokens('invalid'), 1024);
  assert.equal(defaults.resolveDictionaryMaxTokens(600, 512), 600);
  assert.equal(defaults.resolveDictionaryMaxTokens(300, 512), 512);
});
