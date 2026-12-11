/// <reference types="node" />
// Node-only: loads the shader-compiler WASM (drift guard against the vfxUpdate template).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import {
  COUNTER,
  LANE_UNIFORM_BYTES,
  VFX_UPDATE_LAYOUT,
  writeLaneUniform,
  writeUpdateParams,
} from './layout';
import { resolveEffect, VFX_PARAM_SLOTS } from './schema';

describe('VFX lane layout', () => {
  it('mirrors vfxTemplateLayout() of the compiler', () => {
    expect(VFX_UPDATE_LAYOUT).toEqual(loadShaderCompiler().vfxTemplateLayout());
  });

  it('keeps the alive count at counters[0] (the GLSL template bounds check)', () => {
    expect(COUNTER.alive).toBe(VFX_UPDATE_LAYOUT.aliveCounter);
  });

  it('the WGSL Particle struct has the template field order (AoS, 4 x vec4)', () => {
    const wgsl = generateLaneShaders(resolveEffect(POINT_CLOUD)).post;
    const names = VFX_UPDATE_LAYOUT.particle.fields.map((f) => `${f.name}: vec4f`).join(', ');
    expect(wgsl).toContain(`struct Particle { ${names} };`);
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

  it('packs the update Params (96 bytes)', () => {
    const out = new Float32Array(VFX_UPDATE_LAYOUT.params.size / 4);
    const midi = Array.from({ length: 16 }, (_, i) => i / 16);
    writeUpdateParams(out, { time: 2, dt: 0.5, throttle: 0.75, laneSeed: 3, midi });
    expect(Array.from(out.slice(0, 4))).toEqual([2, 0.5, 0.75, 3]);
    expect(Array.from(out.slice(4, 20))).toEqual(midi.map((m) => Math.fround(m)));
    // no timeline: timelineTime / timelineDeltaTime = time / dt
    expect(Array.from(out.slice(20, 22))).toEqual([2, 0.5]);
  });

  it('TL09: update Params timelineTime / timelineDeltaTime follow the timeline clock', () => {
    const out = new Float32Array(VFX_UPDATE_LAYOUT.params.size / 4);
    writeUpdateParams(out, {
      time: 2,
      dt: 0.5,
      throttle: 0,
      laneSeed: 0,
      timeline: { time: 8, dt: 0.5 },
      timelineStep: { index: 0, count: 2 },
    });
    expect(Array.from(out.slice(0, 2))).toEqual([2, 0.5]);
    expect(Array.from(out.slice(20, 22))).toEqual([7.75, 0.25]);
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
