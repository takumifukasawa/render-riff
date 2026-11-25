/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM, whose loader needs Node types.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import defaultGlsl from './acceleration-default.glsl?raw';
import defaultWgsl from './acceleration-default.wgsl?raw';
import altGlsl from './acceleration-alt.glsl?raw';
import altWgsl from './acceleration-alt.wgsl?raw';

const REGEN = 'Regenerate: node --experimental-strip-types scripts/gen-engine-fixtures.ts';

describe('engine WGSL fixtures', () => {
  const sc = loadShaderCompiler();
  it.each([
    ['acceleration-default', defaultGlsl, defaultWgsl],
    ['acceleration-alt', altGlsl, altWgsl],
  ])('%s.wgsl matches the compiler output', (name, glsl, wgsl) => {
    const r = sc.compile(glsl);
    expect(r.diagnostics).toEqual([]);
    const header = `// GENERATED from ${name}.glsl by scripts/gen-engine-fixtures.ts. Do not edit.\n`;
    expect(wgsl, REGEN).toBe(header + r.wgsl);
  });
});
