#!/usr/bin/env bash
set -euo pipefail

NODE_BIN=""
for candidate in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  echo "[token-usage] node executable not found in PATH, /opt/homebrew/bin, or /usr/local/bin" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec "$NODE_BIN" "$SCRIPT_DIR/server.mjs" "$@"
