/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM, whose loader needs Node types.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { accelerationModuleSource } from '@render-riff/vfx';
import defaultGlsl from './acceleration-default.glsl?raw';
import altGlsl from './acceleration-alt.glsl?raw';
import defaultModule from './free-acceleration-default.json';

const REGEN = 'Regenerate: npx tsx scripts/gen-engine-fixtures.ts';

describe('engine fixtures (G2c: the built-in free-particles module)', () => {
  const sc = loadShaderCompiler();
  it('free-acceleration-default.json is the compiler output for acceleration-default.glsl', () => {
    const r = sc.compileVfxModule('acceleration', accelerationModuleSource(defaultGlsl));
    expect(r.diagnostics).toEqual([]);
    expect(JSON.parse(JSON.stringify(r)), REGEN).toEqual(defaultModule);
  });

  it('acceleration-alt.glsl compiles as a module too', () => {
    expect(sc.compileVfxModule('acceleration', accelerationModuleSource(altGlsl)).ok).toBe(true);
  });
});
