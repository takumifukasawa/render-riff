import { DEFAULT_LANE_CONFIG } from '@render-riff/vfx';
import { describe, expect, it } from 'vitest';
import { appLaneConfig, createAppVfxLayer } from './vfx-layer';

describe('app VFX adapter', () => {
  it('the checked-in lane config is valid and equals the package default (lane 0 = PointCloud, lane 1 = Trails)', () => {
    expect(appLaneConfig()).toEqual(DEFAULT_LANE_CONFIG);
    expect(() => appLaneConfig({ version: 1, lanes: [] })).toThrow(/lanes.config.json/);
  });

  it('creates the layer without a compiler (no live update)', () => {
    const layer = createAppVfxLayer({ compile: null, initialThrottle: [1] });
    expect(layer.laneIds()).toEqual(['pointcloud', 'trails']);
    expect(layer.params('trails').get('throttle')).toBe(0); // default off
    expect(layer.params('pointcloud').get('throttle')).toBe(1);
  });
});
