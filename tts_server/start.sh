#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${1:-8765}"

if command -v curl >/dev/null 2>&1; then
  if curl -fsS --max-time 1 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    echo "[Chrome Reader Edge TTS] 服务已在 http://127.0.0.1:${PORT} 运行中，无需重复启动。"
    exit 0
  fi
fi

if command -v uv >/dev/null 2>&1; then
  exec uv run "$DIR/server.py" --port "$PORT"
elif [ -x "$HOME/.local/bin/uv" ]; then
  exec "$HOME/.local/bin/uv" run "$DIR/server.py" --port "$PORT"
else
  echo "uv not found, trying python3 directly..."
  if ! command -v python3 >/dev/null 2>&1; then
    echo "Error: Neither uv nor python3 (>= 3.10) found." >&2
    exit 1
  fi
  PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || true)"
  PY_MAJOR="${PY_VER%%.*}"
  PY_MINOR="${PY_VER#*.}"
  if [[ ! "$PY_VER" =~ ^[0-9]+\.[0-9]+$ ]] || [ "$PY_MAJOR" -lt 3 ] || { [ "$PY_MAJOR" -eq 3 ] && [ "$PY_MINOR" -lt 10 ]; }; then
    echo "Error: Python >= 3.10 is required (found: ${PY_VER:-unknown}). Please install uv or Python 3.10+." >&2
    exit 1
  fi
  exec python3 "$DIR/server.py" --port "$PORT"
fi
