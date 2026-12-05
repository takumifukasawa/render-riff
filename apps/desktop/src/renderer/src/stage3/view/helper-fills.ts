/**
 * SV02h (decision 0018 addendum "SV02 look and rollout"): the Scene view's translucent helper
 * polygons (the camera frustums' faint near / far plane fills, scene-view/helper-gizmos.ts) as
 * clip-space triangles for the helper pass. Each convex polygon becomes a triangle fan; the colour
 * is the helper's palette colour (the same keys as the helper lines) with the part's opacity. The
 * vertex layout is the gizmo solid one (clip xyzw + rgba, `GIZMO_SOLID_WGSL`), so the pass draws
 * them with that shader, depth-tested against the view's depth without writing it (behind real
 * geometry they hide, like the helper lines), before the lines. Pure.
 */
import type { SceneViewFill } from '../../scene-view/scene-view-parts';
import { rgbaOf, type PaletteKey } from './editor-palette';
import { GIZMO_VERTEX_FLOATS } from './gizmo-mesh';

export const HELPER_FILL_VERTEX_FLOATS = GIZMO_VERTEX_FLOATS;

/** The palette key of each helper colour key (helper-pass.ts `HELPER_PALETTE`). */
const FILL_PALETTE: Record<SceneViewFill['color'], PaletteKey> = {
  light: 'light',
  lightSelected: 'selection',
  camera: 'camera',
  cameraLive: 'cameraLive',
  cameraMain: 'cameraMain',
  ghost: 'ghost',
};

export type ExpandedHelperFills = { data: Float32Array<ArrayBuffer>; vertices: number };

/** The polygons' triangles in clip space; grows `out` when needed. */
export function expandHelperFills(
  fills: readonly SceneViewFill[],
  viewProj: ArrayLike<number>,
  out: Float32Array<ArrayBuffer> = new Float32Array(0),
): ExpandedHelperFills {
  let total = 0;
  for (const f of fills) if (f.points.length >= 3) total += (f.points.length - 2) * 3;
  let data = out;
  const need = total * HELPER_FILL_VERTEX_FLOATS;
  if (data.length < need) data = new Float32Array(Math.max(need, data.length * 2));
  const m = viewProj;
  let o = 0;
  for (const f of fills) {
    const p = f.points;
    if (p.length < 3) continue;
    const [r, g, b] = rgbaOf(FILL_PALETTE[f.color]);
    const put = (q: readonly number[]) => {
      const [x, y, z] = q as [number, number, number];
      data[o++] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      data[o++] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      data[o++] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      data[o++] = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
      data[o++] = r;
      data[o++] = g;
      data[o++] = b;
      data[o++] = f.alpha;
    };
    for (let k = 1; k + 1 < p.length; k++) {
      put(p[0]!);
      put(p[k]!);
      put(p[k + 1]!);
    }
  }
  return { data, vertices: total };
}
