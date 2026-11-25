#!/usr/bin/env bash
# Packaged-app smoke (T11, spec acceptance 8): build the unsigned arm64 .app (dir target),
# launch its binary in background mode with RENDER_RIFF_SMOKE=1 (one compile through the
# real utility process using the WASM under Resources/, then quit) and assert ok=true.
# Uses a throwaway userData dir so the user's real sketches are never touched.
# Never uses `open`: the binary is run directly with RENDER_RIFF_BACKGROUND=1 (no focus steal).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(uname -s)-$(uname -m)" != "Darwin-arm64" ]; then
  echo "smoke-packaged: skipped (needs macOS arm64)"; exit 0
fi

npm run package:dir >/dev/null 2>&1 || { echo "package:dir failed; run: npm run package:dir"; exit 1; }
APP=apps/desktop/dist/package/mac-arm64/RenderRiff.app
BIN="$APP/Contents/MacOS/RenderRiff"
# Packaging must never bake test hooks: neither the build output that went into app.asar nor the
# asar itself may contain the hook name (it is only referenced when VITE_RENDER_RIFF_TEST_HOOKS=1).
if grep -rq '__renderRiffTest' apps/desktop/out/renderer || grep -aq '__renderRiffTest' "$APP/Contents/Resources/app.asar"; then
  echo "packaged renderer bundle contains __renderRiffTest (test hooks were baked in)"; exit 1
fi
UD=$(mktemp -d)
LOG=$(mktemp)
trap 'rm -rf "$UD" "$LOG"' EXIT

RENDER_RIFF_BACKGROUND=1 RENDER_RIFF_SMOKE=1 "$BIN" --user-data-dir="$UD" >"$LOG" 2>&1 &
PID=$!
for _ in $(seq 1 60); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$PID" 2>/dev/null; then kill "$PID" 2>/dev/null || true; echo "smoke timed out"; cat "$LOG"; exit 1; fi
wait "$PID" || true

LINE=$(grep '^\[smoke\]' "$LOG" | tail -1 || true)
echo "$LINE"
echo "$LINE" | grep -q 'ok=true' || { echo "packaged app did not compile. full log:"; cat "$LOG"; exit 1; }
echo "$LINE" | grep -q 'packaged=true' || { echo "not running as packaged"; exit 1; }
echo "$LINE" | grep -q "wasm=.*/Contents/Resources/shader-compiler-wasm/" || { echo "wasm not under Resources"; exit 1; }
if echo "$LINE" | grep -q 'app.asar'; then echo "wasm path is inside app.asar"; exit 1; fi
test -f "$UD/sketches/default/acceleration.glsl" || { echo "default sketch not created in userData"; exit 1; }
echo "smoke-packaged: OK"
