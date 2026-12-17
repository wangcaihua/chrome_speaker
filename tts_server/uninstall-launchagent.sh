#!/usr/bin/env bash
set -euo pipefail

LABEL="com.chrome-reader.edge-tts"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"

launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"

echo "已停止并移除开机自启服务：${LABEL}"
