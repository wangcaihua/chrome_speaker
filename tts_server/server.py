# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "edge-tts>=7.0.0",
#   "aiohttp>=3.9.0",
# ]
# ///
"""
Chrome Reader - Local Edge Neural TTS Proxy Server
Provides natural Chinese/English neural voices (Xiaoxiao, Yunxi, etc.)
with word-level boundary timestamps for dual-layer highlighting.
"""

import argparse
import asyncio
import base64
from collections import OrderedDict
import json
import logging
from logging.handlers import TimedRotatingFileHandler
import math
import os
import re
import sys
import time
from aiohttp import web
import edge_tts

logger = logging.getLogger("chrome_reader_tts")

CURATED_VOICES = [
    {"voiceName": "zh-CN-XiaoxiaoNeural", "label": "晓晓 · 温暖自然女声 (推荐)", "lang": "zh-CN"},
    {"voiceName": "zh-CN-YunxiNeural", "label": "云希 · 阳光流畅男声 (推荐)", "lang": "zh-CN"},
    {"voiceName": "zh-CN-XiaoyiNeural", "label": "晓伊 · 活泼亲切女声", "lang": "zh-CN"},
    {"voiceName": "zh-CN-YunjianNeural", "label": "云健 · 沉稳解说男声", "lang": "zh-CN"},
    {"voiceName": "zh-CN-YunyangNeural", "label": "云扬 · 新闻播音男声", "lang": "zh-CN"},
    {"voiceName": "zh-CN-XiaochenNeural", "label": "晓辰 · 知性柔美女声", "lang": "zh-CN"},
    {"voiceName": "zh-CN-XiaohanNeural", "label": "晓涵 · 温柔舒缓女声", "lang": "zh-CN"},
    {"voiceName": "zh-CN-YunxiaNeural", "label": "云夏 · 少年清亮男声", "lang": "zh-CN"},
    {"voiceName": "zh-TW-HsiaoChenNeural", "label": "晓臻 · 台湾自然女声", "lang": "zh-TW"},
    {"voiceName": "zh-TW-YunJheNeural", "label": "云哲 · 台湾温和男声", "lang": "zh-TW"},
    {"voiceName": "zh-HK-HiuMaanNeural", "label": "晓曼 · 粤语自然女声", "lang": "zh-HK"},
    {"voiceName": "en-US-JennyNeural", "label": "Jenny · Natural US Female", "lang": "en-US"},
    {"voiceName": "en-US-AndrewNeural", "label": "Andrew · Warm US Male", "lang": "en-US"},
    {"voiceName": "en-US-AriaNeural", "label": "Aria · Expressive US Female", "lang": "en-US"},
    {"voiceName": "en-US-GuyNeural", "label": "Guy · Clear US Male", "lang": "en-US"},
    {"voiceName": "en-GB-SoniaNeural", "label": "Sonia · Natural UK Female", "lang": "en-GB"},
]

DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural"
MAX_TEXT_LENGTH = 2000
MAX_REQUEST_BODY_BYTES = 64 * 1024
DEFAULT_CACHE_MAX_BYTES = 20 * 1024 * 1024
DEFAULT_CACHE_MAX_ITEMS = 60
DEFAULT_CHUNK_TIMEOUT = 10.0
DEFAULT_TOTAL_TIMEOUT = 25.0
DEFAULT_RETRY_DELAYS = (0.2, 0.5)
DEFAULT_MAX_CONCURRENCY = 4

VOICE_RE = re.compile(r"^[A-Za-z0-9-]+$")
ALLOWED_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]"})


class UpstreamTimeoutError(Exception):
    """Raised when Edge TTS upstream exceeds chunk or total timeout."""


class EmptyAudioError(Exception):
    """Raised when Edge TTS returns no audio chunks."""


class AudioLRUCache:
    """Bounded in-memory LRU cache enforcing both item count and byte size caps."""

    def __init__(
        self,
        max_bytes: int = DEFAULT_CACHE_MAX_BYTES,
        max_items: int = DEFAULT_CACHE_MAX_ITEMS,
    ):
        self.max_bytes = max_bytes
        self.max_items = max_items
        self._data: OrderedDict = OrderedDict()
        self.total_bytes = 0

    @staticmethod
    def _estimate_size(value: dict) -> int:
        audio_b64 = value.get("audioBase64", "")
        return len(audio_b64)

    def get(self, key):
        entry = self._data.get(key)
        if entry is None:
            return None
        self._data.move_to_end(key)
        return entry[0]

    def set(self, key, value: dict) -> None:
        size = self._estimate_size(value)
        if self.max_items <= 0 or size > self.max_bytes:
            return
        if key in self._data:
            _, old_size = self._data.pop(key)
            self.total_bytes -= old_size
        self._data[key] = (value, size)
        self.total_bytes += size
        while len(self._data) > self.max_items or self.total_bytes > self.max_bytes:
            _, (_, evicted_size) = self._data.popitem(last=False)
            self.total_bytes -= evicted_size

    def __len__(self) -> int:
        return len(self._data)


def format_rate(rate: float) -> str:
    rate = max(0.5, min(2.0, float(rate)))
    pct = round((rate - 1.0) * 100)
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


def format_pitch(pitch: float) -> str:
    pitch = max(0.5, min(2.0, float(pitch)))
    hz = round((pitch - 1.0) * 50)
    return f"+{hz}Hz" if hz >= 0 else f"{hz}Hz"


def _extract_hostname(host_header: str) -> str:
    host = (host_header or "").strip().lower()
    if not host:
        return ""
    if host.startswith("["):
        end = host.find("]")
        if end == -1:
            return ""
        rest = host[end + 1 :]
        if rest and not (rest.startswith(":") and rest[1:].isdigit()):
            return ""
        return host[: end + 1]
    if ":" in host:
        hostname, port = host.rsplit(":", 1)
        if not port.isdigit():
            return ""
        return hostname
    return host


def is_allowed_host(host_header: str) -> bool:
    return _extract_hostname(host_header) in ALLOWED_HOSTS


def is_allowed_origin(origin: str) -> bool:
    return origin.startswith("chrome-extension://")


def _apply_cors_headers(request: web.Request, resp: web.StreamResponse) -> None:
    origin = request.headers.get("Origin")
    if origin is not None and is_allowed_origin(origin):
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"


class IncrementalBoundaryAligner:
    """Incrementally align streaming WordBoundary tokens to source_text with a bounded window."""

    def __init__(self, source_text: str):
        self.lower_src = source_text.lower()
        self.src_len = len(self.lower_src)
        self.cursor = 0

    def feed(self, offset_ms: float, duration_ms: float, raw_text: str):
        token = (raw_text or "").strip()
        if not token:
            return None
        t_low = token.lower()
        max_end = min(self.src_len, self.cursor + max(16, len(t_low) * 4))
        idx = self.lower_src.find(t_low, self.cursor, max_end)
        if idx == -1 and self.cursor > 0:
            idx = self.lower_src.find(t_low, max(0, self.cursor - 3), max_end)
        if idx == -1:
            return None
        self.cursor = idx + len(token)
        return {
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "charIndex": idx,
            "length": len(token),
            "text": token,
        }


def align_boundaries(source_text: str, raw_boundaries: list) -> list:
    aligner = IncrementalBoundaryAligner(source_text)
    aligned = []
    for b in raw_boundaries:
        item = aligner.feed(b["offsetMs"], b["durationMs"], b.get("text", ""))
        if item is not None:
            aligned.append(item)
    return aligned


def _parse_finite_float(value, field_name: str) -> float:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"Invalid {field_name}")
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {field_name}") from exc
    if not math.isfinite(num):
        raise ValueError(f"Invalid {field_name}")
    return num


async def parse_synthesize_payload(request: web.Request) -> tuple[str, str, str, str]:
    try:
        payload = await request.json()
    except web.HTTPRequestEntityTooLarge:
        raise
    except Exception as exc:
        raise ValueError("Invalid JSON body") from exc

    if not isinstance(payload, dict):
        raise ValueError("Invalid JSON body")

    raw_text = payload.get("text")
    if raw_text is None:
        raise ValueError("Empty text")
    if not isinstance(raw_text, str):
        raise ValueError("Invalid text")
    text = raw_text.strip()
    if not text:
        raise ValueError("Empty text")
    if len(text) > MAX_TEXT_LENGTH:
        raise ValueError(f"Text exceeds maximum length of {MAX_TEXT_LENGTH}")

    raw_voice = payload.get("voice")
    if raw_voice is None or raw_voice == "":
        voice = DEFAULT_VOICE
    elif not isinstance(raw_voice, str) or not VOICE_RE.match(raw_voice):
        raise ValueError("Invalid voice")
    else:
        voice = raw_voice

    rate = _parse_finite_float(payload.get("rate", 1.0), "rate")
    pitch = _parse_finite_float(payload.get("pitch", 1.0), "pitch")
    return text, voice, format_rate(rate), format_pitch(pitch)


async def _iter_stream_with_timeout(stream, chunk_timeout: float, total_timeout: float):
    aiter = stream.__aiter__()
    deadline = time.monotonic() + total_timeout
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise asyncio.TimeoutError()
            timeout = min(chunk_timeout, remaining)
            try:
                chunk = await asyncio.wait_for(aiter.__anext__(), timeout=timeout)
            except StopAsyncIteration:
                break
            yield chunk
    finally:
        aclose = getattr(aiter, "aclose", None)
        if aclose is not None:
            try:
                await aclose()
            except Exception:
                pass


@web.middleware
async def cors_middleware(request: web.Request, handler):
    if not is_allowed_host(request.headers.get("Host", "")):
        return web.json_response({"ok": False, "error": "Forbidden host"}, status=403)

    origin = request.headers.get("Origin")
    if origin is not None and not is_allowed_origin(origin):
        return web.json_response({"ok": False, "error": "Forbidden origin"}, status=403)

    if request.method == "OPTIONS":
        resp = web.Response(status=204)
    else:
        try:
            resp = await handler(request)
        except web.HTTPException as ex:
            if not ex.prepared:
                _apply_cors_headers(request, ex)
            raise

    if not resp.prepared:
        _apply_cors_headers(request, resp)
    return resp


async def handle_health(_request: web.Request) -> web.Response:
    return web.json_response(
        {"ok": True, "engine": "edge-tts", "version": getattr(edge_tts, "__version__", "unknown")}
    )


async def handle_voices(_request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "voices": CURATED_VOICES})


async def _synthesize_once(
    app: web.Application,
    text: str,
    voice: str,
    rate_str: str,
    pitch_str: str,
) -> tuple[dict, float]:
    factory = app["communicate_factory"]
    chunk_timeout = app["chunk_timeout"]
    total_timeout = app["total_timeout"]
    retry_delays = app["retry_delays"]
    semaphore = app["semaphore"]

    async with semaphore:
        attempt = 0
        while True:
            audio_chunks = bytearray()
            raw_boundaries = []
            ttfa_ms = -1.0
            attempt_start = time.monotonic()
            try:
                communicate = factory(
                    text=text,
                    voice=voice,
                    rate=rate_str,
                    pitch=pitch_str,
                    boundary="WordBoundary",
                )
                async for chunk in _iter_stream_with_timeout(
                    communicate.stream(), chunk_timeout, total_timeout
                ):
                    ctype = chunk.get("type")
                    if ctype == "audio":
                        if not audio_chunks:
                            ttfa_ms = round((time.monotonic() - attempt_start) * 1000, 2)
                        audio_chunks.extend(chunk["data"])
                    elif ctype == "WordBoundary":
                        raw_boundaries.append(
                            {
                                "offsetMs": round(chunk.get("offset", 0) / 10000, 2),
                                "durationMs": round(chunk.get("duration", 0) / 10000, 2),
                                "text": chunk.get("text", ""),
                            }
                        )

                if not audio_chunks:
                    raise EmptyAudioError("No audio returned from Edge TTS")

                result = {
                    "ok": True,
                    "mimeType": "audio/mpeg",
                    "audioBase64": base64.b64encode(audio_chunks).decode("ascii"),
                    "boundaries": align_boundaries(text, raw_boundaries),
                }
                return result, ttfa_ms
            except asyncio.TimeoutError as exc:
                raise UpstreamTimeoutError("Upstream timeout") from exc
            except (EmptyAudioError, asyncio.CancelledError):
                raise
            except Exception as exc:
                if not audio_chunks and attempt < len(retry_delays):
                    delay = retry_delays[attempt]
                    attempt += 1
                    logger.warning("Synthesis attempt %d failed (%s); retrying in %.2fs", attempt, exc, delay)
                    await asyncio.sleep(delay)
                    continue
                raise


async def handle_synthesize(request: web.Request) -> web.Response:
    try:
        text, voice, rate_str, pitch_str = await parse_synthesize_payload(request)
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400)

    start_ts = time.monotonic()
    cache: AudioLRUCache = request.app["audio_cache"]
    cache_key = (text, voice, rate_str, pitch_str)

    cached = cache.get(cache_key)
    if cached is not None:
        total_ms = round((time.monotonic() - start_ts) * 1000, 2)
        logger.info(
            "synthesize voice=%s text_len=%d cache_hit=true ttfa_ms=0.0 total_ms=%.2f",
            voice,
            len(text),
            total_ms,
        )
        return web.json_response(cached)

    inflight: dict = request.app["inflight"]
    fut = inflight.get(cache_key)
    is_owner = fut is None
    if is_owner:
        fut = asyncio.get_running_loop().create_future()
        inflight[cache_key] = fut

    ttfa_ms = -1.0
    try:
        if is_owner:
            try:
                result, ttfa_ms = await _synthesize_once(
                    request.app, text, voice, rate_str, pitch_str
                )
            except BaseException as exc:
                if not fut.done():
                    fut.set_exception(exc)
                    # Retrieve exception once to prevent "Future exception was never retrieved" warnings
                    fut.exception()
                raise
            else:
                cache.set(cache_key, result)
                if not fut.done():
                    fut.set_result(result)
            finally:
                inflight.pop(cache_key, None)
        else:
            result = await asyncio.shield(fut)
            ttfa_ms = round((time.monotonic() - start_ts) * 1000, 2)

        total_ms = round((time.monotonic() - start_ts) * 1000, 2)
        logger.info(
            "synthesize voice=%s text_len=%d cache_hit=false ttfa_ms=%.2f total_ms=%.2f",
            voice,
            len(text),
            ttfa_ms,
            total_ms,
        )
        return web.json_response(result)
    except UpstreamTimeoutError:
        logger.warning("Synthesis timed out for voice=%s text_len=%d", voice, len(text))
        return web.json_response({"ok": False, "error": "Upstream timeout"}, status=504)
    except EmptyAudioError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=502)
    except Exception as exc:
        logger.exception("Synthesis failed: %s", exc)
        return web.json_response({"ok": False, "error": str(exc)}, status=500)


async def handle_synthesize_stream(request: web.Request) -> web.StreamResponse:
    """Stream MP3 audio chunks and WordBoundary events as NDJSON for ultra-low TTFA."""
    try:
        text, voice, rate_str, pitch_str = await parse_synthesize_payload(request)
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400)

    start_ts = time.monotonic()
    resp = web.StreamResponse(
        status=200,
        headers={
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
    _apply_cors_headers(request, resp)
    await resp.prepare(request)

    async def send_line(obj: dict):
        await resp.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))

    cache: AudioLRUCache = request.app["audio_cache"]
    cache_key = (text, voice, rate_str, pitch_str)
    cached = cache.get(cache_key)
    if cached is not None:
        await send_line({"type": "audio", "data": cached["audioBase64"]})
        ttfa_ms = round((time.monotonic() - start_ts) * 1000, 2)
        for b in cached["boundaries"]:
            await send_line({"type": "boundary", **b})
        await send_line({"type": "done"})
        total_ms = round((time.monotonic() - start_ts) * 1000, 2)
        logger.info(
            "synthesize_stream voice=%s text_len=%d cache_hit=true ttfa_ms=%.2f total_ms=%.2f",
            voice,
            len(text),
            ttfa_ms,
            total_ms,
        )
        await resp.write_eof()
        return resp

    factory = request.app["communicate_factory"]
    chunk_timeout = request.app["chunk_timeout"]
    total_timeout = request.app["total_timeout"]
    retry_delays = request.app["retry_delays"]
    semaphore = request.app["semaphore"]
    ttfa_ms = -1.0

    try:
        async with semaphore:
            attempt = 0
            while True:
                aligner = IncrementalBoundaryAligner(text)
                audio_chunks = bytearray()
                aligned_boundaries = []
                audio_emitted = False
                try:
                    communicate = factory(
                        text=text,
                        voice=voice,
                        rate=rate_str,
                        pitch=pitch_str,
                        boundary="WordBoundary",
                    )
                    async for chunk in _iter_stream_with_timeout(
                        communicate.stream(), chunk_timeout, total_timeout
                    ):
                        ctype = chunk.get("type")
                        if ctype == "audio":
                            data = chunk["data"]
                            if not audio_emitted:
                                audio_emitted = True
                                ttfa_ms = round((time.monotonic() - start_ts) * 1000, 2)
                            audio_chunks.extend(data)
                            await send_line(
                                {
                                    "type": "audio",
                                    "data": base64.b64encode(data).decode("ascii"),
                                }
                            )
                        elif ctype == "WordBoundary":
                            item = aligner.feed(
                                round(chunk.get("offset", 0) / 10000, 2),
                                round(chunk.get("duration", 0) / 10000, 2),
                                chunk.get("text", ""),
                            )
                            if item is not None:
                                aligned_boundaries.append(item)
                                await send_line({"type": "boundary", **item})

                    if not audio_chunks:
                        await send_line({"type": "error", "error": "No audio returned from Edge TTS"})
                        break

                    cache.set(
                        cache_key,
                        {
                            "ok": True,
                            "mimeType": "audio/mpeg",
                            "audioBase64": base64.b64encode(audio_chunks).decode("ascii"),
                            "boundaries": aligned_boundaries,
                        },
                    )
                    await send_line({"type": "done"})
                    break
                except asyncio.TimeoutError:
                    logger.warning(
                        "Streaming synthesis timed out for voice=%s text_len=%d",
                        voice,
                        len(text),
                    )
                    await send_line({"type": "error", "error": "Upstream timeout"})
                    break
                except (ConnectionResetError, asyncio.CancelledError):
                    return resp
                except Exception as exc:
                    if not audio_emitted and attempt < len(retry_delays):
                        delay = retry_delays[attempt]
                        attempt += 1
                        logger.warning(
                            "Streaming synthesis attempt %d failed (%s); retrying in %.2fs",
                            attempt,
                            exc,
                            delay,
                        )
                        await asyncio.sleep(delay)
                        continue
                    logger.exception("Streaming synthesis failed: %s", exc)
                    try:
                        await send_line({"type": "error", "error": str(exc)})
                    except Exception:
                        pass
                    break
    except (ConnectionResetError, asyncio.CancelledError):
        return resp

    total_ms = round((time.monotonic() - start_ts) * 1000, 2)
    logger.info(
        "synthesize_stream voice=%s text_len=%d cache_hit=false ttfa_ms=%.2f total_ms=%.2f",
        voice,
        len(text),
        ttfa_ms,
        total_ms,
    )

    try:
        await resp.write_eof()
    except Exception:
        pass
    return resp


def create_app(
    *,
    communicate_factory=None,
    chunk_timeout: float = DEFAULT_CHUNK_TIMEOUT,
    total_timeout: float = DEFAULT_TOTAL_TIMEOUT,
    retry_delays: tuple[float, ...] = DEFAULT_RETRY_DELAYS,
    cache_max_bytes: int = DEFAULT_CACHE_MAX_BYTES,
    cache_max_items: int = DEFAULT_CACHE_MAX_ITEMS,
    max_concurrency: int = DEFAULT_MAX_CONCURRENCY,
) -> web.Application:
    app = web.Application(
        middlewares=[cors_middleware],
        client_max_size=MAX_REQUEST_BODY_BYTES,
    )
    app["communicate_factory"] = communicate_factory or edge_tts.Communicate
    app["chunk_timeout"] = chunk_timeout
    app["total_timeout"] = total_timeout
    app["retry_delays"] = tuple(retry_delays)
    app["audio_cache"] = AudioLRUCache(max_bytes=cache_max_bytes, max_items=cache_max_items)
    app["inflight"] = {}
    app["semaphore"] = asyncio.Semaphore(max_concurrency)

    app.router.add_get("/health", handle_health)
    app.router.add_get("/voices", handle_voices)
    app.router.add_post("/synthesize", handle_synthesize)
    app.router.add_post("/synthesize_stream", handle_synthesize_stream)
    return app


def setup_logging(log_dir: str | None):
    formatter = logging.Formatter(
        "%(asctime)s [%(levelname)s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S"
    )
    logger.setLevel(logging.INFO)
    logger.handlers.clear()

    if log_dir:
        os.makedirs(log_dir, exist_ok=True)
        log_file = os.path.join(log_dir, "edge-tts.log")
        # 1 active file + 2 daily rotated backups = at most 3 log files total
        handler = TimedRotatingFileHandler(
            filename=log_file,
            when="midnight",
            interval=1,
            backupCount=2,
            encoding="utf-8",
            utc=False,
        )
        handler.suffix = "%Y-%m-%d"
        handler.setFormatter(formatter)
        logger.addHandler(handler)
    else:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(formatter)
        logger.addHandler(handler)


def main():
    parser = argparse.ArgumentParser(description="Chrome Reader Local Edge TTS Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--log-dir", default=None, help="Directory for daily rotating logs (max 3 files)")
    args = parser.parse_args()

    setup_logging(args.log_dir)
    app = create_app()

    logger.info("[Chrome Reader Edge TTS] Listening on http://%s:%d", args.host, args.port)
    web.run_app(app, host=args.host, port=args.port, print=None, access_log=None)


if __name__ == "__main__":
    main()
