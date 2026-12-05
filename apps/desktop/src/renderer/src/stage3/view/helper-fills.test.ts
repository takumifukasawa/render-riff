// SV02h: the Scene view's translucent helper polygons (the frustums' near / far plane fills) as
// clip-space triangles for the helper pass (fan per convex polygon, colour from the palette with
// the part's opacity, depth-tested against the view's depth like the helper lines).
import { describe, expect, it } from 'vitest';
import type { SceneViewFill } from '../../scene-view/scene-view-parts';
import { rgbaOf } from './editor-palette';
import { GIZMO_VERTEX_FLOATS } from './gizmo-mesh';
import { expandHelperFills, HELPER_FILL_VERTEX_FLOATS } from './helper-fills';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const quad = (z: number, color: SceneViewFill['color'], alpha: number): SceneViewFill => ({
  points: [
    [0, 0, z],
    [1, 0, z],
    [1, 1, z],
    [0, 1, z],
  ],
  color,
  ghost: color === 'ghost',
  alpha,
  depth: 'test',
});

describe('helper fills (SV02h)', () => {
  it('the vertex is the gizmo solid layout (clip xyzw + rgba)', () => {
    expect(HELPER_FILL_VERTEX_FLOATS).toBe(GIZMO_VERTEX_FLOATS);
  });

  it('a quad = 2 triangles (fan), clip = viewProj x world, palette colour with the opacity', () => {
    const r = expandHelperFills([quad(0.5, 'camera', 0.08)], IDENTITY);
    expect(r.vertices).toBe(6);
    const v = (k: number) =>
      Array.from(r.data.slice(k * HELPER_FILL_VERTEX_FLOATS, (k + 1) * HELPER_FILL_VERTEX_FLOATS));
    // fan: (0, 1, 2), (0, 2, 3)
    expect(v(0).slice(0, 4)).toEqual([0, 0, 0.5, 1]);
    expect(v(1).slice(0, 4)).toEqual([1, 0, 0.5, 1]);
    expect(v(4).slice(0, 4)).toEqual([1, 1, 0.5, 1]);
    expect(v(5).slice(0, 4)).toEqual([0, 1, 0.5, 1]);
    const [cr, cg, cb] = rgbaOf('camera');
    const c = v(0).slice(4);
    expect(c[0]).toBeCloseTo(cr, 6);
    expect(c[1]).toBeCloseTo(cg, 6);
    expect(c[2]).toBeCloseTo(cb, 6);
    expect(c[3]).toBeCloseTo(0.08, 6);
  });

  it('several polygons; the Main Camera and the ghost in their palette colours; reuses the buffer', () => {
    const big = new Float32Array(1024);
    const r = expandHelperFills(
      [quad(0, 'cameraMain', 0.1), quad(0, 'ghost', 0.05)],
      IDENTITY,
      big,
    );
    expect(r.vertices).toBe(12);
    expect(r.data).toBe(big);
    const at = (k: number) => k * HELPER_FILL_VERTEX_FLOATS + 4;
    expect(r.data[at(0)]).toBeCloseTo(rgbaOf('cameraMain')[0], 6);
    expect(r.data[at(6)]).toBeCloseTo(rgbaOf('ghost')[0], 6);
    expect(r.data[at(6) + 3]).toBeCloseTo(0.05, 6);
  });

  it('degenerate polygons (fewer than 3 corners) are skipped; none = nothing', () => {
    const r = expandHelperFills([{ ...quad(0, 'camera', 0.1), points: [[0, 0, 0]] }], IDENTITY);
    expect(r.vertices).toBe(0);
    expect(expandHelperFills([], IDENTITY).vertices).toBe(0);
  });
});
