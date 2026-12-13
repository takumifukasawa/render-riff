// vitest-related.mjs (TL15): a shader-compiler change must select the tests that import the
// compiler package, and `vitest related` must really list the output-pinning tests for it.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPILER_ENTRY, relatedRoots, STRUCTURAL_TESTS } from './vitest-related.mjs';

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
