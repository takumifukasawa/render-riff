import { describe, expect, it } from 'vitest';
import { assetRows, projectGroups } from './project-model';

const fn = (id: string, group: string, sketch: string, file: string) => ({
  id,
  label: `${id} label`,
  group,
  sketch,
  file,
});

describe('projectGroups (U05 Project panel)', () => {
  it('groups the shader files in registration order with path, active, dirty and error marks', () => {
    const fns = [
      fn('a', 'Stage 1', 'default', 'acceleration.glsl'),
      fn('b', 'VFX lane', 'vfx-pointcloud', 'update.glsl'),
      fn('c', 'Stage 1', 'x', 'y.glsl'),
    ];
    expect(projectGroups(fns, { activeId: 'b', dirtyIds: ['c'], errorIds: ['b'] })).toEqual([
      {
        group: 'Stage 1',
        items: [
          {
            id: 'a',
            label: 'a label',
            path: 'sketches/default/acceleration.glsl',
            active: false,
            dirty: false,
            error: false,
          },
          {
            id: 'c',
            label: 'c label',
            path: 'sketches/x/y.glsl',
            active: false,
            dirty: true,
            error: false,
          },
        ],
      },
      {
        group: 'VFX lane',
        items: [
          {
            id: 'b',
            label: 'b label',
            path: 'sketches/vfx-pointcloud/update.glsl',
            active: true,
            dirty: false,
            error: true,
          },
        ],
      },
    ]);
  });
});

describe('assetRows (U05 Assets panel)', () => {
  it('LUT rows carry the path grade.lut loads; recordings their file and length', () => {
    expect(
      assetRows({
        luts: [{ path: 'looks/warm.cube', bytes: 10 }],
        recordings: [
          {
            file: 'r.rrclip',
            bytes: 1,
            frames: 3,
            durationMs: 2500,
            modifiedAt: 0,
            recovered: false,
          },
        ],
      }),
    ).toEqual({
      luts: [{ name: 'looks/warm.cube', kind: 'LUT (.cube)', value: 'looks/warm.cube' }],
      recordings: [{ name: 'r.rrclip', kind: 'Recording, 2.5 s', value: 'r.rrclip' }],
    });
  });
});
