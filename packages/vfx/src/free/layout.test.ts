/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM, whose loader needs Node types.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import {
  FREE_LAYOUT,
  FREE_PARAMS_FLOATS,
  FREE_PARTICLE_FLOATS,
  freeWorkgroupCount,
  writeFreeParams,
} from './layout';

describe('free-particles layout mirror', () => {
  it('equals the compiler templateLayout() (drift guard)', () => {
    // Requires `npm run build:wasm`.
    expect(FREE_LAYOUT).toEqual(loadShaderCompiler().templateLayout());
  });

  it('derives float counts from the byte layout', () => {
    expect(FREE_PARTICLE_FLOATS * 4).toBe(FREE_LAYOUT.particle.size);
    expect(FREE_PARAMS_FLOATS * 4).toBe(FREE_LAYOUT.params.size);
  });

  it('packs Params as Float32Array(32)', () => {
    const out = new Float32Array(FREE_PARAMS_FLOATS).fill(-1);
    const audio = Array.from({ length: 8 }, (_, i) => i + 1);
    const midi = Array.from({ length: 16 }, (_, i) => 100 + i);
    writeFreeParams(out, { time: 2.5, deltaTime: 0.25, width: 640, height: 480, audio, midi });
    expect(Array.from(out.slice(0, 4))).toEqual([2.5, 0.25, 640, 480]);
    expect(Array.from(out.slice(4, 12))).toEqual(audio);
    expect(Array.from(out.slice(12, 28))).toEqual(midi);
    // no timeline: timelineTime / timelineDeltaTime = time / deltaTime
    expect(Array.from(out.slice(28, 30))).toEqual([2.5, 0.25]);
  });

  it('TL09: timelineTime / timelineDeltaTime come from the timeline clock when given', () => {
    const out = new Float32Array(FREE_PARAMS_FLOATS).fill(-1);
    writeFreeParams(out, {
      time: 2.5,
      deltaTime: 0.25,
      width: 1,
      height: 1,
      timeline: { time: 40, dt: 0.5 },
    });
    expect(Array.from(out.slice(0, 2))).toEqual([2.5, 0.25]);
    expect(Array.from(out.slice(28, 30))).toEqual([40, 0.5]);
  });

  it('zeroes audio / midi when not given (stage 1)', () => {
    const out = new Float32Array(FREE_PARAMS_FLOATS).fill(-1);
    writeFreeParams(out, { time: 1, deltaTime: 0.5, width: 1, height: 1 });
    expect(Array.from(out.slice(4, 28))).toEqual(new Array(24).fill(0));
  });

  it('computes a 1-D dispatch size', () => {
    expect(freeWorkgroupCount(1)).toBe(1);
    expect(freeWorkgroupCount(64)).toBe(1);
    expect(freeWorkgroupCount(65)).toBe(2);
    expect(freeWorkgroupCount(1_000_000)).toBe(15_625);
  });
});
