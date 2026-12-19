import https from 'node:https';
import WsLib from 'ws';
import { ChromeReaderEdgeProtocol } from './shared-bridge';

function rawDataToBuffer(data: WsLib.RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data as any);
}

function bufferToArrayBuffer(data: WsLib.RawData): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const buf = rawDataToBuffer(data);
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

export interface NodeEdgeWebSocketOptions {
  agent?: https.Agent | any;
  handshakeTimeout?: number;
}

export interface SyncEdgeClockOptions {
  signal?: AbortSignal;
  agent?: https.Agent | any;
}

function getConfiguredProxyUrl(): string {
  return (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ''
  ).trim();
}

function attachProxyHintIfNeeded(err: Error, hasCustomAgent: boolean, hasOpened: boolean): Error {
  if (hasCustomAgent || hasOpened) return err;
  const proxyUrl = getConfiguredProxyUrl();
  if (!proxyUrl) return err;
  const hint = `（检测到代理环境变量 ${proxyUrl}，Node WebSocket 默认不会自动使用系统代理；可传入自定义 agent 或切换系统离线语音）`;
  const wrapped = new Error(`${err.message || 'WebSocket handshake failed'} ${hint}`) as Error & {
    code?: string;
    cause?: unknown;
  };
  if ((err as any).code !== undefined) wrapped.code = (err as any).code;
  wrapped.cause = err;
  return wrapped;
}

export class NodeEdgeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  public binaryType = 'arraybuffer';
  public onopen: ((ev: any) => void) | null = null;
  public onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null = null;
  public onerror: ((ev: any) => void) | null = null;
  public onclose: ((ev: { code: number; reason: string }) => void) | null = null;

  private readonly socket: WsLib;
  private readonly hasCustomAgent: boolean;
  private hasOpened = false;
  private closeFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string, options: NodeEdgeWebSocketOptions = {}) {
    const muid =
      typeof ChromeReaderEdgeProtocol.randomHexUpper === 'function'
        ? ChromeReaderEdgeProtocol.randomHexUpper(16)
        : Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase();

    const wsOptions: WsLib.ClientOptions = {
      headers: {
        'User-Agent': ChromeReaderEdgeProtocol.EDGE_USER_AGENT,
        Origin: ChromeReaderEdgeProtocol.EDGE_ORIGIN,
        Cookie: `muid=${muid};`,
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache'
      },
      handshakeTimeout: options.handshakeTimeout ?? 8000
    };
    this.hasCustomAgent = Boolean(options.agent);
    if (options.agent) wsOptions.agent = options.agent;

    this.socket = new WsLib(url, wsOptions);

    this.socket.on('open', () => {
      this.hasOpened = true;
      this.onopen?.({ type: 'open' });
    });

    this.socket.on('message', (data: WsLib.RawData, isBinary: boolean) => {
      if (!this.onmessage) return;
      this.onmessage({
        data: isBinary
          ? bufferToArrayBuffer(data)
          : typeof data === 'string'
            ? data
            : rawDataToBuffer(data).toString('utf8')
      });
    });

    this.socket.on('error', (err: Error) => {
      this.clearCloseFallbackTimer();
      const finalErr = attachProxyHintIfNeeded(err, this.hasCustomAgent, this.hasOpened);
      this.onerror?.({ type: 'error', error: finalErr, message: finalErr.message });
    });

    this.socket.on('close', (code: number, reasonBuf: Buffer) => {
      this.clearCloseFallbackTimer();
      this.onclose?.({ code: code || 0, reason: reasonBuf ? reasonBuf.toString('utf8') : '' });
    });
  }

  private clearCloseFallbackTimer(): void {
    if (this.closeFallbackTimer) {
      clearTimeout(this.closeFallbackTimer);
      this.closeFallbackTimer = null;
    }
  }

  private armCloseFallbackTimer(): void {
    if (this.closeFallbackTimer) return;
    this.closeFallbackTimer = setTimeout(() => {
      this.closeFallbackTimer = null;
      this.terminateSafely();
    }, 1500);
  }

  private terminateSafely(): void {
    try {
      if (this.socket.readyState !== WsLib.CLOSED) this.socket.terminate();
    } catch {
      // Ignore
    }
  }

  get readyState(): number {
    return this.socket.readyState;
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.socket.send(data);
  }

  close(code?: number, reason?: string): void {
    try {
      if (this.socket.readyState === WsLib.CONNECTING) {
        this.clearCloseFallbackTimer();
        this.socket.terminate();
      } else if (this.socket.readyState === WsLib.OPEN) {
        this.socket.close(code, reason);
        this.armCloseFallbackTimer();
      } else if (this.socket.readyState === WsLib.CLOSING) {
        this.armCloseFallbackTimer();
      }
    } catch {
      this.clearCloseFallbackTimer();
      this.terminateSafely();
    }
  }
}

export function syncEdgeClockViaHttps(
  signalOrOptions?: AbortSignal | SyncEdgeClockOptions
): Promise<number | null> {
  const isAbortSignal =
    signalOrOptions &&
    typeof signalOrOptions === 'object' &&
    'aborted' in signalOrOptions &&
    typeof (signalOrOptions as AbortSignal).addEventListener === 'function';
  const signal = isAbortSignal
    ? (signalOrOptions as AbortSignal)
    : (signalOrOptions as SyncEdgeClockOptions | undefined)?.signal;
  const agent = isAbortSignal
    ? undefined
    : (signalOrOptions as SyncEdgeClockOptions | undefined)?.agent;

  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    let settled = false;
    let totalTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (val: number | null) => {
      if (settled) return;
      settled = true;
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      if (signal) signal.removeEventListener('abort', abortAndFinish);
      resolve(val);
    };

    const reqOptions: https.RequestOptions = {
      method: 'HEAD',
      timeout: 3000,
      headers: { 'User-Agent': ChromeReaderEdgeProtocol.EDGE_USER_AGENT }
    };
    if (agent) reqOptions.agent = agent;

    const req = https.request(
      ChromeReaderEdgeProtocol.EDGE_CLOCK_URL || 'https://speech.platform.bing.com/',
      reqOptions,
      (res) => {
        const dateHeader = res.headers.date;
        res.resume();
        const parsed = dateHeader ? Date.parse(dateHeader) : NaN;
        finish(Number.isFinite(parsed) ? parsed : null);
      }
    );

    const abortAndFinish = () => {
      try {
        req.destroy();
      } catch {
        // Ignore
      }
      finish(null);
    };

    totalTimer = setTimeout(abortAndFinish, 3500);
    if (signal) signal.addEventListener('abort', abortAndFinish, { once: true });
    req.on('timeout', abortAndFinish);
    req.on('error', (err) => {
      console.debug('[ObsidianReader] Edge clock sync error:', err?.message);
      finish(null);
    });
    req.end();
  });
}
