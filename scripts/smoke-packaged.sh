#!/usr/bin/env bash
# Packaged-app smoke (T11, spec acceptance 8): build the unsigned arm64 .app (dir target),
# launch its binary in background mode with RENDER_RIFF_SMOKE=1 (compiles through the real
# utility process using the WASM under Resources/: the default sketch, then the default surface()
# and SDF map(p) templates; checks the shipped sample project (RV01); transforms a project script
# the way the scripts loader's main side serves it (SB02); opens the output window off-screen and
# lets it import project scripts over rr-script: (PK1); then quit) and assert ok=true.
# Uses a throwaway userData dir so the user's real sketches are never touched.
# Never uses `open`: the binary is run directly with RENDER_RIFF_BACKGROUND=1, and from an APFS
# clone of the built .app whose Info.plist has LSUIElement=true (re-signed ad-hoc), so macOS
# cannot activate it at launch (T313; same mechanism as scripts/electron-bg.mjs). The built .app
# itself stays untouched.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(uname -s)-$(uname -m)" != "Darwin-arm64" ]; then
  echo "smoke-packaged: skipped (needs macOS arm64)"; exit 0
fi

npm run package:dir >/dev/null 2>&1 || { echo "package:dir failed; run: npm run package:dir"; exit 1; }
APP=apps/desktop/dist/package/mac-arm64/RenderRiff.app
# Packaging must never bake test hooks: neither the build output that went into app.asar nor the
# asar itself may install any test-hook global. The names are listed once, in
# apps/desktop/src/shared/build-flags.ts (TEST_HOOK_GLOBALS; R413). A name may still appear in a
# comment, so the check looks for an assignment (`__renderRiffX =`, not `==` / `===`).
HOOKS=$(grep -oE "'__renderRiff[A-Za-z0-9]+'" apps/desktop/src/shared/build-flags.ts | tr -d "'" | sort -u)
[ -n "$HOOKS" ] || { echo "no TEST_HOOK_GLOBALS found in apps/desktop/src/shared/build-flags.ts"; exit 1; }
for H in $HOOKS; do
  PAT="${H}[[:space:]]*=[^=]"
  if grep -rqE "$PAT" apps/desktop/out-package/renderer || grep -aqE "$PAT" "$APP/Contents/Resources/app.asar"; then
    echo "packaged renderer bundle installs $H (test hooks were baked in; gate it on a build-time constant, see build-flags.ts)"; exit 1
  fi
done
UD=$(mktemp -d)
LOG=$(mktemp)
BG=$(mktemp -d)
trap 'rm -rf "$UD" "$LOG" "$BG"' EXIT

# LSUIElement clone of the packaged app (the smoke checks paths under Contents/, which the clone keeps).
cp -c -R "$APP" "$BG/RenderRiff.app" 2>/dev/null || cp -R "$APP" "$BG/RenderRiff.app"
plutil -replace LSUIElement -bool YES "$BG/RenderRiff.app/Contents/Info.plist"
codesign --force --deep -s - "$BG/RenderRiff.app" >/dev/null 2>&1 || { echo "ad-hoc re-sign of the LSUIElement clone failed"; exit 1; }
BIN="$BG/RenderRiff.app/Contents/MacOS/RenderRiff"

# env -u: the default run, whatever this shell exports (R702 S6: the endpoint is off by default)
env -u RENDER_RIFF_API_ENDPOINT -u ELECTRON_RENDERER_URL RENDER_RIFF_BACKGROUND=1 RENDER_RIFF_SMOKE=1 "$BIN" --user-data-dir="$UD" >"$LOG" 2>&1 &
PID=$!
# 60 s: the app's own smoke timer is 45 s (main/index.ts), the PK1 output window check up to 20 s of it
for _ in $(seq 1 120); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$PID" 2>/dev/null; then kill "$PID" 2>/dev/null || true; echo "smoke timed out"; cat "$LOG"; exit 1; fi
wait "$PID" || true

LINE=$(grep '^\[smoke\]' "$LOG" | tail -1 || true)
echo "$LINE"
echo "$LINE" | grep -q 'ok=true' || { echo "packaged smoke failed (ok=false: a compile or a check above is not ok). full log:"; cat "$LOG"; exit 1; }
# R413 (review 4b F7): the stage-4 templates (surface(), SDF map(p)) compiled too
for T in surface map; do
  echo "$LINE" | grep -q " $T=ok" || { echo "packaged app did not compile the $T template. full log:"; cat "$LOG"; exit 1; }
done
echo "$LINE" | grep -q 'packaged=true' || { echo "not running as packaged"; exit 1; }
echo "$LINE" | grep -q "wasm=.*/Contents/Resources/shader-compiler-wasm/" || { echo "wasm not under Resources"; exit 1; }
if echo "$LINE" | grep -q 'app.asar'; then echo "wasm path is inside app.asar"; exit 1; fi
test -f "$UD/sketches/default/acceleration.glsl" || { echo "default sketch not created in userData"; exit 1; }
# the packaged app keeps its own userData folder, apart from `npm run dev` (app name = productName)
grep -aqE '"productName": *"RenderRiff"' "$APP/Contents/Resources/app.asar" || { echo "app.asar package.json has no productName RenderRiff: the app would share userData with npm run dev; check extraMetadata in electron-builder.yml"; exit 1; }
# the app icon (electron-builder.yml mac.icon), not Electron's default
cmp -s apps/desktop/resources/icon/icon.icns "$APP/Contents/Resources/icon.icns" || { echo "Resources/icon.icns is not apps/desktop/resources/icon/icon.icns: check mac.icon in electron-builder.yml"; exit 1; }
# RV01: the sample project a first New Project copies ships in Resources (electron-builder
# extraResources) with its project.json; the app checked it too (main/project-new.ts checkSampleProjectDir)
test -f "$APP/Contents/Resources/sample-project/project.json" || { echo "Resources/sample-project/project.json missing from the build"; exit 1; }
# F6-8: the web player's build ships in Resources (File > Export Web Player... copies it)
test -f "$APP/Contents/Resources/player/index.html" || { echo "Resources/player/index.html missing from the build"; exit 1; }
echo "$LINE" | grep -q ' sample=ok' || { echo "packaged app found no usable sample project. full log:"; cat "$LOG"; exit 1; }
# R702 (S6, 0021 G): the external API endpoint is off in the packaged app unless env / switch asks
echo "$LINE" | grep -q ' api=off' || { echo "packaged app would open the external API endpoint by default (expected api=off). full log:"; cat "$LOG"; exit 1; }
# SB02 (decision 0022 E): the project scripts loader's main side (stripTypeScriptTypes + the bundled
# es-module-lexer) transformed a script the way main serves one (main/script-transform.ts smokeScript).
echo "$LINE" | grep -q ' script=ok' || { echo "packaged app could not transform a project script (expected script=ok). full log:"; cat "$LOG"; exit 1; }
# PK1: the output window (background mode: off-screen, never focused) on a temp copy of the sample
# project with built-in scripts imported them over rr-script: and they evaluated (main/smoke-output.ts,
# renderer/src/scripts/script-smoke.ts): the privileged scheme works with this build's fuses / asar.
echo "$LINE" | grep -q ' outputScript=ok' || { echo "packaged output window could not import a project script over rr-script: (expected outputScript=ok). full log:"; cat "$LOG"; exit 1; }
# SB04 (decision 0022 E): the type definitions the app writes into a project (.render-riff/types, from
# the script-types resource) can be written from this build.
echo "$LINE" | grep -q ' types=ok' || { echo "packaged app could not write the project type definitions (expected types=ok). full log:"; cat "$LOG"; exit 1; }
echo "smoke-packaged: OK"
