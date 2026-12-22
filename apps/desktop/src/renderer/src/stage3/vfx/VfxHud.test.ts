import { describe, expect, it } from 'vitest';
import type { ParamValue } from '@render-riff/params';
import { collectRows, type VfxHudSources } from './VfxHud';
import type { VfxLaneStats } from './vfx-layer';

const lane = (id: string) =>
  ({
    id,
    name: id,
    throttle: 0,
    sleeping: true,
    ms: null,
    timing: 'gpu',
  }) as unknown as VfxLaneStats;

describe('VFX HUD rows (G1d)', () => {
  it('a lane whose params the tick does not carry yet has no row (it does not throw)', () => {
    const values: Record<string, ParamValue> = {
      'vfx.pointcloud.throttle': 0.5,
      'vfx.free-particles.throttle': 1,
      'field.enabled': true,
    };
    const src: VfxHudSources = {
      // `pointcloud-2` was just added to the scene: its stats came, its params not yet
      stats: () => [lane('pointcloud'), lane('pointcloud-2'), lane('particles')],
      freeLane: () => 'particles',
      registry: { get: (id) => values[id], set: () => {} },
      diagnostics: () => [],
    };
    const rows = collectRows(src);
    expect(rows.map((r) => r.spec.id)).toEqual(['pointcloud', 'free-particles', 'field']);
    expect(rows[0]!.state).toEqual({ throttle: 0.5, on: true });
  });

  // G-R2 (plan f4-node-graph G1d, laneFunctionIds): a lane row shows the compile errors of the
  // custom module files of the effect its entity runs (lane id = entity id, not the effect name)
  it("an entity's lane row shows the errors of its effect's module functions", () => {
    const values: Record<string, ParamValue> = { 'vfx.sparks.throttle': 0, 'field.enabled': true };
    const src: VfxHudSources = {
      stats: () => [
        { ...lane('sparks'), effect: 'trails', functions: ['vfxModule.lift', 'vfxModule.drag'] },
      ],
      freeLane: () => null,
      registry: { get: (id) => values[id], set: () => {} },
      diagnostics: (fn) =>
        fn === 'vfxModule.drag' ? [{ message: 'bad' }, { message: 'worse' }] : [],
    };
    const [row] = collectRows(src);
    expect(row!.spec.id).toBe('sparks');
    expect(row!.error).toEqual({ functionId: 'vfxModule.drag', count: 2, first: 'bad' });
  });

  it('a lane whose effect has no module files (or none known yet) has no error', () => {
    const values: Record<string, ParamValue> = { 'vfx.sparks.throttle': 0, 'field.enabled': true };
    const src: VfxHudSources = {
      stats: () => [{ ...lane('sparks'), effect: 'trails' }],
      freeLane: () => null,
      registry: { get: (id) => values[id], set: () => {} },
      diagnostics: () => [{ message: 'not this lane' }],
    };
    const [row] = collectRows(src);
    expect(row!.error).toBeNull();
  });

  // FU3: the first free-particles entity keeps the old row; the others are lanes like any other
  it('free-particles lanes: one row `free-particles` for the first, own rows for the rest', () => {
    const free = (id: string, throttle: number) => ({
      ...lane(id),
      effect: 'freeParticles',
      throttle,
      capacity: 1000,
      drawn: Math.round(1000 * throttle ** 2),
      sleeping: throttle === 0,
      functions: ['free-particles.acceleration'],
    });
    const values: Record<string, ParamValue> = {
      'vfx.particles.throttle': 0.5,
      'vfx.free-particles.throttle': 0.5,
      'vfx.sparks.throttle': 0,
      'field.enabled': true,
    };
    const src: VfxHudSources = {
      stats: () => [free('particles', 0.5), free('sparks', 0)],
      freeLane: () => 'particles',
      registry: { get: (id) => values[id], set: () => {} },
      diagnostics: (fn) => (fn === 'free-particles.acceleration' ? [{ message: 'bad' }] : []),
    };
    const rows = collectRows(src);
    expect(rows.map((r) => [r.spec.id, r.spec.throttle])).toEqual([
      ['sparks', 'vfx.sparks.throttle'],
      ['free-particles', 'vfx.free-particles.throttle'],
      ['field', null],
    ]);
    expect(rows[0]!.text).toBe('asleep (sim paused) · drawn 0/1000 · gpu - ms');
    expect(rows[1]!.text).toBe('awake · drawn 250/1000 · gpu - ms');
    expect(rows[1]!.state).toEqual({ throttle: 0.5, on: true });
    // U11: shown by the entity's name (the first one's old row too); ids without one
    const names = new Map([['particles', 'Particles']]);
    expect(collectRows({ ...src, names }).map((r) => r.label)).toEqual([
      'sparks',
      'Particles',
      'field',
    ]);
    // every one of them runs the applied acceleration
    expect(rows.map((r) => r.error?.count ?? 0)).toEqual([1, 1, 0]);
    // none: no row
    const none = { ...src, stats: () => [], freeLane: () => null };
    expect(collectRows(none).map((r) => r.spec.id)).toEqual(['field']);
  });
});
