/**
 * M2F, test hook only (test-hook.ts): what one scene mesh was drawn with in every frame, noted right
 * after the frame's submit, so a look that lasts a single frame is not missed. Plain functions.
 */
import {
  MESH_INSTANCE_FLOATS,
  MESH_MATERIAL_FLOATS,
  type MeshInstances,
} from './scene/mesh-instances';
import type { Stage3View } from './view/stage3-view';

export type MeshLookFrames = {
  /** The GLSL file whose pipeline drew it; null = the built-in one. */
  shader: string | null;
  /** Its material record: colour (linear), then the declared params' 16 floats. */
  color: number[];
  user: number[];
  /** Frames in a row with this look. */
  frames: number;
};

/** The index of the mesh whose world position is `at` (-1: not drawn). */
function indexAt(m: MeshInstances, at: readonly number[]): number {
  for (let i = 0; i < m.count; i++) {
    const o = i * MESH_INSTANCE_FLOATS + 12;
    if ([0, 1, 2].every((k) => Math.abs(m.data[o + k]! - at[k]!) < 1e-3)) return i;
  }
  return -1;
}

/** Record the mesh at `at` from the next frame on; the result ends it and gives the looks in order. */
export function recordMeshLook(view: Stage3View, at: readonly number[]): () => MeshLookFrames[] {
  const looks: MeshLookFrames[] = [];
  let last = '';
  const note = () => {
    const { instances: m, device, o } = view.meshPass;
    const i = indexAt(m, at);
    const file = m.draws.find((d) => i >= d.first && i < d.first + d.count)?.shader ?? null;
    const own = file !== null && device !== null && o.materials?.pipeline(file, device);
    const r = m.materials.slice(i * MESH_MATERIAL_FLOATS, (i + 1) * MESH_MATERIAL_FLOATS);
    const look = {
      shader: own ? file : null,
      color: i < 0 ? [] : Array.from(r.subarray(0, 3)),
      user: i < 0 ? [] : Array.from(r.subarray(12, 28)),
    };
    const key = JSON.stringify(look);
    if (key !== last) looks.push({ ...look, frames: 0 });
    last = key;
    looks.at(-1)!.frames++;
  };
  view.afterFrame = note;
  return () => {
    if (view.afterFrame === note) view.afterFrame = null;
    return looks;
  };
}
