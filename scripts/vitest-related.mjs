#!/usr/bin/env node
// `vitest related` for `harness check --since` (TL15). vitest follows the import graph only, but the
// shader compiler's output (WGSL / GLSL templates, naga numbering and spans) comes from the Rust crates
// via the WASM build, which no test imports. A change under crates/shader-compiler* or the built
// package therefore selected none of the tests that pin the compiler output (engine WGSL fixtures,
// backmap / natural-error tests). Those tests all import packages/shader-compiler-wasm/src/index.ts,
// so a compiler change adds that entry file to the related set.
// CLI: node scripts/vitest-related.mjs <changed file>...   (runs `vitest related --run --passWithNoTests`)
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const COMPILER_ENTRY = 'packages/shader-compiler-wasm/src/index.ts';
const COMPILER_PREFIXES = ['crates/shader-compiler', 'packages/shader-compiler-wasm/dist/'];

/** Changed files + the extra roots whose importers must be re-tested (pure). */
export function relatedRoots(files) {
  const touchesCompiler = files.some((f) => COMPILER_PREFIXES.some((p) => f.startsWith(p)));
  return touchesCompiler && !files.includes(COMPILER_ENTRY) ? [...files, COMPILER_ENTRY] : files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const roots = relatedRoots(process.argv.slice(2));
  const r = spawnSync('npx', ['vitest', 'related', '--run', '--passWithNoTests', ...roots], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  process.exit(r.status ?? 1);
}
