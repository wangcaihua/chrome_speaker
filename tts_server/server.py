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
import os
import sys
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

# Simple in-memory LRU cache so replaying or stepping back is instant
AUDIO_CACHE: OrderedDict = OrderedDict()
MAX_CACHE_ITEMS = 60


def format_rate(rate: float) -> str:
    rate = max(0.5, min(2.0, float(rate)))
    pct = round((rate - 1.0) * 100)
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


def format_pitch(pitch: float) -> str:
    pitch = max(0.5, min(2.0, float(pitch)))
    hz = round((pitch - 1.0) * 50)
    return f"+{hz}Hz" if hz >= 0 else f"{hz}Hz"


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


@web.middleware
async def cors_middleware(request: web.Request, handler):
    if request.method == "OPTIONS":
        resp = web.Response(status=204)
    else:
        try:
            resp = await handler(request)
        except web.HTTPException as ex:
            resp = ex
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return resp


async def handle_health(_request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "engine": "edge-tts", "version": getattr(edge_tts, "__version__", "unknown")})


async def handle_voices(_request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "voices": CURATED_VOICES})


async def handle_synthesize(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "Invalid JSON body"}, status=400)

    text = (payload.get("text") or "").strip()
    if not text:
        return web.json_response({"ok": False, "error": "Empty text"}, status=400)

    voice = payload.get("voice") or "zh-CN-XiaoxiaoNeural"
    rate_str = format_rate(payload.get("rate", 1.0))
    pitch_str = format_pitch(payload.get("pitch", 1.0))

    cache_key = (text, voice, rate_str, pitch_str)
    if cache_key in AUDIO_CACHE:
        AUDIO_CACHE.move_to_end(cache_key)
        return web.json_response(AUDIO_CACHE[cache_key])

    try:
        communicate = edge_tts.Communicate(
            text=text,
            voice=voice,
            rate=rate_str,
            pitch=pitch_str,
            boundary="WordBoundary",
        )
        audio_chunks = bytearray()
        raw_boundaries = []

        async for chunk in communicate.stream():
            ctype = chunk.get("type")
            if ctype == "audio":
                audio_chunks.extend(chunk["data"])
            elif ctype == "WordBoundary":
                # Edge TTS offset/duration are in 100-nanosecond ticks -> divide by 10,000 for ms
                raw_boundaries.append({
                    "offsetMs": round(chunk.get("offset", 0) / 10000, 2),
                    "durationMs": round(chunk.get("duration", 0) / 10000, 2),
                    "text": chunk.get("text", ""),
                })

        if not audio_chunks:
            return web.json_response({"ok": False, "error": "No audio returned from Edge TTS"}, status=502)

        result = {
            "ok": True,
            "mimeType": "audio/mpeg",
            "audioBase64": base64.b64encode(bytes(audio_chunks)).decode("ascii"),
            "boundaries": align_boundaries(text, raw_boundaries),
        }

        AUDIO_CACHE[cache_key] = result
        if len(AUDIO_CACHE) > MAX_CACHE_ITEMS:
            AUDIO_CACHE.popitem(last=False)

        return web.json_response(result)
    except Exception as exc:
        logger.exception("Synthesis failed: %s", exc)
        return web.json_response({"ok": False, "error": str(exc)}, status=500)


async def handle_synthesize_stream(request: web.Request) -> web.StreamResponse:
    """Stream MP3 audio chunks and WordBoundary events as NDJSON for ultra-low TTFA."""
    try:
        payload = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "Invalid JSON body"}, status=400)

    text = (payload.get("text") or "").strip()
    if not text:
        return web.json_response({"ok": False, "error": "Empty text"}, status=400)

    voice = payload.get("voice") or "zh-CN-XiaoxiaoNeural"
    rate_str = format_rate(payload.get("rate", 1.0))
    pitch_str = format_pitch(payload.get("pitch", 1.0))

    resp = web.StreamResponse(
        status=200,
        headers={
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
    await resp.prepare(request)

    async def send_line(obj: dict):
        await resp.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))

    cache_key = (text, voice, rate_str, pitch_str)
    if cache_key in AUDIO_CACHE:
        AUDIO_CACHE.move_to_end(cache_key)
        cached = AUDIO_CACHE[cache_key]
        await send_line({"type": "audio", "data": cached["audioBase64"]})
        for b in cached["boundaries"]:
            await send_line({"type": "boundary", **b})
        await send_line({"type": "done"})
        await resp.write_eof()
        return resp

    try:
        communicate = edge_tts.Communicate(
            text=text,
            voice=voice,
            rate=rate_str,
            pitch=pitch_str,
            boundary="WordBoundary",
        )
        aligner = IncrementalBoundaryAligner(text)
        audio_chunks = bytearray()
        aligned_boundaries = []

        async for chunk in communicate.stream():
            ctype = chunk.get("type")
            if ctype == "audio":
                data = chunk["data"]
                audio_chunks.extend(data)
                await send_line({
                    "type": "audio",
                    "data": base64.b64encode(data).decode("ascii"),
                })
            elif ctype == "WordBoundary":
                item = aligner.feed(
                    round(chunk.get("offset", 0) / 10000, 2),
                    round(chunk.get("duration", 0) / 10000, 2),
                    chunk.get("text", ""),
                )
                if item is not None:
                    aligned_boundaries.append(item)
                    await send_line({"type": "boundary", **item})

        if audio_chunks:
            AUDIO_CACHE[cache_key] = {
                "ok": True,
                "mimeType": "audio/mpeg",
                "audioBase64": base64.b64encode(bytes(audio_chunks)).decode("ascii"),
                "boundaries": aligned_boundaries,
            }
            if len(AUDIO_CACHE) > MAX_CACHE_ITEMS:
                AUDIO_CACHE.popitem(last=False)

        await send_line({"type": "done"})
    except (ConnectionResetError, asyncio.CancelledError):
        return resp
    except Exception as exc:
        logger.exception("Streaming synthesis failed: %s", exc)
        try:
            await send_line({"type": "error", "error": str(exc)})
        except Exception:
            pass

    try:
        await resp.write_eof()
    except Exception:
        pass
    return resp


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

    app = web.Application(middlewares=[cors_middleware])
    app.router.add_get("/health", handle_health)
    app.router.add_get("/voices", handle_voices)
    app.router.add_post("/synthesize", handle_synthesize)
    app.router.add_post("/synthesize_stream", handle_synthesize_stream)

    logger.info("[Chrome Reader Edge TTS] Listening on http://%s:%d", args.host, args.port)
    web.run_app(app, host=args.host, port=args.port, print=None, access_log=None)


if __name__ == "__main__":
    main()
