import {
  BUILTIN_EFFECT_LIST,
  DEFAULT_LANE_CONFIG,
  laneIdsVfxLayer,
  paramsVfxLayer,
} from '@render-riff/vfx';
import { describe, expect, it } from 'vitest';
import { BUILD_TIME_FLAGS } from '../../../../shared/build-flags';
import { VFX_INITIAL_THROTTLE, VFX_ON } from './dev';
import { editorLaneEffects, createAppVfxLayer } from './vfx-layer';
import { getParam } from '@render-riff/params';

describe('app VFX adapter', () => {
  it('the editor lists one lane effect per built-in effect, registry order (G1d: no lane config file)', () => {
    expect(editorLaneEffects()).toEqual(DEFAULT_LANE_CONFIG);
  });

  it('creates the layer without a compiler (no live update)', () => {
    const layer = createAppVfxLayer({ compile: null, initialThrottle: [1] });
    expect(laneIdsVfxLayer(layer)).toEqual(BUILTIN_EFFECT_LIST.map((e) => e.id));
    for (const e of BUILTIN_EFFECT_LIST)
      expect(getParam(paramsVfxLayer(layer, e.id), 'throttle')).toBe(e.id === 'pointcloud' ? 1 : 0);
    expect(getParam(paramsVfxLayer(layer, 'pointcloud'), 'throttle')).toBe(1);
  });

  it('every built-in effect has a registered dev flag (VITE, VFX, <ID>, ON) and an entry in VFX_ON', () => {
    const ids = BUILTIN_EFFECT_LIST.map((e) => e.id);
    expect(Object.keys(VFX_ON).sort()).toEqual([...ids].sort());
    for (const id of ids)
      expect(BUILD_TIME_FLAGS).toContain(['VITE', 'VFX', id.toUpperCase(), 'ON'].join('_'));
    expect(Object.keys(VFX_INITIAL_THROTTLE).sort()).toEqual([...ids].sort());
  });
});
