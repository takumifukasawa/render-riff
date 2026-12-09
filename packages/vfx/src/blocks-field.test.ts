import {
  createSharedResourceRegistry,
  declareSharedResource,
  listSharedResources,
} from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import { FIELD_DENSITY_USE, FIELD_GRID_USE } from './blocks-field';
import { generateLaneShaders, SHARED_BINDING_BASE, SHARED_GROUP } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { resolveEffect, type EffectDef } from './schema';
import { createVfxLayer, destroyVfxLayer, disposeVfxLayer } from './vfx-layer';
import { DEFAULT_LANE_CONFIG } from './lanes';

function withFieldBlocks(): EffectDef {
  const def = JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
  def.nodes.splice(4, 0, { id: 'avoid', block: 'AvoidDensity', params: { strength: 2 } });
  def.nodes.push({ id: 'splat', block: 'SplatDensity', params: { weight: 3 } });
  return def;
}

describe('field blocks (SplatDensity / AvoidDensity)', () => {
  it('bind field.density + field.grid once in group 1 of the post kernel only', () => {
    const s = generateLaneShaders(resolveEffect(withFieldBlocks()));
    expect(s.shared.post.map((x) => [x.binding, x.use.name])).toEqual([
      [SHARED_BINDING_BASE, 'field.density'],
      [SHARED_BINDING_BASE + 1, 'field.grid'],
    ]);
    expect(s.shared.spawn).toEqual([]);
    expect(s.post).toContain(
      `@group(${SHARED_GROUP}) @binding(${SHARED_BINDING_BASE}) var<storage, read_write> fieldDensity: array<atomic<u32>>;`,
    );
    expect(s.post).toContain(
      `@group(${SHARED_GROUP}) @binding(${SHARED_BINDING_BASE + 1}) var<uniform> fieldGrid: FieldGrid;`,
    );
    expect(s.post.match(/struct FieldGrid/g)).toHaveLength(1);
    expect(s.post.match(/fn vfxFieldSample\(/g)).toHaveLength(1);
    expect(s.post).toContain('blk_AvoidDensity(&pt, &ctx');
    expect(s.post).toContain('blk_SplatDensity(&pt, &ctx');
    expect(s.spawn).not.toContain('@group(1)');
  });

  it('SplatDensity saturates on the atomicAdd result, not on a racy atomicLoad (F301-6)', () => {
    const s = generateLaneShaders(resolveEffect(withFieldBlocks()));
    expect(s.post).toMatch(/let old = atomicAdd\(&fieldDensity\[i\], add\);/);
    expect(s.post).toMatch(/if \(old > 2147483648u\) \{ atomicSub\(&fieldDensity\[i\], add\); \}/);
    expect(s.post).not.toContain('atomicLoad(&fieldDensity[i]) > 2147483648u');
  });

  it('effects without them generate no group 1 (unchanged kernels)', () => {
    const s = generateLaneShaders(resolveEffect(POINT_CLOUD));
    expect(s.shared).toEqual({ post: [], spawn: [] });
    expect(s.post).not.toContain('@group(1)');
  });

  const fx = (def: EffectDef) => new Map([[def.id, def]]);
  const ONE_LANE = { ...DEFAULT_LANE_CONFIG, lanes: [{ effect: 'pointcloud', params: {} }] };

  it('a lane registers as a user; a field with another layout version fails at registration', () => {
    const def = withFieldBlocks();
    const ok = createSharedResourceRegistry();
    declareSharedResource(ok, { ...FIELD_DENSITY_USE, provider: 'field', elements: 20480 });
    declareSharedResource(ok, { ...FIELD_GRID_USE, provider: 'field', elements: 1 });
    createVfxLayer({ config: ONE_LANE, effects: fx(def), shared: ok });
    expect(
      listSharedResources(ok).flatMap((r) => r.users.map((u) => `${r.decl.name}:${u.user}`)),
    ).toEqual(['field.density:vfx:pointcloud', 'field.grid:vfx:pointcloud']);

    const bad = createSharedResourceRegistry();
    declareSharedResource(bad, {
      ...FIELD_DENSITY_USE,
      provider: 'field',
      elements: 20480,
      version: 2,
    });
    expect(() => createVfxLayer({ config: ONE_LANE, effects: fx(def), shared: bad })).toThrow(
      expect.objectContaining({ name: 'SharedResourceMismatchError' }),
    );
  });

  it('dispose() releases the lane registrations; destroy() keeps them (F301-9)', () => {
    const def = withFieldBlocks();
    const reg = createSharedResourceRegistry();
    declareSharedResource(reg, { ...FIELD_DENSITY_USE, provider: 'field', elements: 20480 });
    declareSharedResource(reg, { ...FIELD_GRID_USE, provider: 'field', elements: 1 });
    const layer = createVfxLayer({ config: ONE_LANE, effects: fx(def), shared: reg });
    const users = () => listSharedResources(reg).flatMap((r) => r.users.map((u) => u.user));
    destroyVfxLayer(layer);
    expect(users()).toHaveLength(2);
    disposeVfxLayer(layer);
    expect(users()).toEqual([]);
    expect(() => disposeVfxLayer(layer)).not.toThrow();
  });
});
