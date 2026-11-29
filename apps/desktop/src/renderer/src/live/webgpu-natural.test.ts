/// <reference types="node" />
// Naturally occurring post-conversion errors: GLSL that naga accepts but
// WebGPU (Dawn/Tint in Electron 45, Apple M-series, 2026-11-25) rejects with a
// positioned getCompilationInfo() message. The messages below were recorded
// from the dev self-test (VITE_RENDER_RIFF_SELFTEST=1); they are NOT
// substitution tests. Vitest has no WebGPU, so the recorded offset/length are
// replayed through the back-mapping. R416 moved the same expression to offset 983 / line 44 (the
// template's `Reseeds` struct + binding are declared before the functions); the text at the
// position is drift-guarded below.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { backmapWebGpuMessage } from './wgsl-backmap';

const sc = loadShaderCompiler();
const wrap = (body: string) =>
  `vec3 acceleration(vec3 position, vec3 velocity, float time) {\n    // 自然発生の候補（日本語コメント）\n    ${body}\n}\n`;

const CASES = [
  {
    name: 'smoothstep with equal edges (const-eval)',
    glsl: wrap('return vec3(smoothstep(1.0, 1.0, 0.5)) - velocity;'),
    message: {
      type: 'error',
      message: "smoothstep called with 'low' (1.0) equal to 'high' (1.0)",
      offset: 983,
      length: 24,
      lineNum: 44,
      linePos: 18,
    },
    wgslText: 'smoothstep(1f, 1f, 0.5f)',
    // The call is a constant expression the WGSL writer inlines without its own
    // map entry; the narrowest evidence is the enclosing `vec3(...)`.
    glslText: 'vec3(smoothstep(1.0, 1.0, 0.5))',
  },
  {
    name: 'ldexp exponent overflow (const-eval)',
    glsl: wrap('return vec3(ldexp(1.0, 200)) - velocity;'),
    message: {
      type: 'error',
      message: 'e2 must be less than or equal to 128',
      offset: 983,
      length: 15,
      lineNum: 44,
      linePos: 18,
    },
    wgslText: 'ldexp(1f, 200i)',
    glslText: 'vec3(ldexp(1.0, 200))',
  },
];

describe('natural WebGPU-only errors map back to the GLSL', () => {
  it.each(CASES)('$name', ({ glsl, message, wgslText, glslText }) => {
    const r = sc.compile(glsl);
    expect(r.diagnostics).toEqual([]); // naga accepts it
    const wgsl = r.wgsl!;
    // The recorded position still points at the same WGSL text (drift guard).
    expect(wgsl.slice(message.offset, message.offset + message.length)).toBe(wgslText);
    const b = backmapWebGpuMessage(message, { wgsl, map: r.map }, 'acceleration');
    expect(b.range).not.toBeNull();
    expect(glsl.slice(b.range!.from, b.range!.to)).toBe(glslText);
  });
});
