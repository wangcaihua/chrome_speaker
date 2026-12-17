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
  exec python3 "$DIR/server.py" --port "$PORT"
fi
