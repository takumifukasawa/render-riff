#!/usr/bin/env bash
# Build the unsigned arm64 .app (dir target). Packaging must never bake test hooks or dev
# measurement flags into the renderer, even if they are exported in the calling shell, so every
# VITE_* switch is unset for the whole build. smoke-packaged.sh asserts the result.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../apps/desktop"
unset VITE_RENDER_RIFF_TEST_HOOKS VITE_RENDER_RIFF_SELFTEST VITE_APPLY_METRICS \
  VITE_COMPILER_SMOKE VITE_RENDER_RIFF_MEASURE
# This build has no test hooks: the e2e build marker must not survive it (F405).
node ../../scripts/e2e-build-marker.mjs clear
npx electron-vite build
npx electron-builder --dir --mac --arm64 --config electron-builder.yml \
  "-c.electronVersion=$(node -p "require('electron/package.json').version")"
