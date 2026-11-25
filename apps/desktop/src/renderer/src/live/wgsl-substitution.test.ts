/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM (requires `npm run build:wasm`).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler, type CompileResult } from '@render-riff/shader-compiler-wasm';
import { substituteWgsl } from './wgsl-substitution';
import { backmapWebGpuMessage, wgslLineCol } from './wgsl-backmap';

const sc = loadShaderCompiler();
const SRC = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // 渦（日本語コメント）
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;
const compiled = sc.compile(SRC) as CompileResult & { wgsl: string };

describe('substituteWgsl', () => {
  it('undefined-identifier: equal length, one identifier inside a user Expr replaced', () => {
    const s = substituteWgsl('undefined-identifier', compiled, 'acceleration');
    expect(s.wgsl.length).toBe(compiled.wgsl.length);
    expect(s.target).not.toBeNull();
    const t = s.target!;
    const original = compiled.wgsl.slice(t.wgslRange.from, t.wgslRange.to);
    const replaced = s.wgsl.slice(t.wgslRange.from, t.wgslRange.to);
    expect(replaced).not.toBe(original);
    expect(replaced).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    // The new name is not declared anywhere in the module.
    expect(compiled.wgsl.includes(replaced)).toBe(false);
    // Everything else is unchanged, so the map still describes `s.wgsl`.
    expect(s.wgsl.slice(0, t.wgslRange.from)).toBe(compiled.wgsl.slice(0, t.wgslRange.from));
    expect(s.wgsl.slice(t.wgslRange.to)).toBe(compiled.wgsl.slice(t.wgslRange.to));
    // A WebGPU error reported at the substituted identifier maps into the fragment.
    const { line, column } = wgslLineCol(s.wgsl, t.wgslRange.from);
    const b = backmapWebGpuMessage(
      {
        type: 'error',
        message: `unresolved value '${replaced}'`,
        offset: t.wgslRange.from,
        length: replaced.length,
        lineNum: line,
        linePos: column,
      },
      { wgsl: s.wgsl, map: compiled.map },
      'acceleration',
    );
    expect(b.range).toEqual(t.glslRange);
    expect(SRC.slice(b.range!.from, b.range!.to)).toBe('velocity');
    expect(b.range!.from).toBe(SRC.indexOf('velocity * 0.1'));
  });

  it('no-entry-point: renames `fn main(` with equal length', () => {
    const s = substituteWgsl('no-entry-point', compiled, 'acceleration');
    expect(s.wgsl.length).toBe(compiled.wgsl.length);
    expect(s.wgsl).not.toMatch(/\bfn main\(/);
    expect(s.target).toBeNull();
  });
});
