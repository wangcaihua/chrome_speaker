export class FakeEl {
  constructor(tag = 'div', opts = {}) {
    this.tag = tag;
    this.textContent = opts.text || '';
    this.className = opts.cls || '';
    this.children = [];
    this.listeners = new Map();
    this.style = {};
    this.rows = 0;
    this.type = 'text';
  }
  empty() {
    this.children = [];
    this.textContent = '';
  }
  createEl(tag, opts = {}) {
    const child = new FakeEl(tag, opts);
    this.children.push(child);
    return child;
  }
  createDiv(opts = {}) {
    return this.createEl('div', opts);
  }
  createSpan(opts = {}) {
    return this.createEl('span', opts);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  async click() {
    for (const fn of this.listeners.get('click') || []) await fn();
  }
}

export function createObsidianMock({
  notices = [],
  settingsCreated = [],
  menus = [],
  delegateDomEvents = false,
  forbidRawStatusBarListener = !delegateDomEvents
} = {}) {
  class FakeMarkdownView {
    constructor(opts = {}) {
      this._mode = opts.mode || 'source';
      this.file = opts.file !== undefined ? opts.file : { path: 'note-a.md' };
      this.editor =
        opts.editor !== undefined
          ? opts.editor
          : {
              cm: opts.cm || null,
              getSelection: () => opts.selectionText || '',
              getValue: () => opts.fullText || ''
            };
      this.previewMode = opts.previewMode || { containerEl: null };
      if (opts.containerEl) this.containerEl = opts.containerEl;
      this._actions = [];
      this._actionDoc = opts.actionDoc || null;
    }
    getMode() {
      return this._mode;
    }
    addAction(icon, title, cb) {
      if (this._actionDoc) {
        const btn = this._actionDoc.createElement('button');
        btn.icon = icon;
        btn.title = title;
        btn.isConnected = true;
        btn._onClick = cb;
        btn.getBoundingClientRect = () => ({ left: 500, top: 20, right: 528, bottom: 44, width: 28, height: 24 });
        btn.remove = () => {
          btn.isConnected = false;
        };
        this._actions.push(btn);
        return btn;
      }
      const btn = {
        icon,
        title,
        cb,
        isConnected: true,
        removed: false,
        remove() {
          this.removed = true;
          this.isConnected = false;
        }
      };
      this._actions.push(btn);
      return btn;
    }
  }

  class FakeNotice {
    constructor(message) {
      this.message = message;
      notices.push(message);
    }
  }

  class FakePlugin {
    constructor(app) {
      this.app = app;
      this._savedData = null;
      this._domEvents = [];
      this._events = [];
      this._commands = [];
      this._extensions = [];
      this._ribbonCb = null;
      this._statusBarEl = null;
      this._failSave = false;
    }
    registerEditorExtension(ext) {
      this._extensions.push(ext);
    }
    addStatusBarItem() {
      const el = {
        style: {},
        classes: [],
        attrs: {},
        text: '',
        addClass(c) {
          this.classes.push(c);
        },
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        setText(t) {
          this.text = t;
        }
      };
      if (forbidRawStatusBarListener) {
        el.addEventListener = () => {
          throw new Error('Should use registerDomEvent instead of raw addEventListener');
        };
      }
      this._statusBarEl = el;
      return el;
    }
    registerEvent(ev) {
      this._events.push(ev);
    }
    registerDomEvent(target, event, cb, options) {
      this._domEvents.push({ target, event, cb, options });
      if (delegateDomEvents && target && typeof target.addEventListener === 'function') {
        target.addEventListener(event, cb, options);
      }
    }
    addSettingTab() {}
    addRibbonIcon(_icon, _title, cb) {
      this._ribbonCb = cb;
    }
    addCommand(cmd) {
      this._commands.push(cmd);
    }
    async loadData() {
      return this._savedData;
    }
    async saveData(data) {
      if (this._failSave) throw new Error('disk write failed');
      this._savedData = data;
    }
  }

  class FakePluginSettingTab {
    constructor(app, plugin) {
      this.app = app;
      this.plugin = plugin;
      this.containerEl = new FakeEl('div');
    }
  }

  class FakeSetting {
    constructor(containerEl) {
      this.containerEl = containerEl;
      this.name = '';
      this.desc = '';
      this.descEl = new FakeEl('div');
      this.dropdowns = [];
      this.buttons = [];
      this.sliders = [];
      this.toggles = [];
      this.texts = [];
      this.textAreas = [];
      settingsCreated.push(this);
    }
    setName(name) {
      this.name = name;
      return this;
    }
    setDesc(desc) {
      this.desc = desc;
      return this;
    }
    _bindControl(arr, cb, extra = {}) {
      const ctrl = {
        value: extra.initVal ?? '',
        _onChange: null,
        ...extra,
        setValue(v) {
          this.value = v;
          return this;
        },
        onChange(fn) {
          this._onChange = fn;
          return this;
        },
        async trigger(v) {
          this.value = v;
          if (this._onChange) await this._onChange(v);
        }
      };
      arr.push(ctrl);
      cb(ctrl);
      return this;
    }
    addDropdown(cb) {
      return this._bindControl(this.dropdowns, cb, {
        options: [],
        addOption(val, label) {
          this.options.push({ val, label });
          return this;
        }
      });
    }
    addButton(cb) {
      const btn = {
        text: '',
        disabled: false,
        disabledHistory: [],
        _onClick: null,
        setButtonText(t) {
          this.text = t;
          return this;
        },
        setDisabled(v) {
          this.disabled = v;
          this.disabledHistory.push(v);
          return this;
        },
        onClick(fn) {
          this._onClick = fn;
          return this;
        },
        async click() {
          if (this._onClick) await this._onClick();
        }
      };
      this.buttons.push(btn);
      cb(btn);
      return this;
    }
    addSlider(cb) {
      return this._bindControl(this.sliders, cb, {
        initVal: 0,
        limits: null,
        dynamicTooltip: false,
        setLimits(min, max, step) {
          this.limits = { min, max, step };
          return this;
        },
        setDynamicTooltip() {
          this.dynamicTooltip = true;
          return this;
        }
      });
    }
    addToggle(cb) {
      return this._bindControl(this.toggles, cb, { initVal: false });
    }
    addText(cb) {
      return this._bindControl(this.texts, cb, {
        inputEl: new FakeEl('input'),
        placeholder: '',
        setPlaceholder(p) {
          this.placeholder = p;
          return this;
        }
      });
    }
    addTextArea(cb) {
      return this._bindControl(this.textAreas, cb, { inputEl: new FakeEl('textarea') });
    }
  }

  class FakeMenu {
    static instances = menus;
    constructor() {
      this.items = [];
      this.shownAt = null;
      menus.push(this);
    }
    addSeparator() {
      this.items.push({ separator: true });
      return this;
    }
    addItem(cb) {
      const item = {
        title: '',
        icon: '',
        onClickFn: null,
        setTitle(t) {
          this.title = t;
          return this;
        },
        setIcon(i) {
          this.icon = i;
          return this;
        },
        onClick(fn) {
          this.onClickFn = fn;
          return this;
        }
      };
      cb(item);
      this.items.push(item);
      return this;
    }
    showAtMouseEvent(evt) {
      this.shownAt = evt;
    }
  }

  const obsidianStub = {
    App: class {},
    MarkdownView: FakeMarkdownView,
    Notice: FakeNotice,
    Plugin: FakePlugin,
    PluginSettingTab: FakePluginSettingTab,
    Setting: FakeSetting,
    Menu: FakeMenu,
    Editor: class {}
  };

  return {
    notices,
    settingsCreated,
    menus,
    findSetting: (name) => settingsCreated.findLast((s) => s.name === name),
    FakeMarkdownView,
    FakeNotice,
    FakePlugin,
    FakePluginSettingTab,
    FakeSetting,
    FakeMenu,
    obsidianStub
  };
}

export const cmViewStub = {
  EditorView: {
    decorations: { from: () => ({}) },
    scrollIntoView: (pos, opts) => ({ pos, opts })
  },
  Decoration: {
    none: {},
    mark: (spec) => spec
  }
};

export const cmStateStub = {
  StateEffect: { define: () => ({ of: (v) => ({ value: v, is: () => true }) }) },
  StateField: { define: (spec) => spec },
  RangeSetBuilder: class {
    add() {}
    finish() {
      return {};
    }
  }
};

export function createStubCm6View(docText, selFrom = 0, selTo = 0) {
  const dispatches = [];
  return {
    state: {
      doc: {
        toString: () => docText,
        length: docText.length,
        lineAt: (pos) => {
          const clamped = Math.max(0, Math.min(pos, docText.length));
          const prevNl = docText.lastIndexOf('\n', clamped - 1);
          const from = prevNl === -1 ? 0 : prevNl + 1;
          const nextNl = docText.indexOf('\n', clamped);
          const to = nextNl === -1 ? docText.length : nextNl;
          return { from, to, text: docText.slice(from, to) };
        }
      },
      selection: {
        main: { from: selFrom, to: selTo, empty: selFrom === selTo }
      },
      sliceDoc: (from, to) => docText.slice(from, to)
    },
    coordsAtPos: () => ({ left: 10, right: 100, top: 20, bottom: 40 }),
    dispatches,
    dispatch: (tr) => {
      dispatches.push(tr);
    }
  };
}

export function collectCm6Decorations(state, field) {
  const decos = state.field(field);
  const out = [];
  const iter = decos.iter();
  while (iter.value) {
    out.push({ from: iter.from, to: iter.to, className: iter.value.spec?.class });
    iter.next();
  }
  return out;
}

export function createRealCm6View(
  EditorState,
  field,
  docText,
  { selFrom = 0, selTo = 0, isConnected = true, throwOnDispatch = false, filterEffects = false } = {}
) {
  let state = EditorState.create({
    doc: docText,
    selection: { anchor: selFrom, head: selTo },
    extensions: [field]
  });
  const dispatches = [];
  const view = {
    dom: isConnected === null ? null : { isConnected },
    get state() {
      return state;
    },
    dispatch(spec) {
      dispatches.push(spec);
      if (throwOnDispatch) throw new Error('View is destroyed');
      if (filterEffects) {
        const raw = Array.isArray(spec.effects) ? spec.effects : spec.effects ? [spec.effects] : [];
        state = state.update({ effects: raw.filter((e) => e && e.is) }).state;
        return;
      }
      const tr = state.update(spec);
      state = tr.state;
      return tr;
    },
    getDecorations() {
      return collectCm6Decorations(state, field);
    },
    dispatches
  };
  return view;
}

export function createSseFetchMock(chunks, { failAfter = null } = {}) {
  const encoder = new TextEncoder();
  let idx = 0;
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        return {
          async read() {
            if (idx < chunks.length) {
              const delta = chunks[idx++];
              const line = `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`;
              return { value: encoder.encode(line), done: false };
            }
            if (failAfter) throw failAfter;
            return { value: undefined, done: true };
          }
        };
      }
    }
  });
}

export function createNoopHighlighters() {
  const noop = () => {};
  return {
    cm6Highlighter: {
      applyTheme: noop,
      setAutoCenter: noop,
      startWatchingUserScroll: noop,
      stopWatchingUserScroll: noop,
      clear: noop,
      dispose: noop
    },
    previewHighlighter: {
      applyTheme: noop,
      setAutoCenter: noop,
      startWatchingUserScroll: noop,
      stopWatchingUserScroll: noop,
      clear: noop
    }
  };
}
