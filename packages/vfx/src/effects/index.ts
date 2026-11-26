/**
 * The single registry of built-in effects. Adding an effect = one entry in BUILTIN_EFFECT_TABLE
 * (order = lane order = default lane config order) plus its files; nothing else lists effects:
 * `BUILTIN_EFFECTS` (lanes.ts consumers), `BUILTIN_EFFECT_BLOCKS` (blocks.ts), the default lane
 * config and the lane-list tests are all derived from this table. The app's lanes.config.json
 * must list the same effects in the same order (a test checks it), and each effect needs its
 * dev flag `VITE_VFX_<ID>_ON` in apps/desktop/src/shared/build-flags.ts (also checked).
 * See docs/architecture.md (VFX: adding an effect).
 */
import type { BlockDef } from '../blocks';
import { TRAIL_BLOCKS } from '../blocks-trails';
import { VOXEL_BLOCKS } from '../blocks-voxels';
import type { EffectDef } from '../schema';
import { FIELD_BLOCKS } from '../blocks-field';
import { POINT_CLOUD } from './point-cloud';
import { POINT_CLOUD_AVOID } from './point-cloud-avoid';
import { TRAILS } from './trails';
import { VOXELS } from './voxels';

export interface BuiltinEffectEntry {
  effect: EffectDef;
  /** Blocks the effect introduces (registered in BLOCKS); [] if it only uses shared blocks. */
  blocks: readonly BlockDef[];
}

export const BUILTIN_EFFECT_TABLE: readonly BuiltinEffectEntry[] = [
  { effect: POINT_CLOUD, blocks: [] },
  { effect: VOXELS, blocks: VOXEL_BLOCKS },
  { effect: TRAILS, blocks: TRAIL_BLOCKS },
  { effect: POINT_CLOUD_AVOID, blocks: FIELD_BLOCKS },
];

export const BUILTIN_EFFECT_LIST: readonly EffectDef[] = BUILTIN_EFFECT_TABLE.map((e) => e.effect);

export const BUILTIN_EFFECTS: ReadonlyMap<string, EffectDef> = new Map(
  BUILTIN_EFFECT_LIST.map((e) => [e.id, e]),
);

export const BUILTIN_EFFECT_BLOCKS: readonly BlockDef[] = BUILTIN_EFFECT_TABLE.flatMap(
  (e) => e.blocks,
);
