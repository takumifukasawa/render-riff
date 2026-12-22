/// <reference types="node" />
// Node-only: loads the shader-compiler WASM (naga validation of the generated kernels).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import {
  COUNTER,
  LANE_UNIFORM_BYTES,
  VFX_PARTICLE_BYTES,
  VFX_PARTICLE_FIELDS,
  writeLaneUniform,
} from './layout';
import { resolveEffect, VFX_PARAM_SLOTS } from './schema';

describe('VFX lane layout', () => {
  it('keeps the alive count at counters[0]', () => {
    expect(COUNTER.alive).toBe(0);
  });

  it('the WGSL Particle struct has the layout field order (AoS, 5 x vec4, 80 B)', () => {
    const wgsl = generateLaneShaders(resolveEffect(POINT_CLOUD)).post;
    const names = VFX_PARTICLE_FIELDS.map((f) => `${f}: vec4f`).join(', ');
    expect(wgsl).toContain(`struct Particle { ${names} };`);
    expect(VFX_PARTICLE_BYTES).toBe(VFX_PARTICLE_FIELDS.length * 16);
  });

  it('packs the Lane uniform', () => {
    expect(LANE_UNIFORM_BYTES).toBe(32 + VFX_PARAM_SLOTS * 4);
    const buf = new ArrayBuffer(LANE_UNIFORM_BYTES);
    const params = new Float32Array(VFX_PARAM_SLOTS).map((_, i) => i);
    writeLaneUniform(buf, {
      time: 1.5,
      dt: 0.25,
      throttle: 0.5,
      capacity: 98304,
      spawnRequest: 7,
      frame: 9,
      vertsPerParticle: 6,
      flags: 5,
      params,
    });
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    expect([f[0], f[1], f[2]]).toEqual([1.5, 0.25, 0.5]);
    expect(Array.from(u.slice(3, 8))).toEqual([98304, 7, 9, 6, 5]);
    expect(Array.from(f.slice(8))).toEqual(Array.from(params));
  });
});

describe('R416 post kernel re-seed check', () => {
  it('every built-in lane post kernel validates in naga', async () => {
    const { BUILTIN_EFFECT_LIST } = await import('./effects');
    const { resolveEffect } = await import('./schema');
    const sc = loadShaderCompiler();
    for (const def of BUILTIN_EFFECT_LIST) {
      const post = generateLaneShaders(resolveEffect(def)).post;
      expect(post).toContain('vfxNeedsReseed(');
      const r = sc.validateWgsl(post);
      expect(r.message, def.id).toBeNull();
      expect(r.ok, def.id).toBe(true);
    }
  });
});
