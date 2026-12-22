#!/usr/bin/env sh
set -eu

# Android Termux / Linux SBC (arm64/amd64) headless starter
DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
export AIRI_DATA_DIR="${AIRI_DATA_DIR:-$HOME/.airi-headless}"
export AIRI_HOST="${AIRI_HOST:-0.0.0.0}"
export AIRI_PORT="${AIRI_PORT:-18800}"
# auto: prefers @opencode/sdk with pty-fallback.cjs; drops cleanly to pure-JS lite kernel if missing
export AIRI_ENGINE="${AIRI_ENGINE:-auto}"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js >= 22 is required. On Termux run: pkg install nodejs"
  exit 1
fi

exec node "$DIR/src/server.mjs" "$@"
