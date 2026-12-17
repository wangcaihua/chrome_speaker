#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.chrome-reader.edge-tts"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/${LABEL}.plist"
LOG_DIR="$HOME/Library/Logs/chrome-reader-edge-tts"
STDERR_LOG="${LOG_DIR}/launchd-stderr.log"
OLD_LOG_FILE="$HOME/Library/Logs/chrome-reader-edge-tts.log"
PORT="${1:-8765}"

if [[ ! "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1024 ] || [ "$PORT" -gt 65535 ]; then
  echo "Error: Invalid port '${PORT}'. Must be an integer between 1024 and 65535." >&2
  exit 1
fi

UV_BIN="$(command -v uv || true)"
if [ -z "$UV_BIN" ] && [ -x "$HOME/.local/bin/uv" ]; then
  UV_BIN="$HOME/.local/bin/uv"
fi

if [ -z "$UV_BIN" ]; then
  echo "Error: uv not found. Please install uv first." >&2
  exit 1
fi

UV_DIR="$(dirname "$UV_BIN")"
LAUNCH_PATH="${UV_DIR}:/opt/homebrew/bin:/usr/local/bin:${HOME}/.local/bin:/usr/bin:/bin"

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  s="${s//\"/&quot;}"
  s="${s//\'/&apos;}"
  printf '%s' "$s"
}

ESC_LABEL="$(xml_escape "$LABEL")"
ESC_UV_BIN="$(xml_escape "$UV_BIN")"
ESC_SERVER_PY="$(xml_escape "${DIR}/server.py")"
ESC_DIR="$(xml_escape "$DIR")"
ESC_LOG_DIR="$(xml_escape "$LOG_DIR")"
ESC_STDERR_LOG="$(xml_escape "$STDERR_LOG")"
ESC_LAUNCH_PATH="$(xml_escape "$LAUNCH_PATH")"

mkdir -p "$PLIST_DIR" "$LOG_DIR"
rm -f "$OLD_LOG_FILE"

# Stop existing LaunchAgent if loaded
launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true

# Stop any manually started server currently holding the port
if command -v lsof >/dev/null 2>&1; then
  EXISTING_PIDS="$(lsof -ti "tcp:${PORT}" -sTCP:LISTEN || true)"
  if [ -n "$EXISTING_PIDS" ]; then
    echo "Stopping existing process on port ${PORT}..."
    while IFS= read -r pid; do
      if [[ "$pid" =~ ^[0-9]+$ ]]; then
        kill "$pid" >/dev/null 2>&1 || true
      fi
    done <<< "$EXISTING_PIDS"
    sleep 1
  fi
fi

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ESC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${ESC_UV_BIN}</string>
    <string>run</string>
    <string>${ESC_SERVER_PY}</string>
    <string>--port</string>
    <string>${PORT}</string>
    <string>--log-dir</string>
    <string>${ESC_LOG_DIR}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ESC_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${ESC_LAUNCH_PATH}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/dev/null</string>
  <key>StandardErrorPath</key>
  <string>${ESC_STDERR_LOG}</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST_PATH" >/dev/null

launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
launchctl enable "gui/$(id -u)/${LABEL}"

echo "已安装并启动开机自启服务：${LABEL}"
echo "配置文件：${PLIST_PATH}"
echo "滚动日志目录：${LOG_DIR}（按天滚动，最多保留 3 个文件）"
sleep 1
if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "健康检查通过：http://127.0.0.1:${PORT}/health"
else
  echo "服务正在初始化中，稍等几秒可运行 curl http://127.0.0.1:${PORT}/health 确认。"
fi
