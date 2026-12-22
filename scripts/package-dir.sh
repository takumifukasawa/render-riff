#!/usr/bin/env bash
# Build the unsigned arm64 .app (dir target). Packaging must never bake test hooks or dev
# measurement flags into the renderer, even if they are exported in the calling shell, so every
# VITE_* switch is unset for the whole build. smoke-packaged.sh asserts the result.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../apps/desktop"
unset VITE_RENDER_RIFF_TEST_HOOKS VITE_RENDER_RIFF_SELFTEST VITE_APPLY_METRICS \
  VITE_COMPILER_SMOKE VITE_RENDER_RIFF_MEASURE
# Own output dir (F408): neither `npm run dev` / `npm run build` (out/) nor the e2e build
# (out-e2e/) share it. electron-builder.yml maps out-package/ to out/ inside app.asar.
npx electron-vite build --outDir out-package
# F6-8: the web player's build ships as a resource (electron-builder.yml extraResources `player`)
npm run build -w @render-riff/player
test -f ../player/dist/index.html
npx electron-builder --dir --mac --arm64 --config electron-builder.yml \
  "-c.electronVersion=$(node -p "require('electron/package.json').version")"
