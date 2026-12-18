import https from 'node:https';
import WsLib from 'ws';
import { ChromeReaderEdgeProtocol } from './shared-bridge';

function bufferToArrayBuffer(data: WsLib.RawData): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  const buf = Array.isArray(data)
    ? Buffer.concat(data)
    : Buffer.isBuffer(data)
      ? data
      : Buffer.from(data as any);
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

/**
 * Browser-WebSocket-compatible wrapper around Node's `ws` library that injects
 * the Edge ReadAloud headers directly at handshake time (replacing Chrome's DNR rules).
 */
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
  private closeFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string) {
    const muid =
      typeof ChromeReaderEdgeProtocol.randomHexUpper === 'function'
        ? ChromeReaderEdgeProtocol.randomHexUpper(16)
        : Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16))
            .join('')
            .toUpperCase();

    const headers: Record<string, string> = {
      'User-Agent': ChromeReaderEdgeProtocol.EDGE_USER_AGENT,
      Origin: ChromeReaderEdgeProtocol.EDGE_ORIGIN,
      Cookie: `muid=${muid};`,
      Pragma: 'no-cache',
      'Cache-Control': 'no-cache'
    };

    this.socket = new WsLib(url, { headers, handshakeTimeout: 8000 });

    this.socket.on('open', () => {
      this.onopen && this.onopen({ type: 'open' });
    });

    this.socket.on('message', (data: WsLib.RawData, isBinary: boolean) => {
      if (!this.onmessage) return;
      if (isBinary) {
        this.onmessage({ data: bufferToArrayBuffer(data) });
      } else {
        const text =
          typeof data === 'string'
            ? data
            : Buffer.isBuffer(data)
              ? data.toString('utf8')
              : Array.isArray(data)
                ? Buffer.concat(data).toString('utf8')
                : Buffer.from(data as ArrayBuffer).toString('utf8');
        this.onmessage({ data: text });
      }
    });

    this.socket.on('error', (err: Error) => {
      this.onerror && this.onerror({ type: 'error', error: err, message: err.message });
    });

    this.socket.on('close', (code: number, reasonBuf: Buffer) => {
      if (this.closeFallbackTimer) {
        clearTimeout(this.closeFallbackTimer);
        this.closeFallbackTimer = null;
      }
      const reason = reasonBuf ? reasonBuf.toString('utf8') : '';
      this.onclose && this.onclose({ code: code || 0, reason });
    });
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
        this.socket.terminate();
      } else if (this.socket.readyState === WsLib.OPEN) {
        this.socket.close(code, reason);
        if (this.closeFallbackTimer) {
          clearTimeout(this.closeFallbackTimer);
        }
        this.closeFallbackTimer = setTimeout(() => {
          this.closeFallbackTimer = null;
          try {
            if (this.socket.readyState !== WsLib.CLOSED) {
              this.socket.terminate();
            }
          } catch {
            // Ignore
          }
        }, 1500);
      }
    } catch {
      try {
        this.socket.terminate();
      } catch {
        // Ignore
      }
    }
  }
}

/**
 * CORS-free Edge server clock calibration via Node https HEAD request.
 */
export function syncEdgeClockViaHttps(signal?: AbortSignal): Promise<number | null> {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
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
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(val);
    };

    const req = https.request(
      ChromeReaderEdgeProtocol.EDGE_CLOCK_URL || 'https://speech.platform.bing.com/',
      {
        method: 'HEAD',
        timeout: 3000,
        headers: {
          'User-Agent': ChromeReaderEdgeProtocol.EDGE_USER_AGENT
        }
      },
      (res) => {
        const dateHeader = res.headers.date;
        res.resume();
        if (!dateHeader) {
          finish(null);
          return;
        }
        const parsed = Date.parse(dateHeader);
        finish(Number.isFinite(parsed) ? parsed : null);
      }
    );

    const onAbort = () => {
      try {
        req.destroy();
      } catch {
        // Ignore
      }
      finish(null);
    };

    totalTimer = setTimeout(() => {
      try {
        req.destroy();
      } catch {
        // Ignore
      }
      finish(null);
    }, 3500);

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', (err) => {
      console.debug('[ObsidianReader] Edge clock sync error:', err?.message);
      finish(null);
    });
    req.end();
  });
}
