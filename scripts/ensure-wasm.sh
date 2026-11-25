#!/usr/bin/env bash
# Build the shader-compiler WASM only when packages/shader-compiler-wasm/dist is missing, so a
# fresh clone's `npm run dev` / `dev:bg` does not start an app whose compiler cannot load.
# Wired as `predev` / `predev:bg` in apps/desktop/package.json.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dist="$root/packages/shader-compiler-wasm/dist"
if [ -f "$dist/shader_compiler_wasm.js" ] && [ -f "$dist/shader_compiler_wasm_bg.wasm" ]; then
  exit 0
fi
echo "ensure-wasm: $dist is missing; building (npm run build:wasm)"
bash "$root/scripts/build-wasm.sh"
