import { describe, expect, it } from 'vitest';
import { applyFreeLane, freeLaneApplied } from './free-lane';
import type { ShaderTable } from './shader-compiler';

const entry = (kind: 'slot' | 'vfxModule', id: string, source: string) => ({
  kind,
  id,
  source,
  text: 'wgsl',
  map: [],
});

/** The app applied its acceleration: the free lane's compile (G2c) is in the table. */
const APPLIED: ShaderTable = {
  'vfxModule/pointcloudUpdate/a': entry(
    'vfxModule',
    'pointcloudUpdate',
    'vfx/pointcloudUpdate.glsl',
  ),
  'vfxModule/acceleration/b': entry('vfxModule', 'acceleration', 'default'),
};
const BUILT_IN: ShaderTable = {
  'slot/fieldUpdate/c': entry('slot', 'fieldUpdate', 'field/update.glsl'),
};

describe('F6-13 free lane', () => {
  it('the table says whether the app applied its own acceleration', () => {
    expect(freeLaneApplied(APPLIED)).toBe(true);
    expect(freeLaneApplied(BUILT_IN)).toBe(false);
    // a custom module of another lane named `acceleration` is not the free lane
    expect(
      freeLaneApplied({ k: entry('vfxModule', 'acceleration', 'vfx/acceleration.glsl') }),
    ).toBe(false);
  });

  it('applies the exported file as the stage-1 function when the app ran one', async () => {
    const loads: string[] = [];
    const applies: [string, string][] = [];
    const status = await applyFreeLane({
      table: APPLIED,
      sketch: {
        load: async (name, file) => {
          loads.push(`${name}/${file}`);
          return 'vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }';
        },
      },
      apply: async (id, text) => {
        applies.push([id, text]);
        return { status: 'applied' };
      },
    });
    expect(status).toBe('applied');
    expect(loads).toEqual(['default/acceleration.glsl']);
    expect(applies).toEqual([
      ['free-particles.acceleration', 'vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }'],
    ]);
  });

  it('FU4: reads the acceleration from the file the project mapped it to', async () => {
    const loads: string[] = [];
    await applyFreeLane({
      table: APPLIED,
      functionFiles: { 'free-particles.acceleration': 'default/wind.glsl' },
      sketch: { load: async (name, file) => (loads.push(`${name}/${file}`), '') },
      apply: async () => ({ status: 'applied' }),
    });
    expect(loads).toEqual(['default/wind.glsl']);
  });

  it('applies nothing when the app ran the built-in lane', async () => {
    let called = 0;
    const status = await applyFreeLane({
      table: BUILT_IN,
      sketch: { load: async () => (called++, '') },
      apply: async () => (called++, { status: 'applied' }),
    });
    expect(status).toBeNull();
    expect(called).toBe(0);
  });
});
