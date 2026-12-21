/**
 * The built-in effects (G0d, decision 0043 #1 / plan Q-G1 (a)): data, not code. Each is a file
 * `<id>.vfx.json` in this folder, shipped with the app and copied into a project's `vfx/` the
 * first time the project uses it (the output side reads `vfx/<id>.vfx.json` for every lane of the
 * lane config and creates a missing file from this text; an existing file is never overwritten).
 * The copy is the project's own: app updates do not change it.
 *
 * Adding a built-in = its `<id>.vfx.json` + one entry in BUILTIN_EFFECT_TABLE (order = lane order
 * = default lane config order) + the blocks it introduces. The app's lanes.config.json must list
 * the same effects in the same order (a test checks it), and each effect needs its dev flag
 * `VITE_VFX_<ID>_ON` in apps/desktop/src/shared/build-flags.ts (also checked). The modules an
 * effect uses carry the feature ids (`vfx.module.<Module>`, 0030 C8). See docs/architecture.md
 * (VFX: adding an effect). The files are validated by effect-file.test.ts (not at load: BLOCKS is
 * built from BUILTIN_EFFECT_BLOCKS below, so validating here would be an import cycle).
 */
import type { BlockDef } from '../blocks';
import { TRAIL_BLOCKS } from '../blocks-trails';
import { VOXEL_BLOCKS } from '../blocks-voxels';
import { FIELD_BLOCKS } from '../blocks-field';
import type { EffectDef } from '../schema';
import pointcloudJson from './pointcloud.vfx.json' with { type: 'json' };
import voxelsJson from './voxels.vfx.json' with { type: 'json' };
import trailsJson from './trails.vfx.json' with { type: 'json' };
import pointcloudAvoidJson from './pointcloudAvoid.vfx.json' with { type: 'json' };

export interface BuiltinEffectEntry {
  /** The file's content (schema v2). */
  effect: EffectDef;
  /** Blocks the effect introduces (registered in BLOCKS); [] if it only uses shared blocks. */
  blocks: readonly BlockDef[];
}

/** A JSON import is typed by its literal shape; the file is validated by effect-file.test.ts. */
const asEffect = (json: unknown): EffectDef => json as EffectDef;

export const BUILTIN_EFFECT_TABLE: readonly BuiltinEffectEntry[] = [
  { effect: asEffect(pointcloudJson), blocks: [] },
  { effect: asEffect(voxelsJson), blocks: VOXEL_BLOCKS },
  { effect: asEffect(trailsJson), blocks: TRAIL_BLOCKS },
  { effect: asEffect(pointcloudAvoidJson), blocks: FIELD_BLOCKS },
];

export const BUILTIN_EFFECT_LIST: readonly EffectDef[] = BUILTIN_EFFECT_TABLE.map((e) => e.effect);

export const BUILTIN_EFFECTS: ReadonlyMap<string, EffectDef> = new Map(
  BUILTIN_EFFECT_LIST.map((e) => [e.id, e]),
);

export const BUILTIN_EFFECT_BLOCKS: readonly BlockDef[] = BUILTIN_EFFECT_TABLE.flatMap(
  (e) => e.blocks,
);

/** A built-in effect file: its name in `vfx/` and the text a project copy starts from. */
export type BuiltinEffectFile = { file: string; text: string };

/** Built-in effects by id (table order), as shipped text (`<id>.vfx.json`). */
export const BUILTIN_EFFECT_FILES: ReadonlyMap<string, BuiltinEffectFile> = new Map(
  BUILTIN_EFFECT_LIST.map((e) => [
    e.id,
    { file: `${e.id}.vfx.json`, text: `${JSON.stringify(e, null, 2)}\n` },
  ]),
);

/** The shipped file of built-in effect `id`, or null when `id` is not a built-in. */
export const builtinEffectFile = (id: string): BuiltinEffectFile | null =>
  BUILTIN_EFFECT_FILES.get(id) ?? null;

const builtin = (id: string): EffectDef => BUILTIN_EFFECTS.get(id)!;
/** PointCloud (M1), LiMixer initial values (decision 0008). */
export const POINT_CLOUD: EffectDef = builtin('pointcloud');
export const VOXELS: EffectDef = builtin('voxels');
export const TRAILS: EffectDef = builtin('trails');
export const POINT_CLOUD_AVOID: EffectDef = builtin('pointcloudAvoid');
