/**
 * Queues: named groups of passes, ranked. A queue is not a sort key that reorders passes at run
 * time: the graph keeps ONE linear declaration order (decision 0011 #10) and only checks that the
 * queue rank never decreases along it. A pass added without a position goes to the end of its
 * queue group, so registration order is kept within a queue (as stage-3 `PassRegistry` slots).
 *
 * Default order (stage 4a, forward):
 * - opaque:      CG meshes (depth less + write).
 * - background:  real colour + projected LiDAR depth. After the opaques because it writes
 *                frag_depth (stage-3 contract, `PASS_SLOTS` in gpu-pass): keeps stage-3 pixels.
 * - transparent: particles and other blended CG (VFX compute runs in the same pass's encode).
 * - overlay:     depth-tested gizmos into the HDR target, values <= 1 (decision 0011 #14).
 * - post:        bloom, tonemap, grade (HDR -> display-referred).
 * - encode:      the one linear -> sRGB encode (decision 0011 #9).
 * - hud:         depth-less HUD after encode (#14).
 *
 * The first four equal gpu-pass `PASS_SLOTS`, so a stage-3 pass's slot is its queue. A graph may be
 * built with another queue list (e.g. 4b inserts `gbuffer` / `lighting` before `background`).
 */
export const DEFAULT_QUEUES = [
  'opaque',
  'background',
  'transparent',
  'overlay',
  'post',
  'encode',
  'hud',
] as const;

export type DefaultQueue = (typeof DEFAULT_QUEUES)[number];
