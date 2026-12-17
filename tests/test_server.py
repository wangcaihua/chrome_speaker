import asyncio
import base64
import json
import logging
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import pytest_asyncio
from aiohttp.test_utils import TestClient, TestServer

from tts_server import server

REPO_ROOT = Path(__file__).resolve().parent.parent


class FakeCommunicate:
    """Configurable fake for edge_tts.Communicate."""

    def __init__(self, chunks=None, *, delay_per_chunk=0.0, initial_delay=0.0, error=None, error_after_chunks=0):
        self._chunks = list(chunks) if chunks is not None else []
        self._delay_per_chunk = delay_per_chunk
        self._initial_delay = initial_delay
        self._error = error
        self._error_after_chunks = error_after_chunks

    async def stream(self):
        if self._initial_delay > 0:
            await asyncio.sleep(self._initial_delay)
        if self._error is not None and self._error_after_chunks == 0:
            raise self._error
        emitted = 0
        for chunk in self._chunks:
            if self._delay_per_chunk > 0:
                await asyncio.sleep(self._delay_per_chunk)
            yield chunk
            emitted += 1
            if self._error is not None and emitted >= self._error_after_chunks:
                raise self._error


def sample_chunks(text="Hello world"):
    words = text.split()
    chunks = [
        {"type": "audio", "data": b"\xff\xfb\x90\x00chunk1"},
        {"type": "audio", "data": b"chunk2"},
    ]
    offset = 0
    for w in words:
        chunks.append({
            "type": "WordBoundary",
            "offset": offset,
            "duration": 2_000_000,
            "text": w,
        })
        offset += 2_500_000
    return chunks


async def parse_ndjson(resp):
    raw = await resp.text()
    lines = [line for line in raw.splitlines() if line.strip()]
    return [json.loads(line) for line in lines]


@pytest_asyncio.fixture
async def make_client():
    clients = []

    async def _factory(**app_kwargs):
        app = server.create_app(**app_kwargs)
        client = TestClient(TestServer(app))
        await client.start_server()
        clients.append(client)
        return client

    yield _factory

    for c in clients:
        await c.close()


# ---------------------------------------------------------------------------
# Basic endpoints & helpers
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_health_and_voices(make_client):
    client = await make_client()
    resp = await client.get("/health")
    assert resp.status == 200
    data = await resp.json()
    assert data["ok"] is True
    assert data["engine"] == "edge-tts"

    resp_v = await client.get("/voices")
    assert resp_v.status == 200
    data_v = await resp_v.json()
    assert data_v["ok"] is True
    assert len(data_v["voices"]) == len(server.CURATED_VOICES)


def test_format_rate_and_pitch():
    assert server.format_rate(1.0) == "+0%"
    assert server.format_rate(1.5) == "+50%"
    assert server.format_rate(0.5) == "-50%"
    assert server.format_rate(3.0) == "+100%"
    assert server.format_rate(0.1) == "-50%"

    assert server.format_pitch(1.0) == "+0Hz"
    assert server.format_pitch(1.5) == "+25Hz"
    assert server.format_pitch(0.5) == "-25Hz"
    assert server.format_pitch(3.0) == "+50Hz"
    assert server.format_pitch(0.1) == "-25Hz"


def test_align_boundaries_edge_cases():
    aligned = server.align_boundaries(
        "Hello world",
        [
            {"offsetMs": 0.0, "durationMs": 100.0, "text": ""},
            {"offsetMs": 10.0, "durationMs": 100.0, "text": "Hello"},
            {"offsetMs": 120.0, "durationMs": 80.0, "text": "lo"},  # lookback window
            {"offsetMs": 200.0, "durationMs": 100.0, "text": "nonexistent"},
            {"offsetMs": 300.0, "durationMs": 100.0, "text": "world"},
        ],
    )
    assert [a["text"] for a in aligned] == ["Hello", "lo", "world"]
    assert aligned[0]["charIndex"] == 0
    assert aligned[2]["charIndex"] == 6


def test_setup_logging(tmp_path):
    server.setup_logging(None)
    assert len(server.logger.handlers) == 1
    assert isinstance(server.logger.handlers[0], logging.StreamHandler)

    log_dir = tmp_path / "logs"
    server.setup_logging(str(log_dir))
    assert len(server.logger.handlers) == 1
    assert (log_dir / "edge-tts.log").exists()
    server.setup_logging(None)


# ---------------------------------------------------------------------------
# P1-3: CORS & Host validation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cors_no_origin_allowed_without_wildcard(make_client):
    client = await make_client()
    resp = await client.get("/health")
    assert resp.status == 200
    assert "Access-Control-Allow-Origin" not in resp.headers


@pytest.mark.asyncio
async def test_cors_chrome_extension_origin_echoed(make_client):
    client = await make_client()
    ext_origin = "chrome-extension://abcdefghijklmnop"
    resp = await client.get("/health", headers={"Origin": ext_origin})
    assert resp.status == 200
    assert resp.headers.get("Access-Control-Allow-Origin") == ext_origin
    assert "Origin" in resp.headers.get("Vary", "")

    opt = await client.options("/synthesize", headers={"Origin": ext_origin})
    assert opt.status == 204
    assert opt.headers.get("Access-Control-Allow-Origin") == ext_origin
    assert "Origin" in opt.headers.get("Vary", "")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad_origin",
    [
        "https://evil.com",
        "http://localhost:3000",
        "http://127.0.0.1:8080",
        "null",
        "chrome-extension-fake://abc",
    ],
)
async def test_cors_third_party_origin_rejected(make_client, bad_origin):
    client = await make_client()
    resp = await client.get("/health", headers={"Origin": bad_origin})
    assert resp.status == 403
    assert resp.headers.get("Access-Control-Allow-Origin") != "*"

    opt = await client.options("/synthesize", headers={"Origin": bad_origin})
    assert opt.status == 403


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "allowed_host",
    ["127.0.0.1", "127.0.0.1:8765", "localhost", "LOCALHOST:8765", "[::1]", "[::1]:8765"],
)
async def test_host_header_allowed(make_client, allowed_host):
    client = await make_client()
    resp = await client.get("/health", headers={"Host": allowed_host})
    assert resp.status == 200


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad_host",
    ["evil.com", "evil.com:8765", "127.0.0.1.evil.com", "localhost.evil.com:8765", "192.168.1.1:8765"],
)
async def test_host_header_dns_rebinding_rejected(make_client, bad_host):
    client = await make_client()
    resp = await client.get("/health", headers={"Host": bad_host})
    assert resp.status == 403


# ---------------------------------------------------------------------------
# P1-4: Input validation & client_max_size & AudioLRUCache
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/synthesize", "/synthesize_stream"])
async def test_input_validation(make_client, endpoint):
    client = await make_client(communicate_factory=lambda **kw: FakeCommunicate(sample_chunks()))

    # Invalid JSON
    r = await client.post(endpoint, data="not-json", headers={"Content-Type": "application/json"})
    assert r.status == 400

    # Non-object JSON
    r = await client.post(endpoint, json=["list"])
    assert r.status == 400

    # Empty / whitespace / non-string text
    for bad_text in ["", "   ", None, 12345]:
        r = await client.post(endpoint, json={"text": bad_text})
        assert r.status == 400

    # Text exceeding MAX_TEXT_LENGTH (2000)
    r = await client.post(endpoint, json={"text": "a" * (server.MAX_TEXT_LENGTH + 1)})
    assert r.status == 400

    # Invalid rate
    for bad_rate in ["fast", None, True, False, "NaN", "Infinity", "-Infinity"]:
        r = await client.post(endpoint, json={"text": "hello", "rate": bad_rate})
        assert r.status == 400

    # Invalid pitch
    for bad_pitch in ["high", None, True, False, "NaN", "inf", "-inf"]:
        r = await client.post(endpoint, json={"text": "hello", "pitch": bad_pitch})
        assert r.status == 400

    # Invalid voice
    for bad_voice in ["zh-CN-XiaoxiaoNeural; ls", "bad voice", "../etc", 123]:
        r = await client.post(endpoint, json={"text": "hello", "voice": bad_voice})
        assert r.status == 400


@pytest.mark.asyncio
async def test_client_max_size_64kb(make_client):
    client = await make_client(communicate_factory=lambda **kw: FakeCommunicate(sample_chunks()))
    oversized = json.dumps({"text": "a" * (70 * 1024)})
    resp = await client.post("/synthesize", data=oversized, headers={"Content-Type": "application/json"})
    assert resp.status == 413


def test_audio_lru_cache_caps():
    cache = server.AudioLRUCache(max_bytes=100, max_items=2)
    item_a = {"ok": True, "audioBase64": "A" * 40, "boundaries": []}
    item_b = {"ok": True, "audioBase64": "B" * 40, "boundaries": []}
    item_c = {"ok": True, "audioBase64": "C" * 40, "boundaries": []}

    cache.set("a", item_a)
    cache.set("b", item_b)
    assert cache.get("a") == item_a  # 'a' is now MRU, 'b' is LRU

    # Adding 'c' exceeds both max_items (2) and max_bytes (100) -> evicts 'b'
    cache.set("c", item_c)
    assert cache.get("b") is None
    assert cache.get("a") == item_a
    assert cache.get("c") == item_c

    # Oversized single entry (> max_bytes) is not stored and does not wipe existing items
    huge = {"ok": True, "audioBase64": "X" * 200, "boundaries": []}
    cache.set("huge", huge)
    assert cache.get("huge") is None
    assert cache.get("a") == item_a

    # Byte-cap eviction when item count is within max_items
    cache2 = server.AudioLRUCache(max_bytes=60, max_items=10)
    cache2.set("k1", {"audioBase64": "1" * 40})
    cache2.set("k2", {"audioBase64": "2" * 40})
    assert cache2.get("k1") is None
    assert cache2.get("k2") is not None
    assert len(cache2) == 1

    # Updating an existing key adjusts total_bytes accurately
    cache2.set("k2", {"audioBase64": "3" * 20})
    assert len(cache2) == 1
    assert cache2.total_bytes == 20
    assert cache2.get("k2") == {"audioBase64": "3" * 20}


# ---------------------------------------------------------------------------
# P1-1: Timeout protection
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_synthesize_chunk_timeout_returns_504(make_client):
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(sample_chunks(), initial_delay=0.3),
        chunk_timeout=0.05,
        total_timeout=1.0,
        retry_delays=(),
    )
    resp = await client.post("/synthesize", json={"text": "timeout test"})
    assert resp.status == 504
    data = await resp.json()
    assert data["ok"] is False
    assert "timeout" in data["error"].lower()


@pytest.mark.asyncio
async def test_synthesize_total_timeout_returns_504(make_client):
    many_chunks = [{"type": "audio", "data": b"x"} for _ in range(20)]
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(many_chunks, delay_per_chunk=0.03),
        chunk_timeout=0.5,
        total_timeout=0.08,
        retry_delays=(),
    )
    resp = await client.post("/synthesize", json={"text": "total timeout"})
    assert resp.status == 504
    data = await resp.json()
    assert data["ok"] is False
    assert "timeout" in data["error"].lower()


@pytest.mark.asyncio
async def test_synthesize_stream_chunk_timeout_sends_error(make_client):
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(sample_chunks(), initial_delay=0.3),
        chunk_timeout=0.05,
        total_timeout=1.0,
        retry_delays=(),
    )
    resp = await client.post("/synthesize_stream", json={"text": "stream timeout"})
    assert resp.status == 200
    events = await parse_ndjson(resp)
    assert any(e.get("type") == "error" and "Upstream timeout" in e.get("error", "") for e in events)
    assert not any(e.get("type") == "done" for e in events)


@pytest.mark.asyncio
async def test_synthesize_stream_total_timeout_sends_error(make_client):
    many_chunks = [{"type": "audio", "data": b"x"} for _ in range(20)]
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(many_chunks, delay_per_chunk=0.03),
        chunk_timeout=0.5,
        total_timeout=0.08,
        retry_delays=(),
    )
    resp = await client.post("/synthesize_stream", json={"text": "stream total timeout"})
    assert resp.status == 200
    events = await parse_ndjson(resp)
    assert events[-1] == {"type": "error", "error": "Upstream timeout"}


# ---------------------------------------------------------------------------
# P1-2: Empty audio stream
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_synthesize_empty_audio_returns_502(make_client):
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate([]),
        retry_delays=(),
    )
    resp = await client.post("/synthesize", json={"text": "empty audio"})
    assert resp.status == 502
    data = await resp.json()
    assert data["ok"] is False
    assert "No audio" in data["error"]


@pytest.mark.asyncio
async def test_synthesize_stream_empty_audio_sends_error_not_done(make_client):
    only_boundary = [{"type": "WordBoundary", "offset": 0, "duration": 1000000, "text": "empty"}]
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(only_boundary),
        retry_delays=(),
    )
    resp = await client.post("/synthesize_stream", json={"text": "empty"})
    assert resp.status == 200
    events = await parse_ndjson(resp)
    assert {"type": "error", "error": "No audio returned from Edge TTS"} in events
    assert not any(e.get("type") == "done" for e in events)


# ---------------------------------------------------------------------------
# P1-11 & P2-5: Retry, Singleflight, and Concurrency Limit
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_synthesize_retries_before_first_audio_chunk(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        if calls <= 2:
            return FakeCommunicate(error=RuntimeError("transient error"))
        return FakeCommunicate(sample_chunks(kw["text"]))

    client = await make_client(communicate_factory=factory, retry_delays=(0.01, 0.01))
    resp = await client.post("/synthesize", json={"text": "Hello world"})
    assert resp.status == 200
    assert calls == 3
    data = await resp.json()
    assert data["ok"] is True
    assert base64.b64decode(data["audioBase64"]) == b"\xff\xfb\x90\x00chunk1chunk2"


@pytest.mark.asyncio
async def test_synthesize_no_retry_after_audio_received(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        return FakeCommunicate(
            sample_chunks(kw["text"]),
            error=RuntimeError("mid-stream failure"),
            error_after_chunks=1,
        )

    client = await make_client(communicate_factory=factory, retry_delays=(0.01, 0.01))
    resp = await client.post("/synthesize", json={"text": "Hello world"})
    assert resp.status == 500
    assert calls == 1


@pytest.mark.asyncio
async def test_synthesize_stream_retries_before_first_audio_chunk(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        if calls == 1:
            return FakeCommunicate(error=RuntimeError("transient stream error"))
        return FakeCommunicate(sample_chunks(kw["text"]))

    client = await make_client(communicate_factory=factory, retry_delays=(0.01, 0.01))
    resp = await client.post("/synthesize_stream", json={"text": "Hello world"})
    assert resp.status == 200
    events = await parse_ndjson(resp)
    assert calls == 2
    assert any(e.get("type") == "audio" for e in events)
    assert events[-1] == {"type": "done"}


@pytest.mark.asyncio
async def test_synthesize_stream_no_retry_after_audio_sent(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        return FakeCommunicate(
            sample_chunks(kw["text"]),
            error=RuntimeError("mid-stream boom"),
            error_after_chunks=1,
        )

    client = await make_client(communicate_factory=factory, retry_delays=(0.01, 0.01))
    resp = await client.post("/synthesize_stream", json={"text": "Hello world"})
    assert resp.status == 200
    assert calls == 1
    events = await parse_ndjson(resp)
    assert events[0]["type"] == "audio"
    assert events[-1]["type"] == "error"
    assert "mid-stream boom" in events[-1]["error"]


@pytest.mark.asyncio
async def test_synthesize_singleflight_deduplication(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        return FakeCommunicate(sample_chunks(kw["text"]), initial_delay=0.05)

    client = await make_client(communicate_factory=factory, retry_delays=())

    responses = await asyncio.gather(
        *[client.post("/synthesize", json={"text": "Hello world"}) for _ in range(5)]
    )
    assert calls == 1
    payloads = [await r.json() for r in responses]
    assert all(r.status == 200 for r in responses)
    assert all(p == payloads[0] for p in payloads)


@pytest.mark.asyncio
async def test_synthesize_singleflight_error_propagates_and_cleans_up(make_client):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        if calls == 1:
            return FakeCommunicate(initial_delay=0.05, error=RuntimeError("upstream down"))
        return FakeCommunicate(sample_chunks(kw["text"]))

    client = await make_client(communicate_factory=factory, retry_delays=())
    r1, r2 = await asyncio.gather(
        client.post("/synthesize", json={"text": "Hello world"}),
        client.post("/synthesize", json={"text": "Hello world"}),
    )
    assert calls == 1
    assert r1.status == 500
    assert r2.status == 500

    # Subsequent request should succeed (inflight key was cleaned up)
    r3 = await client.post("/synthesize", json={"text": "Hello world"})
    assert r3.status == 200
    assert calls == 2


@pytest.mark.asyncio
async def test_concurrency_semaphore_limits_upstream(make_client):
    active = 0
    max_active = 0

    class TrackingCommunicate:
        def __init__(self, text):
            self.text = text

        async def stream(self):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            try:
                await asyncio.sleep(0.05)
                for c in sample_chunks(self.text):
                    yield c
            finally:
                active -= 1

    client = await make_client(
        communicate_factory=lambda **kw: TrackingCommunicate(kw["text"]),
        max_concurrency=2,
        retry_delays=(),
    )
    responses = await asyncio.gather(
        *[client.post("/synthesize", json={"text": f"text {i}"}) for i in range(6)]
    )
    assert all(r.status == 200 for r in responses)
    assert max_active <= 2


# ---------------------------------------------------------------------------
# Cache hit & Observability (P2-12)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cache_hit_and_observability_logs(make_client, caplog):
    calls = 0

    def factory(**kw):
        nonlocal calls
        calls += 1
        return FakeCommunicate(sample_chunks(kw["text"]))

    client = await make_client(communicate_factory=factory)
    caplog.set_level(logging.INFO, logger="chrome_reader_tts")

    # 1. /synthesize miss
    r1 = await client.post("/synthesize", json={"text": "Hello world"})
    assert r1.status == 200
    assert calls == 1

    # 2. /synthesize hit
    r2 = await client.post("/synthesize", json={"text": "Hello world"})
    assert r2.status == 200
    assert calls == 1

    # 3. /synthesize_stream hit (from cache populated by /synthesize)
    r3 = await client.post("/synthesize_stream", json={"text": "Hello world"})
    assert r3.status == 200
    events = await parse_ndjson(r3)
    assert events[0]["type"] == "audio"
    assert any(e["type"] == "boundary" for e in events)
    assert events[-1] == {"type": "done"}
    assert calls == 1

    # 4. /synthesize_stream miss -> populates cache
    r4 = await client.post("/synthesize_stream", json={"text": "Second sentence"})
    assert r4.status == 200
    events4 = await parse_ndjson(r4)
    assert events4[-1] == {"type": "done"}
    assert calls == 2

    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    for field in ("voice=", "text_len=", "cache_hit=", "ttfa_ms=", "total_ms="):
        assert field in log_text


# ---------------------------------------------------------------------------
# Shell scripts & requirements.txt
# ---------------------------------------------------------------------------


def test_requirements_txt_exists():
    req = REPO_ROOT / "tts_server" / "requirements.txt"
    assert req.is_file()
    content = req.read_text(encoding="utf-8")
    assert "edge-tts" in content
    assert "aiohttp" in content


def test_start_sh_rejects_old_python(tmp_path):
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    fake_py = fake_bin / "python3"
    fake_py.write_text("#!/bin/sh\necho 'Python 3.9.6'\nexit 0\n", encoding="utf-8")
    fake_py.chmod(fake_py.stat().st_mode | stat.S_IEXEC)

    # Also ensure start.sh doesn't find uv or curl hitting a live server
    env = {"PATH": f"{fake_bin}:/usr/bin:/bin", "HOME": str(tmp_path)}
    proc = subprocess.run(
        ["bash", str(REPO_ROOT / "tts_server" / "start.sh"), "59999"],
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    assert "3.10" in (proc.stderr + proc.stdout)


@pytest.mark.parametrize("bad_port", ["abc", "80", "1023", "65536", "8765;id"])
def test_install_launchagent_rejects_invalid_port(bad_port, tmp_path):
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    fake_launchctl = fake_bin / "launchctl"
    fake_launchctl.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_launchctl.chmod(fake_launchctl.stat().st_mode | stat.S_IEXEC)
    env = {
        **os.environ,
        "HOME": str(tmp_path),
        "PATH": f"{fake_bin}:{os.environ.get('PATH', '')}",
    }
    proc = subprocess.run(
        ["bash", str(REPO_ROOT / "tts_server" / "install-launchagent.sh"), bad_port],
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    assert "port" in (proc.stderr + proc.stdout).lower()


def test_install_launchagent_generates_valid_escaped_plist(tmp_path):
    fake_home = tmp_path / "home&dir"
    fake_bin = tmp_path / "custom_uv_dir"
    fake_home.mkdir()
    fake_bin.mkdir()

    for cmd in ("launchctl", "uv"):
        p = fake_bin / cmd
        p.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        p.chmod(p.stat().st_mode | stat.S_IEXEC)

    env = {
        **os.environ,
        "HOME": str(fake_home),
        "PATH": f"{fake_bin}:/usr/bin:/bin",
    }
    proc = subprocess.run(
        ["bash", str(REPO_ROOT / "tts_server" / "install-launchagent.sh"), "59876"],
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stderr
    plist = fake_home / "Library" / "LaunchAgents" / "com.chrome-reader.edge-tts.plist"
    assert plist.is_file()
    content = plist.read_text(encoding="utf-8")
    assert "home&amp;dir" in content
    assert "launchd-stderr.log" in content
    assert str(fake_bin) in content


def test_extract_hostname_malformed_inputs():
    assert server._extract_hostname("") == ""
    assert server._extract_hostname("[::1") == ""
    assert server._extract_hostname("[::1]extra") == ""
    assert server._extract_hostname("localhost:notaport") == ""
    assert server.is_allowed_host("") is False
    assert server.is_allowed_host("[::1") is False


@pytest.mark.asyncio
async def test_cors_headers_on_stream_response(make_client):
    client = await make_client(communicate_factory=lambda **kw: FakeCommunicate(sample_chunks()))
    ext_origin = "chrome-extension://streamtest123"
    resp = await client.post(
        "/synthesize_stream",
        json={"text": "Hello world"},
        headers={"Origin": ext_origin},
    )
    assert resp.status == 200
    assert resp.headers.get("Access-Control-Allow-Origin") == ext_origin
    assert "Origin" in resp.headers.get("Vary", "")
    events = await parse_ndjson(resp)
    assert events[-1] == {"type": "done"}


@pytest.mark.asyncio
async def test_iter_stream_timeout_and_aclose_error():
    class BrokenCloseStream:
        def __aiter__(self):
            return self

        async def __anext__(self):
            return {"type": "audio", "data": b"a"}

        async def aclose(self):
            raise RuntimeError("close error")

    with pytest.raises(asyncio.TimeoutError):
        async for _ in server._iter_stream_with_timeout(BrokenCloseStream(), 1.0, 0.0):
            pass


@pytest.mark.asyncio
async def test_synthesize_stream_connection_reset_handled(make_client):
    client = await make_client(
        communicate_factory=lambda **kw: FakeCommunicate(error=ConnectionResetError("client gone")),
        retry_delays=(),
    )
    resp = await client.post("/synthesize_stream", json={"text": "Hello world"})
    assert resp.status == 200
    events = await parse_ndjson(resp)
    assert events == []


def test_main_entrypoint(monkeypatch, tmp_path):
    captured = {}

    def fake_run_app(app, *, host, port, print, access_log):
        captured["app"] = app
        captured["host"] = host
        captured["port"] = port

    monkeypatch.setattr(server.web, "run_app", fake_run_app)
    monkeypatch.setattr(
        sys,
        "argv",
        ["server.py", "--host", "127.0.0.1", "--port", "9999", "--log-dir", str(tmp_path)],
    )
    server.main()
    assert captured["host"] == "127.0.0.1"
    assert captured["port"] == 9999
    assert isinstance(captured["app"]["audio_cache"], server.AudioLRUCache)
    server.setup_logging(None)
