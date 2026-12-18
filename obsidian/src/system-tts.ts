export interface SystemVoiceOption {
  voiceName: string;
  label: string;
  lang: string;
}

export interface SystemSpeakCallbacks {
  onWord?: (charIndex: number, charLength: number) => void;
  onEnd?: () => void;
  onError?: (err: Error) => void;
}

/**
 * Offline system TTS fallback powered by Chromium's built-in Web Speech API
 * (replaces Chrome Extension's chrome.tts inside Obsidian Electron).
 */
export class SystemSpeechPlayer {
  private activeToken = 0;

  isSupported(): boolean {
    return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined';
  }

  getVoices(): SystemVoiceOption[] {
    if (!this.isSupported()) return [];
    const list = window.speechSynthesis.getVoices() || [];
    return list.map((v) => ({
      voiceName: v.name,
      label: v.lang ? `${v.name} (${v.lang})` : v.name,
      lang: v.lang || ''
    }));
  }

  onVoicesChanged(cb: () => void): () => void {
    if (!this.isSupported() || typeof window.speechSynthesis.addEventListener !== 'function') {
      return () => {};
    }
    const handler = () => cb();
    window.speechSynthesis.addEventListener('voiceschanged', handler);
    return () => {
      if (this.isSupported() && typeof window.speechSynthesis.removeEventListener === 'function') {
        window.speechSynthesis.removeEventListener('voiceschanged', handler);
      }
    };
  }

  stop(): void {
    this.activeToken += 1;
    if (this.isSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  speak(
    text: string,
    options: { voiceName?: string; rate?: number; pitch?: number; volume?: number },
    callbacks: SystemSpeakCallbacks = {}
  ): void {
    this.stop();
    if (!this.isSupported()) {
      callbacks.onError && callbacks.onError(new Error('当前环境不支持系统离线语音'));
      return;
    }

    const token = this.activeToken;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = Math.max(0.5, Math.min(2.0, Number(options.rate) || 1.0));
    utterance.pitch = Math.max(0.5, Math.min(2.0, Number(options.pitch) || 1.0));
    utterance.volume = Math.max(0, Math.min(1, options.volume ?? 1.0));

    if (options.voiceName) {
      const matched = (window.speechSynthesis.getVoices() || []).find(
        (v) => v.name === options.voiceName
      );
      if (matched) utterance.voice = matched;
    }

    utterance.onboundary = (ev: SpeechSynthesisEvent) => {
      if (token !== this.activeToken) return;
      const charIndex = typeof ev.charIndex === 'number' ? ev.charIndex : 0;
      const charLength =
        typeof ev.charLength === 'number' && ev.charLength > 0 ? ev.charLength : 1;
      callbacks.onWord && callbacks.onWord(charIndex, charLength);
    };

    utterance.onend = () => {
      if (token !== this.activeToken) return;
      callbacks.onEnd && callbacks.onEnd();
    };

    utterance.onerror = (ev: SpeechSynthesisErrorEvent) => {
      if (token !== this.activeToken) return;
      if (ev.error === 'canceled' || ev.error === 'interrupted') return;
      callbacks.onError &&
        callbacks.onError(new Error(ev.error ? `系统语音错误: ${ev.error}` : '系统语音播放失败'));
    };

    window.speechSynthesis.speak(utterance);
  }
}
