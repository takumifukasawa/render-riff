// vitest-related.mjs (TL15): a shader-compiler change must select the tests that import the
// compiler package, and `vitest related` must really list the output-pinning tests for it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  API_PACKAGE_MANIFESTS,
  API_PACKAGE_ROOTS,
  COMPILER_ENTRY,
  relatedRoots,
  scansSourceTree,
  STRUCTURAL_ROOTS,
  STRUCTURAL_TESTS,
} from './vitest-related.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('relatedRoots', () => {
  it('adds the compiler package entry for crates/shader-compiler* and the built dist', () => {
    for (const f of [
      'crates/shader-compiler/src/templates/x.wgsl',
      'crates/shader-compiler-wasm/src/lib.rs',
      'packages/shader-compiler-wasm/dist/shader_compiler_wasm.js',
    ]) {
      expect(relatedRoots([f])).toEqual([f, COMPILER_ENTRY]);
    }
  });
  it('leaves unrelated files alone', () => {
    expect(relatedRoots(['docs/a.md', 'scripts/x.mjs'])).toEqual(['docs/a.md', 'scripts/x.mjs']);
  });
  it('adds every whole-tree structural test for a change under apps/desktop/src or packages (X1-2)', () => {
    for (const f of ['apps/desktop/src/renderer/src/new-file.ts', 'packages/scene/src/new.ts'])
      expect(relatedRoots([f])).toEqual([f, ...STRUCTURAL_TESTS]);
    // no duplicates when a structural test itself changed
    const t = STRUCTURAL_TESTS[0];
    expect(relatedRoots([t])).toEqual([t, ...STRUCTURAL_TESTS.slice(1)]);
  });
  it('runs scripts/e2e-select.test.mjs when protocol.ts / preload-api.ts / channels.ts change (RR5)', () => {
    for (const f of [
      'apps/desktop/src/renderer/src/host/protocol.ts',
      'apps/desktop/src/shared/preload-api.ts',
      'apps/desktop/src/shared/channels.ts',
    ])
      expect(relatedRoots([f])).toContain('scripts/e2e-select.test.mjs');
  });
  it('adds them for a change under tools/ too (the focus rule test scans tools/rr-mcp/src, RX1)', () => {
    const f = 'tools/rr-mcp/src/new-tool.ts';
    expect(relatedRoots([f])).toEqual([f, ...STRUCTURAL_TESTS]);
    expect(STRUCTURAL_TESTS).toContain('tools/rr-mcp/src/no-launch.test.ts');
  });
  it('adds the API roots for a file that sets the version of app-mcp-bridge (S2c)', () => {
    for (const f of ['package-lock.json', 'apps/desktop/package.json'])
      expect(relatedRoots([f])).toEqual([f, ...API_PACKAGE_ROOTS]);
    expect(relatedRoots(['tools/rr-mcp/package.json'])).toEqual(
      expect.arrayContaining(API_PACKAGE_ROOTS),
    );
    // every manifest that names the package is in the list
    for (const root of STRUCTURAL_ROOTS)
      for (const e of readdirSync(join(ROOT, root))) {
        const f = `${root}${e}/package.json`;
        if (
          existsSync(join(ROOT, f)) &&
          readFileSync(join(ROOT, f), 'utf8').includes('"app-mcp-bridge"')
        )
          expect(API_PACKAGE_MANIFESTS).toContain(f);
      }
  });
  it('scansSourceTree: a directory listing of the tree yes, a temp-dir test no', () => {
    expect(scansSourceTree('const names = readdirSync(dir);')).toBe(true);
    expect(scansSourceTree('walkImportGraph(io, entry)')).toBe(true);
    expect(scansSourceTree('const d = mkdtempSync(x); readdirSync(d);')).toBe(false);
    expect(scansSourceTree("readFileSync(f, 'utf8')")).toBe(false);
  });
  // RX1 (M5): a test that lists the source tree is selected only through STRUCTURAL_TESTS
  it('every test that scans the source tree (scansSourceTree) is in STRUCTURAL_TESTS', () => {
    const tests = [];
    const walk = (dir) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (/\.test\.(tsx?|mjs)$/.test(e.name)) tests.push(p);
      }
    };
    for (const root of STRUCTURAL_ROOTS)
      for (const e of readdirSync(join(ROOT, root), { withFileTypes: true }))
        if (e.isDirectory() && existsSync(join(ROOT, root, e.name, 'src')))
          walk(`${root}${e.name}/src`);
    expect(tests.length).toBeGreaterThan(100);
    const missing = tests.filter(
      (t) => scansSourceTree(readFileSync(join(ROOT, t), 'utf8')) && !STRUCTURAL_TESTS.includes(t),
    );
    expect(
      missing,
      'add these to STRUCTURAL_TESTS in scripts/vitest-related.mjs (they read the tree with fs, so `--since` selects them only from there)',
    ).toEqual([]);
  });
  it('lists the structural tests that exist (window-split, ui-boundary, x1-boundary, ...)', () => {
    for (const t of ['window-split', 'ui-boundary', 'x1-boundary'])
      expect(STRUCTURAL_TESTS.some((f) => f.endsWith(`host/${t}.test.ts`))).toBe(true);
    for (const f of STRUCTURAL_TESTS) expect(existsSync(join(ROOT, f)), f).toBe(true);
  });
  it('selects the fixture and backmap tests for a crates/shader-compiler change', async () => {
    const { createVitest } = await import('vitest/node');
    const v = await createVitest('test', {
      watch: false,
      run: true,
      root: ROOT,
      related: relatedRoots(['crates/shader-compiler/src/lib.rs']),
      passWithNoTests: true,
    });
    try {
      const specs = (await v.getRelevantTestSpecifications()).map((s) => s.moduleId);
      for (const t of [
        'fixtures/fixtures.test.ts',
        'live/webgpu-natural.test.ts',
        'live/wgsl-backmap.test.ts',
      ])
        expect(
          specs.some((m) => m.endsWith(t)),
          t,
        ).toBe(true);
    } finally {
      await v.close();
    }
  }, 60_000);
  it('a new version of app-mcp-bridge selects every test that uses it (S2c)', async () => {
    const using = [];
    const walk = (dir) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (
          /\.test\.tsx?$/.test(e.name) &&
          readFileSync(join(ROOT, p), 'utf8').includes("'app-mcp-bridge/")
        )
          using.push(p);
      }
    };
    walk('apps/desktop/src');
    walk('tools/rr-mcp/src');
    expect(using.length).toBeGreaterThan(10);
    const { createVitest } = await import('vitest/node');
    const v = await createVitest('test', {
      watch: false,
      run: true,
      root: ROOT,
      related: relatedRoots(['package-lock.json']),
      passWithNoTests: true,
    });
    try {
      const specs = (await v.getRelevantTestSpecifications()).map((s) => s.moduleId);
      const missing = using.filter((t) => !specs.some((m) => m.endsWith(t)));
      expect(missing, 'add an API_PACKAGE_ROOTS entry these tests import').toEqual([]);
    } finally {
      await v.close();
    }
  }, 60_000);
  it('selects the structural tests for a new file nothing imports yet (X1-2)', async () => {
    const { createVitest } = await import('vitest/node');
    const v = await createVitest('test', {
      watch: false,
      run: true,
      root: ROOT,
      related: relatedRoots(['packages/scene/src/not-imported-anywhere.ts']),
      passWithNoTests: true,
    });
    try {
      const specs = (await v.getRelevantTestSpecifications()).map((s) => s.moduleId);
      for (const t of STRUCTURAL_TESTS)
        expect(
          specs.some((m) => m.endsWith(t)),
          t,
        ).toBe(true);
    } finally {
      await v.close();
    }
  }, 60_000);
});
