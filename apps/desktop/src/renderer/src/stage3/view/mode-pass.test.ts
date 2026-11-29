// V402: the Scene view's mode pass (queue hud, after encode): wire index / proxy instance data
// and the shader's channel mapping. The GPU result is asserted by e2e/viewmodes.spec.ts.
import { describe, expect, it } from 'vitest';
import { CUBE_VERTEX_COUNT } from '../background/cube';
import { HOST_QUEUES } from '../../host/host-graph';
import { MESH_INSTANCE_FLOATS } from '../scene/mesh-instances';
import { MODE_PASS_INDEX } from './view-mode';
import {
  cubeWireIndices,
  createModePass,
  MODE_PASS,
  MODE_QUEUE,
  MODE_WGSL,
  packSdfProxyInstances,
} from './mode-pass';

describe('mode pass (V402)', () => {
  it('runs after encode in the hud queue, before the helpers; Scene view only', () => {
    const p = createModePass({
      views: ['scene'],
      mode: () => 0,
      wireSdf: () => false,
      meshes: () => ({ inst: null, count: 0 }),
      sdf: () => [],
    });
    expect(p.name).toBe(MODE_PASS);
    expect(p.queue).toBe(MODE_QUEUE);
    expect(HOST_QUEUES.indexOf(MODE_QUEUE)).toBeGreaterThan(HOST_QUEUES.indexOf('encode'));
    expect(p.views).toEqual(['scene']);
    expect(p.reads).toEqual(
      expect.arrayContaining(['depth', 'gbuffer.albedo', 'gbuffer.normal', 'gbuffer.velocity']),
    );
    expect(p.writes).toEqual(['encoded']);
  });

  it('wire indices: every triangle edge of the 36-vertex cube (3 per triangle)', () => {
    const idx = cubeWireIndices();
    expect(idx.length).toBe((CUBE_VERTEX_COUNT / 3) * 3 * 2);
    for (let t = 0; t < CUBE_VERTEX_COUNT / 3; t++) {
      const a = t * 3;
      const edges = [0, 1, 2].map((k) => [idx[(t * 3 + k) * 2]!, idx[(t * 3 + k) * 2 + 1]!]);
      expect(edges).toEqual([
        [a, a + 1],
        [a + 1, a + 2],
        [a + 2, a],
      ]);
    }
  });

  it('SDF proxy boxes: the model scaled to the full box (2 x halfSize), a fixed wire colour', () => {
    const model = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]);
    const out = packSdfProxyInstances([
      { map: 'a.sdf', model, halfSize: [0.5, 1, 2], color: [1, 0, 0] },
    ]);
    expect(out.length).toBe(MESH_INSTANCE_FLOATS);
    expect(Array.from(out.slice(0, 16))).toEqual([1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 4, 0, 5, 6, 7, 1]);
    expect(out[19]).toBe(1);
  });

  it('shader: every buffer channel has a branch; Base Color re-encodes the stored sRGB', () => {
    for (const k of [
      'baseColor',
      'normal',
      'roughness',
      'metallic',
      'depth',
      'velocity',
      'unlit',
    ] as const)
      expect(MODE_WGSL).toContain(`params.mode == ${MODE_PASS_INDEX[k]}u`);
    expect(MODE_WGSL).toContain('linearToSrgb(a.rgb)');
    expect(MODE_WGSL).toContain('gbOctDecode');
    // data views are written as they are: no OETF around the normal / roughness / depth results
    expect(MODE_WGSL).not.toContain('linearToSrgb(n');
  });
});
