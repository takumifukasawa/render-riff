/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM, whose loader needs Node types.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import {
  ENGINE_LAYOUT,
  PARAMS_FLOATS,
  PARTICLE_FLOATS,
  workgroupCount,
  writeParams,
} from './layout';

describe('engine layout mirror', () => {
  it('equals the compiler templateLayout() (drift guard)', () => {
    // Requires `npm run build:wasm`.
    expect(ENGINE_LAYOUT).toEqual(loadShaderCompiler().templateLayout());
  });

  it('derives float counts from the byte layout', () => {
    expect(PARTICLE_FLOATS * 4).toBe(ENGINE_LAYOUT.particle.size);
    expect(PARAMS_FLOATS * 4).toBe(ENGINE_LAYOUT.params.size);
  });

  it('packs Params as Float32Array(28)', () => {
    const out = new Float32Array(PARAMS_FLOATS).fill(-1);
    const audio = Array.from({ length: 8 }, (_, i) => i + 1);
    const midi = Array.from({ length: 16 }, (_, i) => 100 + i);
    writeParams(out, { time: 2.5, deltaTime: 0.25, width: 640, height: 480, audio, midi });
    expect(Array.from(out.slice(0, 4))).toEqual([2.5, 0.25, 640, 480]);
    expect(Array.from(out.slice(4, 12))).toEqual(audio);
    expect(Array.from(out.slice(12, 28))).toEqual(midi);
  });

  it('zeroes audio / midi when not given (stage 1)', () => {
    const out = new Float32Array(PARAMS_FLOATS).fill(-1);
    writeParams(out, { time: 1, deltaTime: 0.5, width: 1, height: 1 });
    expect(Array.from(out.slice(4))).toEqual(new Array(24).fill(0));
  });

  it('computes a 1-D dispatch size', () => {
    expect(workgroupCount(1)).toBe(1);
    expect(workgroupCount(64)).toBe(1);
    expect(workgroupCount(65)).toBe(2);
    expect(workgroupCount(1_000_000)).toBe(15_625);
  });
});
