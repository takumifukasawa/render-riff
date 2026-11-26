#!/usr/bin/env bash
# Build crates/shader-compiler-wasm to WASM and generate Node bindings into
# packages/shader-compiler-wasm/dist/ (gitignored).
#
#   cargo build --target wasm32-unknown-unknown --release -p shader-compiler-wasm
#   .tools/bin/wasm-bindgen --target nodejs ...
#
# No wasm-pack. wasm-bindgen-cli is installed repo-local into .tools/ at the
# exact version of the `wasm-bindgen` crate in Cargo.lock (they must match).
# Usage: bash scripts/build-wasm.sh   (or: npm run build:wasm)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

target=wasm32-unknown-unknown
crate=shader-compiler-wasm
out="packages/shader-compiler-wasm/dist"
tools="$root/.tools"
bindgen="$tools/bin/wasm-bindgen"

if command -v rustup >/dev/null 2>&1 && ! rustup target list --installed | grep -qx "$target"; then
  echo "build-wasm: adding rust target $target"
  rustup target add "$target"
fi

cargo build --target "$target" --release -p "$crate"

# Exact wasm-bindgen version from Cargo.lock (after the build updated it).
version="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' Cargo.lock)"
if [ -z "$version" ]; then
  echo "build-wasm: wasm-bindgen not found in Cargo.lock. Run: cargo generate-lockfile" >&2
  exit 1
fi

have=""
[ -x "$bindgen" ] && have="$("$bindgen" --version | awk '{print $2}')"
if [ "$have" != "$version" ]; then
  echo "build-wasm: installing wasm-bindgen-cli =$version into .tools/ (had: ${have:-none})"
  cargo install --locked --root "$tools" wasm-bindgen-cli --version "=$version"
fi

# Honour CARGO_TARGET_DIR / build.target-dir: ask cargo where the target dir is.
target_dir="$(cargo metadata --format-version 1 --no-deps | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).target_directory))')"

rm -rf "$out"
"$bindgen" --target nodejs --out-dir "$out" "$target_dir/$target/release/${crate//-/_}.wasm"
# The workspace is "type": "module"; the nodejs target emits CommonJS.
printf '{ "type": "commonjs" }\n' > "$out/package.json"
echo "build-wasm: wrote $out ($(du -sh "$out" | cut -f1))"
