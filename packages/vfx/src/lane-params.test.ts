import {
  getParam,
  setParamAny,
  createParamRegistry,
  registerParamSet,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
} from '@render-riff/params';
import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_EFFECT_LIST } from './effects';
import { POINT_CLOUD } from './effects/point-cloud';
import { applyLaneParam, laneParamSchema } from './lane-params';
import { effectForLane } from './lanes';
import { resolveEffect } from './schema';
import {
  createVfxLayer,
  laneIdsVfxLayer,
  paramsVfxLayer,
  statsVfxLayer,
  setThrottleVfxLayer,
  paramSetsVfxLayer,
  applyUpdateVfxLayer,
  updateSourceVfxLayer,
} from './vfx-layer';

describe('lane params', () => {
  it('declares throttle + every uniform / CPU node param with the effect values as defaults', () => {
    const e = resolveEffect(POINT_CLOUD);
    const s = laneParamSchema(e);
    expect(s.id).toBe('vfx.pointcloud');
    expect(s.get('throttle')).toMatchObject({
      type: 'float',
      default: 0,
      min: 0,
      max: 1,
      midi: true,
    });
    expect(s.get('size.size')).toMatchObject({
      type: 'float',
      default: 0.004,
      min: 0,
      max: 10,
      midi: true,
    });
    expect(s.get('spawn.minConfidence')).toMatchObject({ type: 'int', default: 1, min: 0, max: 2 });
    expect(s.get('spawn.includeNonHuman')).toMatchObject({
      type: 'bool',
      default: false,
      midi: true,
    });
    expect(s.get('spawn.sampling')).toMatchObject({ type: 'enum', midi: false });
    expect(s.get('life.min')?.default).toBe(0.045);
    // codegen-time params stay effect data
    expect(s.get('out.blend')).toBeUndefined();
    expect(s.get('out.sizeScale')).toBeDefined();
  });

  it('applyLaneParam writes raw (CPU) and the Lane.vp slot (GPU)', () => {
    const e = resolveEffect(POINT_CLOUD);
    const slot = e.initialize[0]!.slots['includeNonHuman']!;
    expect(applyLaneParam(e, 'spawn.includeNonHuman', true)).toBe(true);
    expect(e.initialize[0]!.raw['includeNonHuman']).toBe(true);
    expect(e.paramValues[slot]).toBe(1);
    expect(applyLaneParam(e, 'spawn.sampling', 'random')).toBe(true);
    expect(e.paramValues[e.initialize[0]!.slots['sampling']!]).toBe(1);
    expect(applyLaneParam(e, 'size.size', 0.01)).toBe(true);
    expect(e.paramValues[e.initialize.find((n) => n.id === 'size')!.slots['size']!]).toBeCloseTo(
      0.01,
    );
    expect(applyLaneParam(e, 'out.blend', 'additive')).toBe(false);
    expect(applyLaneParam(e, 'nope.x', 1)).toBe(false);
  });

  it('config overrides become the param defaults', () => {
    const e = effectForLane({ effect: 'pointcloud', params: { spawn: { includeNonHuman: true } } });
    expect(laneParamSchema(e).get('spawn.includeNonHuman')?.default).toBe(true);
  });
});

describe('VfxLayer (no GPU)', () => {
  it('lane ParamSets drive throttle and node params; initialThrottle and setThrottle go through them', () => {
    const layer = createVfxLayer({ initialThrottle: [1] });
    expect(laneIdsVfxLayer(layer)).toEqual(BUILTIN_EFFECT_LIST.map((e) => e.id));
    const p = paramsVfxLayer(layer, 'pointcloud');
    expect(getParam(p, 'throttle')).toBe(1);
    expect(statsVfxLayer(layer)[0]!.throttle).toBe(1);
    setThrottleVfxLayer(layer, 'pointcloud', 7);
    expect(getParam(p, 'throttle')).toBe(1);
    setThrottleVfxLayer(layer, 'pointcloud', NaN);
    expect(statsVfxLayer(layer)[0]!.throttle).toBe(0);
    setParamAny(p, 'spawn.gridCols', 10);
    setParamAny(p, 'spawn.gridRows', 10);
    setParamAny(p, 'throttle', 1);
    expect(paramSetsVfxLayer(layer)[0]).toBe(p);
    expect(paramSetsVfxLayer(layer).length).toBe(BUILTIN_EFFECT_LIST.length);
  });

  it('MIDI targets bind lane throttle by param id (vfx.<lane>.throttle)', () => {
    const layer = createVfxLayer();
    const reg = createParamRegistry();
    for (const s of paramSetsVfxLayer(layer)) registerParamSet(reg, s);
    const slots = new Float32Array(16);
    const b = createControlBindings(reg, ['vfx.pointcloud.throttle'], slots);
    expect(checkControlBindings(b)).toEqual([]);
    slots[0] = 0.25;
    applyControlSlots(b, slots);
    expect(statsVfxLayer(layer)[0]!.throttle).toBe(0.25);
  });

  it('applyUpdate without a GPU / live update keeps the source and returns null', async () => {
    const factory = vi.fn();
    const layer = createVfxLayer({ liveUpdate: factory });
    expect(await applyUpdateVfxLayer(layer, 'pointcloud', 'vec3 update() {}')).toBeNull();
    expect(updateSourceVfxLayer(layer, 'pointcloud')).toBe('vec3 update() {}');
    expect(factory).not.toHaveBeenCalled(); // only on GPU attach
  });
});
