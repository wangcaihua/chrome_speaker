import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';

const { SystemSpeechPlayer } = loadSrcModule('system-tts');

function installSpeechEnv({
  voices = [],
  speakImpl = null,
  cancelImpl = null,
  utteranceThrows = null,
  withEvents = true
} = {}) {
  const prevWindow = globalThis.window;
  const prevUtterance = globalThis.SpeechSynthesisUtterance;

  const spoken = [];
  let cancelCalls = 0;
  const listeners = new Map();

  class FakeUtterance {
    constructor(text) {
      if (utteranceThrows) throw utteranceThrows;
      this.text = text;
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.lang = '';
      this.voice = null;
      this.onboundary = null;
      this.onend = null;
      this.onerror = null;
    }
  }

  const speechSynthesis = {
    getVoices: () => voices,
    speak: (u) => {
      spoken.push(u);
      if (speakImpl) speakImpl(u);
    },
    cancel: () => {
      cancelCalls += 1;
      if (cancelImpl) cancelImpl();
    }
  };

  if (withEvents) {
    speechSynthesis.addEventListener = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    };
    speechSynthesis.removeEventListener = (type, fn) => {
      listeners.get(type)?.delete(fn);
    };
  }

  globalThis.window = { speechSynthesis };
  globalThis.SpeechSynthesisUtterance = FakeUtterance;

  return {
    spoken,
    getCancelCalls: () => cancelCalls,
    emitVoicesChanged: () => {
      for (const fn of listeners.get('voiceschanged') || []) fn();
    },
    listenerCount: () => (listeners.get('voiceschanged') ? listeners.get('voiceschanged').size : 0),
    restore: () => {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
      if (prevUtterance === undefined) delete globalThis.SpeechSynthesisUtterance;
      else globalThis.SpeechSynthesisUtterance = prevUtterance;
    }
  };
}

test('SystemSpeechPlayer handles unsupported environment gracefully', () => {
  const prevWindow = globalThis.window;
  delete globalThis.window;
  try {
    const player = new SystemSpeechPlayer();
    assert.equal(player.isSupported(), false);
    assert.deepEqual(player.getVoices(), []);
    const unsub = player.onVoicesChanged(() => {});
    assert.equal(typeof unsub, 'function');
    unsub();

    let errMsg = '';
    player.speak('hello', {}, { onError: (e) => { errMsg = e.message; } });
    assert.match(errMsg, /不支持系统离线语音/);
    player.stop();
  } finally {
    if (prevWindow !== undefined) globalThis.window = prevWindow;
  }
});

test('SystemSpeechPlayer getVoices and onVoicesChanged subscribe/unsubscribe', () => {
  const env = installSpeechEnv({
    voices: [
      { name: 'Ting-Ting', lang: 'zh-CN' },
      { name: 'PlainVoice', lang: '' }
    ]
  });
  try {
    const player = new SystemSpeechPlayer();
    assert.equal(player.isSupported(), true);
    assert.deepEqual(player.getVoices(), [
      { voiceName: 'Ting-Ting', label: 'Ting-Ting (zh-CN)', lang: 'zh-CN' },
      { voiceName: 'PlainVoice', label: 'PlainVoice', lang: '' }
    ]);

    let changed = 0;
    const unsub = player.onVoicesChanged(() => { changed += 1; });
    assert.equal(env.listenerCount(), 1);
    env.emitVoicesChanged();
    assert.equal(changed, 1);
    unsub();
    assert.equal(env.listenerCount(), 0);
  } finally {
    env.restore();
  }
});

test('SystemSpeechPlayer onVoicesChanged returns noop when addEventListener is unavailable', () => {
  const env = installSpeechEnv({ voices: null, withEvents: false });
  try {
    const player = new SystemSpeechPlayer();
    assert.deepEqual(player.getVoices(), []);
    const unsub = player.onVoicesChanged(() => {});
    unsub();
  } finally {
    env.restore();
  }
});

test('SystemSpeechPlayer speak clamps params, selects voice, fires onWord/onEnd, and ignores stale callbacks', () => {
  const voiceObj = { name: 'Samantha', lang: 'en-US' };
  const env = installSpeechEnv({ voices: [voiceObj] });
  try {
    const player = new SystemSpeechPlayer();
    const words = [];
    let ended = 0;

    player.speak(
      'Hello world',
      { voiceName: 'Samantha', rate: 5.0, pitch: 0.1, volume: 2.0 },
      {
        onWord: (idx, len) => words.push([idx, len]),
        onEnd: () => { ended += 1; }
      }
    );

    assert.equal(env.spoken.length, 1);
    const u = env.spoken[0];
    assert.equal(u.rate, 2.0);
    assert.equal(u.pitch, 0.5);
    assert.equal(u.volume, 1.0);
    assert.equal(u.voice, voiceObj);

    u.onboundary({ charIndex: 0, charLength: 5 });
    u.onboundary({ charIndex: 'bad', charLength: 0 });
    assert.deepEqual(words, [[0, 5], [0, 1]]);

    u.onend();
    assert.equal(ended, 1);

    // Stop invalidates previous utterance callbacks
    player.speak('Second', {}, { onWord: () => words.push(['stale']), onEnd: () => { ended += 1; } });
    const u2 = env.spoken[1];
    player.stop();
    u2.onboundary({ charIndex: 1, charLength: 2 });
    u2.onend();
    u2.onerror({ error: 'synthesis-failed' });
    assert.equal(ended, 1);
    assert.equal(words.length, 2);
  } finally {
    env.restore();
  }
});

test('SystemSpeechPlayer handles onerror canceled/interrupted vs real error and cancel() throw', () => {
  const env = installSpeechEnv({
    cancelImpl: () => { throw new Error('cancel boom'); }
  });
  try {
    const player = new SystemSpeechPlayer();
    const errors = [];

    player.speak('Test error', {}, { onError: (e) => errors.push(e.message) });
    env.spoken[0].onerror({ error: 'canceled' });
    assert.equal(errors.length, 0);

    player.speak('Test interrupted', {}, { onError: (e) => errors.push(e.message) });
    env.spoken[1].onerror({ error: 'interrupted' });
    assert.equal(errors.length, 0);

    player.speak('Test real error', {}, { onError: (e) => errors.push(e.message) });
    env.spoken[2].onerror({ error: 'audio-busy' });
    assert.equal(errors[0], '系统语音错误: audio-busy');

    player.speak('Test empty error', {}, { onError: (e) => errors.push(e.message) });
    env.spoken[3].onerror({});
    assert.equal(errors[1], '系统语音播放失败');
  } finally {
    env.restore();
  }
});

test('P1-3: SystemSpeechPlayer holds activeUtterance reference for GC protection until onend/onerror/stop', () => {
  const env = installSpeechEnv();
  try {
    const player = new SystemSpeechPlayer();
    assert.equal(player.activeUtterance, null);

    player.speak('GC protection test', {}, {});
    assert.equal(player.activeUtterance, env.spoken[0], 'Must retain utterance reference while speaking');

    env.spoken[0].onend();
    assert.equal(player.activeUtterance, null, 'Must release utterance reference on onend');

    player.speak('Error release test', {}, {});
    assert.equal(player.activeUtterance, env.spoken[1]);
    env.spoken[1].onerror({ error: 'canceled' });
    assert.equal(player.activeUtterance, null, 'Must release utterance reference on onerror');

    player.speak('Stop release test', {}, {});
    assert.equal(player.activeUtterance, env.spoken[2]);
    player.stop();
    assert.equal(player.activeUtterance, null, 'Must release utterance reference on stop');
  } finally {
    env.restore();
  }
});

test('P1-3: SystemSpeechPlayer intercepts empty/whitespace text and triggers onEnd asynchronously', async () => {
  const env = installSpeechEnv();
  try {
    const player = new SystemSpeechPlayer();
    let ended = 0;

    player.speak('   \n\t  ', {}, { onEnd: () => { ended += 1; } });
    assert.equal(env.spoken.length, 0, 'Empty/whitespace text must not invoke speechSynthesis.speak');
    assert.equal(ended, 0, 'onEnd should be triggered asynchronously');

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ended, 1);

    // If stop() is called immediately, deferred onEnd must not fire
    player.speak('', {}, { onEnd: () => { ended += 1; } });
    player.stop();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ended, 1);
  } finally {
    env.restore();
  }
});

test('P1-3: SystemSpeechPlayer catches SpeechSynthesisUtterance constructor and speak() throws', () => {
  const env1 = installSpeechEnv({ utteranceThrows: new Error('ctor boom') });
  try {
    const player = new SystemSpeechPlayer();
    let caught = null;
    player.speak('Hello', {}, { onError: (e) => { caught = e; } });
    assert.ok(caught);
    assert.match(caught.message, /ctor boom/);
    assert.equal(player.activeUtterance, null);
  } finally {
    env1.restore();
  }

  const env2 = installSpeechEnv({ speakImpl: () => { throw new Error('speak boom'); } });
  try {
    const player = new SystemSpeechPlayer();
    let caught = null;
    player.speak('Hello', {}, { onError: (e) => { caught = e; } });
    assert.ok(caught);
    assert.match(caught.message, /speak boom/);
    assert.equal(player.activeUtterance, null);
  } finally {
    env2.restore();
  }
});

test('P1-3: SystemSpeechPlayer watchdog cancels hung utterance and fires onError', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = installSpeechEnv();
  try {
    const player = new SystemSpeechPlayer();
    const errors = [];
    let ended = 0;

    // 1. Custom watchdogMs
    player.speak(
      'Short hung sentence',
      { rate: 1.0, watchdogMs: 500 },
      {
        onError: (e) => errors.push(e.message),
        onEnd: () => { ended += 1; }
      }
    );
    const cancelsBefore = env.getCancelCalls();
    t.mock.timers.tick(499);
    assert.equal(errors.length, 0);

    t.mock.timers.tick(1);
    assert.equal(errors.length, 1);
    assert.equal(env.getCancelCalls(), cancelsBefore + 1);
    assert.equal(player.activeUtterance, null);

    // Late onend after watchdog fired must be ignored
    env.spoken[0].onend();
    assert.equal(ended, 0);

    // 2. Default calculated watchdog >= 15000ms (and scales with text.length * 600 / rate)
    const longText = 'a'.repeat(50); // 50 * 600 / 1.0 = 30000ms
    player.speak(longText, { rate: 1.0 }, { onError: (e) => errors.push(e.message) });
    t.mock.timers.tick(29999);
    assert.equal(errors.length, 1);
    t.mock.timers.tick(1);
    assert.equal(errors.length, 2);

    // 3. Normal onend clears watchdog
    player.speak('Completes in time', { watchdogMs: 500 }, { onError: (e) => errors.push(e.message) });
    env.spoken[2].onend();
    t.mock.timers.tick(1000);
    assert.equal(errors.length, 2);

    // 4. stop() clears watchdog
    player.speak('Stopped in time', { watchdogMs: 500 }, { onError: (e) => errors.push(e.message) });
    player.stop();
    t.mock.timers.tick(1000);
    assert.equal(errors.length, 2);
  } finally {
    env.restore();
  }
});

test('P1-2: SystemSpeechPlayer speak() sets utterance.lang when options.lang is provided', () => {
  const env = installSpeechEnv();
  try {
    const player = new SystemSpeechPlayer();
    player.speak('Hello world', { lang: 'en-US' }, {});
    assert.equal(env.spoken.length, 1);
    assert.equal(env.spoken[0].lang, 'en-US');

    player.speak('你好世界', {}, {});
    assert.equal(env.spoken.length, 2);
    assert.equal(env.spoken[1].lang, '');
    player.stop();
  } finally {
    env.restore();
  }
});
