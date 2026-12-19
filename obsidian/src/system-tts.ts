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
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private clearActiveState(): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.activeUtterance = null;
  }

  private cancelSpeech(): void {
    if (!this.isSupported()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }

  isSupported(): boolean {
    return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined';
  }

  getVoices(): SystemVoiceOption[] {
    if (!this.isSupported()) return [];
    return (window.speechSynthesis.getVoices() || []).map((v) => ({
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
    this.clearActiveState();
    this.cancelSpeech();
  }

  speak(
    text: string,
    options: {
      voiceName?: string;
      lang?: string;
      rate?: number;
      pitch?: number;
      volume?: number;
      watchdogMs?: number;
    },
    callbacks: SystemSpeakCallbacks = {}
  ): void {
    this.stop();
    if (!this.isSupported()) {
      callbacks.onError?.(new Error('当前环境不支持系统离线语音'));
      return;
    }

    const token = this.activeToken;
    if (!text || !text.trim()) {
      queueMicrotask(() => {
        if (token === this.activeToken) callbacks.onEnd?.();
      });
      return;
    }

    const rate = Math.max(0.5, Math.min(2.0, Number(options.rate) || 1.0));
    const pitch = Math.max(0.5, Math.min(2.0, Number(options.pitch) || 1.0));
    const volume = Math.max(0, Math.min(1, options.volume ?? 1.0));

    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = rate;
      utterance.pitch = pitch;
      utterance.volume = volume;
      if (options.lang) utterance.lang = options.lang;
      if (options.voiceName) {
        const matched = (window.speechSynthesis.getVoices() || []).find((v) => v.name === options.voiceName);
        if (matched) utterance.voice = matched;
      }

      utterance.onboundary = (ev: SpeechSynthesisEvent) => {
        if (token !== this.activeToken) return;
        const charIndex = typeof ev.charIndex === 'number' ? ev.charIndex : 0;
        const charLength = typeof ev.charLength === 'number' && ev.charLength > 0 ? ev.charLength : 1;
        callbacks.onWord?.(charIndex, charLength);
      };
      utterance.onend = () => {
        if (token !== this.activeToken) return;
        this.clearActiveState();
        callbacks.onEnd?.();
      };
      utterance.onerror = (ev: SpeechSynthesisErrorEvent) => {
        if (token !== this.activeToken) return;
        this.clearActiveState();
        if (ev.error === 'canceled' || ev.error === 'interrupted') return;
        callbacks.onError?.(new Error(ev.error ? `系统语音错误: ${ev.error}` : '系统语音播放失败'));
      };

      this.activeUtterance = utterance;
      const timeoutMs =
        typeof options.watchdogMs === 'number' && Number.isFinite(options.watchdogMs) && options.watchdogMs > 0
          ? options.watchdogMs
          : Math.max(15000, Math.ceil((text.length * 600) / rate));

      this.watchdogTimer = setTimeout(() => {
        if (token !== this.activeToken) return;
        this.activeToken += 1;
        this.clearActiveState();
        this.cancelSpeech();
        callbacks.onError?.(new Error('系统语音播报超时'));
      }, timeoutMs);

      window.speechSynthesis.speak(utterance);
    } catch (err: any) {
      this.clearActiveState();
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err || '系统语音播放失败')));
    }
  }
}
