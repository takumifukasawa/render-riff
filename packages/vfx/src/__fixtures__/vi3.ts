// Test helper for VI3: the lane's world transform (`LaneModel`) in the render modules.
import { LANE_MODEL_WGSL } from '../lane-model';

/**
 * Undo VI3 in generated WGSL: the uniform's declarations, and each use replaced by what an
 * identity transform makes of it. What is left must be the shader from before.
 */
export function vi3Undo(v: unknown): unknown {
  if (typeof v === 'string')
    return v
      .replace(LANE_MODEL_WGSL, '')
      .replace(/@group\(0\) @binding\(\d+\) var<uniform> xf: LaneModel;\n/, '')
      .replaceAll(' * xf.sizeScale', '')
      .replaceAll('vfxNormal(MESH_NRM[vi / 3u])', 'MESH_NRM[vi / 3u]')
      .replace(
        '  let local = center + MESH_POS[vi] * scale;\n',
        '  let world = vec4f(center + MESH_POS[vi] * scale, 1.0);\n',
      )
      .replace(/vfx(Prev)?World\(local\)/g, 'world')
      .replace(
        /vfxWorld\((center \+ MESH_POS\[vi\] \* scale|p\w+\.position\.xyz)\)/g,
        'vec4f($1, 1.0)',
      );
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, y]) => [k, vi3Undo(y)]));
  return v;
}
