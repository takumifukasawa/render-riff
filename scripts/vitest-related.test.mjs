// vitest-related.mjs (TL15): a shader-compiler change must select the tests that import the
// compiler package, and `vitest related` must really list the output-pinning tests for it.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPILER_ENTRY, relatedRoots } from './vitest-related.mjs';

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
    expect(relatedRoots(['apps/desktop/src/a.ts'])).toEqual(['apps/desktop/src/a.ts']);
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
});
