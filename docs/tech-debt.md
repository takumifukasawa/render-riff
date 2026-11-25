# tech-debt — 既知の負債

<!-- 負債は高金利のローン。溜めて一括返済するより、小さく継続的に返す。
     `harness gc` はここに載っている項目の放置日数を報告する。返済したら行を消さず「返済済 (コミット)」にする。 -->

| # | 内容 | 影響範囲 | 起票日 | 状態 |
|---|---|---|---|---|
| 1 | 例: `src/x` が `ui` 層から `repository` を直接参照している | 依存方向の不変条件違反 | YYYY-MM-DD | 未着手 / 着手中 / 返済済 |

## 2026-11-25 `scripts/build-wasm.sh` ignores `CARGO_TARGET_DIR`
- It reads a relative `target/`, so a shared target dir needs a `target` symlink (seen in parallel worktrees, T04).
- Fix: resolve the target dir via `cargo metadata --format-version 1 | jq -r .target_directory`.

## 2026-11-25 Renderer tsconfig includes `node` types
- `apps/desktop/tsconfig.web.json` got `types: ["node", "vite/client"]` because the renderer type-imports `packages/shader-compiler-wasm/src/index.ts`, which imports `node:*`.
- Fix: split the WASM package's pure result types into a node-free module and drop `node` from the renderer types.

## 2026-11-25 Node-only renderer tests type-check under the web tsconfig
- `engine/layout.test.ts` and `engine/fixtures.test.ts` use `/// <reference types="node" />`, so Node globals leak into the web type check (T05).
- Fix: exclude `**/*.test.ts` from `tsconfig.web.json` and add a test tsconfig. Same fix covers the `node` types entry above.

## 2026-11-25 Inlined constant expressions have no map entry of their own
- WebGPU-only errors in constant-evaluated calls (`smoothstep` with equal edges, `ldexp` overflow) underline the enclosing `vec3(...)` instead of the call (T06), because the WGSL writer inlines constant expressions without a span entry.
- Accepted for stage 1 as "narrowest available evidence". Fix: record spans for inlined const expressions in `crates/shader-compiler/patches/0002-record-span-map.patch`.
