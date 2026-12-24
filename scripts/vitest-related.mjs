#!/usr/bin/env node
// `vitest related` for `harness check --since` (TL15). vitest follows the import graph only, but the
// shader compiler's output (WGSL / GLSL templates, naga numbering and spans) comes from the Rust crates
// via the WASM build, which no test imports. A change under crates/shader-compiler* or the built
// package therefore selected none of the tests that pin the compiler output (engine WGSL fixtures,
// backmap / natural-error tests). Those tests all import packages/shader-compiler-wasm/src/index.ts,
// so a compiler change adds that entry file to the related set.
// X1-2: the whole-tree structural tests (import / directory ratchets, source scans) read the tree
// through `fs`, not through imports, so a new or changed file that none of them imports selected
// none of them. Any change under apps/desktop/src or packages adds them all to the related set
// (passed as roots: vitest related always selects a test file given as a root). A new test that
// scans the source tree goes into STRUCTURAL_TESTS; RX1: vitest-related.test.mjs fails for a test
// under {apps,packages,tools}/*/src that `scansSourceTree` matches and the list lacks.
// S2c: the external API's mechanics come from the npm package `app-mcp-bridge` (decision 0047). A new
// version changes only a manifest or the lock file, which no test imports: that adds the
// two app files that every API or MCP test reaches, and the focus rule test, which reads the package.
// CLI: node scripts/vitest-related.mjs <changed file>...   (runs `vitest related --run --passWithNoTests`)
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const COMPILER_ENTRY = 'packages/shader-compiler-wasm/src/index.ts';
const COMPILER_PREFIXES = ['crates/shader-compiler', 'packages/shader-compiler-wasm/dist/'];

/** The files that say which version of `app-mcp-bridge` is installed. */
export const API_PACKAGE_MANIFESTS = [
  'package-lock.json',
  'apps/desktop/package.json',
  'tools/rr-mcp/package.json',
];
export const API_PACKAGE_ROOTS = [
  'apps/desktop/src/main/api/app-identity.ts',
  'apps/desktop/src/shared/api/protocol.ts',
  'tools/rr-mcp/src/no-launch.test.ts',
];

const R = 'apps/desktop/src/renderer/src';
/** Tests that scan the source tree with `fs` (whole-tree structure checks). */
export const STRUCTURAL_TESTS = [
  `${R}/host/window-split.test.ts`,
  `${R}/host/ui-boundary.test.ts`,
  `${R}/host/x1-boundary.test.ts`,
  // F6-4: the output core's import walker (no React / editor / window.api on the player path)
  `${R}/host/output-core-boundary.test.ts`,
  // F6-7: the web player's bundle walker (from apps/player/index.html's entry)
  'apps/player/src/bundle-boundary.test.ts',
  `${R}/styles/no-backdrop-filter.test.ts`,
  `${R}/styles/raw-class-contrast.test.ts`,
  `${R}/commands/keymap.test.ts`,
  `${R}/scene/extensions.test.ts`,
  'apps/desktop/src/shared/build-flags.test.ts',
  'packages/features/src/coverage.test.ts',
  // the focus rule (AGENTS.md): no Electron launch / spawn in the MCP server and in the installed
  // package app-mcp-bridge, scanned with readdirSync
  'tools/rr-mcp/src/no-launch.test.ts',
  // RR5: reads protocol.ts / preload-api.ts / channels.ts and e2e/areas.json (must stay type-only)
  'scripts/e2e-select.test.mjs',
  // TS08: the channels contract reads every main / preload source file
  'apps/desktop/src/shared/channels.contract.test.ts',
];
const STRUCTURAL_PREFIXES = ['apps/desktop/src/', 'apps/player/', 'packages/', 'tools/'];
/** Folders whose `<name>/src` hold the tests that vitest-related.test.mjs checks against the list. */
export const STRUCTURAL_ROOTS = ['apps/', 'packages/', 'tools/'];

/**
 * A test that reads the source tree through a directory listing or the import walker (not through
 * imports), so `vitest related` cannot select it from a changed file: it belongs in STRUCTURAL_TESTS.
 * Tests that list only a temp dir they made (`mkdtemp`) do not count.
 */
export function scansSourceTree(text) {
  return (
    /\breaddirSync\b|\breaddir\(|\bsourceFilesUnder\b|\bwalkImportGraph\b|\bcreateGraphIo\b|\bglobSync\b|import\.meta\.glob/.test(
      text,
    ) && !/\bmkdtemp/.test(text)
  );
}

/** Changed files + the extra roots whose importers must be re-tested (pure). */
export function relatedRoots(files) {
  const out = [...files];
  const add = (f) => {
    if (!out.includes(f)) out.push(f);
  };
  if (files.some((f) => COMPILER_PREFIXES.some((p) => f.startsWith(p)))) add(COMPILER_ENTRY);
  if (files.some((f) => API_PACKAGE_MANIFESTS.includes(f))) API_PACKAGE_ROOTS.forEach(add);
  // build output (packages/*/dist) is not source: the structural tests never read it
  const source = (f) => STRUCTURAL_PREFIXES.some((p) => f.startsWith(p)) && !f.includes('/dist/');
  if (files.some(source)) STRUCTURAL_TESTS.forEach(add);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const roots = relatedRoots(process.argv.slice(2));
  const r = spawnSync('npx', ['vitest', 'related', '--run', '--passWithNoTests', ...roots], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  process.exit(r.status ?? 1);
}
