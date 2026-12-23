/// <reference types="node" />
// Node-only: loads the shader-compiler WASM (naga validation of the generated kernels).
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { B, generateLaneShaders, probeUnsupportedReason, sharedSlots } from './codegen';
import { BUILTIN_EFFECT_LIST } from './effects';
import { FREE_PARTICLES_VFX } from './effects/free-particles';
import { POINT_CLOUD } from './effects/point-cloud';
import { TRAILS } from './effects/trails';
import { PROBE_AT, PROBE_HEADER_BYTES, PROBE_ROWS, probeBytes, probeRowBytes } from './layout';
import { probeColumns, probeStride, readProbeRows, type ProbeColumn } from './probe';
import { resolveEffect, type EffectDef } from './schema';

const sc = loadShaderCompiler();
const value = (id: string, enabled = true) => ({
  id,
  module: 'Value',
  params: { value: 1 },
  ...(enabled ? {} : { enabled: false }),
});
/** PointCloud with `Value` modules: two in update (one more disabled), one in initialize. */
const VALUES: EffectDef = {
  ...POINT_CLOUD,
  initialize: [...POINT_CLOUD.initialize, value('gain')],
  update: [value('fade'), value('off', false), ...POINT_CLOUD.update, value('loop')],
};
const FREE: EffectDef = {
  ...FREE_PARTICLES_VFX,
  initialize: [...FREE_PARTICLES_VFX.initialize, value('gain')],
  update: [value('fade')],
};
const gen = (def: EffectDef, probe = true) => generateLaneShaders(resolveEffect(def), { probe });

describe('probe kernels', () => {
  it('without the option nothing of the probe is generated; prepare / finalize / render never change', () => {
    for (const def of [...BUILTIN_EFFECT_LIST, VALUES]) {
      const off = generateLaneShaders(resolveEffect(def));
      expect(gen(def, false)).toEqual(off);
      expect(JSON.stringify(off)).not.toContain('vfxProbe');
      expect(off).not.toHaveProperty('probe');
      const on = gen(def);
      expect({ ...on, post: off.post, spawn: off.spawn, probe: undefined }).toEqual({
        ...off,
        probe: undefined,
      });
    }
  });

  it('are valid WGSL for every built-in effect and for effects with Value modules', () => {
    for (const def of [...BUILTIN_EFFECT_LIST, VALUES, FREE]) {
      const s = gen(def);
      for (const k of ['post', 'spawn'] as const) {
        expect(sc.validateWgsl(s[k]).message, `${def.id} ${k}`).toBeNull();
        expect(s[k]).toContain(`@binding(${B.probe}) var<storage, read_write> vfxProbe`);
      }
    }
  });

  it('write the enabled Value results of their stage, after the modules and the slot', () => {
    expect(probeColumns(resolveEffect(VALUES))).toEqual([
      { stage: 'update', id: 'fade' },
      { stage: 'update', id: 'loop' },
      { stage: 'initialize', id: 'gain' },
    ]);
    const { post, spawn, probe } = gen(VALUES);
    expect(probe).toEqual(probeColumns(resolveEffect(VALUES)));
    expect(post).toContain('.v[0] = n_fade.value;');
    expect(post).toContain('.v[1] = n_loop.value;');
    expect(post).not.toContain('.v[2]');
    expect(spawn).toContain('.v[2] = n_gain.value;');
    expect(spawn.indexOf('vfxProbe.rows[')).toBeGreaterThan(spawn.indexOf('let slot = '));
    for (const k of [post, spawn])
      expect(k.lastIndexOf('vfxProbe.')).toBeLessThan(k.lastIndexOf('particles[slot] = pt;'));
  });

  it('the WGSL row has the size and the offsets of layout.ts', () => {
    // Particle (80 B, align 16), 4 x u32, values padded to vec4s: no hidden padding
    expect(PROBE_AT).toEqual({ particle: 0, updated: 80, spawned: 84, values: 96 });
    expect([0, 1, 4, 5].map(probeRowBytes)).toEqual([96, 112, 112, 128]);
    expect(probeBytes(4)).toBe(16 + 32 * 112);
    expect(gen(VALUES).post).toContain(
      'struct VfxProbeRow { pt: Particle, updated: u32, spawned: u32, r0: u32, r1: u32, v: array<f32, 4> };',
    );
    expect(gen(POINT_CLOUD).post).toContain('r1: u32 };');
  });
});

describe('probeUnsupportedReason', () => {
  /** Storage buffers a kernel declares (what WebGPU counts per stage). */
  const count = (wgsl: string) => wgsl.match(/var<storage/g)!.length;
  it('counts the buffers the kernels declare', () => {
    for (const def of [...BUILTIN_EFFECT_LIST, VALUES]) {
      const e = resolveEffect(def);
      const s = generateLaneShaders(e, { probe: true });
      const most = Math.max(count(s.post), count(s.spawn));
      expect(probeUnsupportedReason(e, most), def.id).toBeNull();
      expect(probeUnsupportedReason(e, most - 1), def.id).not.toBeNull();
    }
  });
  it('Trails fits exactly in 8; Trails that also reads the density field does not', () => {
    const t = resolveEffect(TRAILS);
    expect(count(generateLaneShaders(t, { probe: true }).post)).toBe(8);
    expect(probeUnsupportedReason(t, 8)).toBeNull();
    const both = resolveEffect({
      ...TRAILS,
      update: [{ id: 'splat', module: 'SplatDensity' }, ...TRAILS.update],
    });
    expect(sharedSlots(both.update).some((s) => s.use.kind !== 'uniform')).toBe(true);
    expect(probeUnsupportedReason(both, 8)).toBe(
      'the update stage of effect "trails" uses 8 of 8 storage buffers; the value table needs one more',
    );
  });
});

describe('rows', () => {
  it('the stride spreads 32 rows over the alive slots', () => {
    expect(probeStride(1 << 20, 1 << 20)).toBe(32768);
    expect(probeStride(100, 4096)).toBe(3);
    expect(probeStride(9999, 64)).toBe(2);
    for (const alive of [0, 31, null]) expect(probeStride(alive, 4096)).toBe(1);
  });

  const columns: ProbeColumn[] = [
    { stage: 'update', id: 'fade' },
    { stage: 'initialize', id: 'gain' },
  ];
  const buffer = (stride: number, rows: { updated: number; spawned: number }[]) => {
    const bytes = new ArrayBuffer(probeBytes(columns.length));
    const f = new Float32Array(bytes);
    const u = new Uint32Array(bytes);
    u[0] = stride;
    rows.forEach((r, i) => {
      const o = (PROBE_HEADER_BYTES + i * probeRowBytes(columns.length)) / 4;
      for (let k = 0; k < 20; k++) f[o + k] = i * 100 + k;
      u[o + 20] = r.updated;
      u[o + 21] = r.spawned;
      f[o + 24] = i + 0.5;
      f[o + 25] = i + 0.25;
    });
    return bytes;
  };

  it('state, birth and values come from the frame marks', () => {
    const { stride, rows } = readProbeRows(
      buffer(3, [
        { updated: 10, spawned: 4 }, // spawned while open, alive
        { updated: 10, spawned: 0 }, // born before opening
        { updated: 8, spawned: 4 }, // died after step 7
        { updated: 0, spawned: 10 }, // respawned by the last step
      ]),
      columns,
      9,
      4096,
    );
    expect(stride).toBe(3);
    expect(rows).toHaveLength(PROBE_ROWS);
    expect(rows.slice(0, 5).map((r) => [r.slot, r.state, r.born, r.values])).toEqual([
      [0, 'alive', 3, [0.5, 0.25]],
      [3, 'alive', null, [1.5, null]],
      [6, 'dead', 3, [2.5, 2.25]],
      [9, 'alive', 9, [null, 3.25]],
      [12, 'empty', null, [null, null]],
    ]);
  });

  it('reads the Particle fields; slots beyond the capacity are left out', () => {
    const { rows } = readProbeRows(buffer(1, [{ updated: 1, spawned: 1 }]), columns, 0, 5);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({
      position: [0, 1, 2],
      age: 3,
      velocity: [4, 5, 6],
      lifetime: 7,
      color: [8, 9, 10, 11],
      size: 12,
      random: 13,
      user: [16, 17, 18, 19],
    });
  });
});
