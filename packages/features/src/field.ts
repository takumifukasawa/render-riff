/**
 * X1-5 (decision 0030 §2): the 3D grid field's param declarations + defaults (registry namespace
 * `field`: `field.decay`, `field.depth.weight`, `field.debug.view`, ...) and the default
 * `fieldUpdate` body (slot `fieldUpdate`). Grid size / cell are not liveSafe (changing them
 * reallocates the buffers and clears the field). The pass and the param set live in
 * packages/field.
 */
import { defineParams } from '@render-riff/params';

/** Default world box size in metres (x, y, z): LiMixer's 8 x 4 x 8 reduced for cost. */
export const DEFAULT_FIELD_SIZE: readonly [number, number, number] = [4, 2.5, 4];
/** Default cell edge in metres (4 x 2.5 x 4 -> 32 x 20 x 32 = 20480 cells). */
export const DEFAULT_FIELD_CELL = 0.125;

export const FIELD_DEBUG_VIEWS = ['off', 'slice', 'boxes', 'both'] as const;
export type FieldDebugView = (typeof FIELD_DEBUG_VIEWS)[number];
export const FIELD_SLICE_AXES = ['x', 'y', 'z'] as const;

export const FIELD_PARAMS = defineParams('field', [
  {
    id: 'enabled',
    label: 'field on',
    group: 'field',
    type: 'bool',
    default: true,
    midi: true,
    description: 'Off = no update / splat dispatch; readers see info.x = 0 and do nothing.',
  },
  {
    id: 'size',
    label: 'box size',
    group: 'field',
    unit: 'm',
    type: 'vec3',
    default: DEFAULT_FIELD_SIZE,
    min: 0.25,
    max: 8,
    liveSafe: false,
    description:
      'World box size (rounded up to whole cells). Reallocates and clears. Max 8 m with the ' +
      'minimum cell 0.05 m = 160^3 cells, always within FIELD_MAX_CELLS; the pass still ' +
      'fits (enlarges the cell) any other combination.',
  },
  {
    id: 'cell',
    label: 'cell size',
    group: 'field',
    unit: 'm',
    type: 'float',
    default: DEFAULT_FIELD_CELL,
    min: 0.05,
    max: 1,
    liveSafe: false,
    description: 'Cell edge. Reallocates and clears.',
  },
  {
    id: 'recenterDistance',
    label: 'recenter distance',
    group: 'field',
    unit: 'm',
    type: 'float',
    default: 2,
    min: 0,
    max: 8,
    description: 'Recentre (G) puts the box centre this far ahead of the phone (horizontal).',
  },
  {
    id: 'decay',
    label: 'decay',
    group: 'field',
    unit: '1/s',
    type: 'float',
    default: 4,
    min: 0,
    max: 60,
    midi: true,
    description: 'density *= exp(-decay * dt) per frame (default fieldUpdate).',
  },
  {
    id: 'diffusion',
    label: 'diffusion',
    group: 'field',
    unit: '1/s',
    type: 'float',
    default: 6,
    min: 0,
    max: 120,
    midi: true,
    description: 'Blend toward the 6-neighbour mean by 1 - exp(-diffusion * dt).',
  },
  {
    id: 'depth.enabled',
    label: 'splat depth',
    group: 'depth splat',
    type: 'bool',
    default: true,
    midi: true,
  },
  {
    id: 'depth.weight',
    label: 'depth weight',
    group: 'depth splat',
    type: 'float',
    default: 0.02,
    min: 0,
    max: 16,
    midi: true,
    description:
      'Density added per depth sample and capture frame (clamped to 16 per add). With the default ' +
      'grid (160 x 120) a surface cell gets ~30 samples per frame: ~5 at 30 fps and decay 4.',
  },
  {
    id: 'depth.gridCols',
    label: 'depth samples x',
    group: 'depth splat',
    type: 'int',
    default: 160,
    min: 1,
    max: 1024,
  },
  {
    id: 'depth.gridRows',
    label: 'depth samples y',
    group: 'depth splat',
    type: 'int',
    default: 120,
    min: 1,
    max: 1024,
  },
  {
    id: 'depth.minConfidence',
    label: 'depth min confidence',
    group: 'depth splat',
    type: 'int',
    default: 1,
    min: 0,
    max: 2,
    midi: true,
  },
  {
    id: 'depth.includeHuman',
    label: 'depth: people',
    group: 'depth splat',
    type: 'bool',
    default: true,
    midi: true,
  },
  {
    id: 'depth.includeNonHuman',
    label: 'depth: background',
    group: 'depth splat',
    type: 'bool',
    default: true,
    midi: true,
  },
  {
    id: 'debug.view',
    label: 'debug view',
    group: 'debug',
    type: 'enum',
    default: 'off',
    options: FIELD_DEBUG_VIEWS,
    description: 'off / slice heatmap / boxes above threshold / both (key H cycles).',
  },
  {
    id: 'debug.axis',
    label: 'slice axis',
    group: 'debug',
    type: 'enum',
    default: 'z',
    options: FIELD_SLICE_AXES,
  },
  {
    id: 'debug.position',
    label: 'slice position',
    group: 'debug',
    type: 'float',
    default: 0.5,
    min: 0,
    max: 1,
    midi: true,
    description: '0..1 across the box along the slice axis.',
  },
  {
    id: 'debug.threshold',
    label: 'box threshold',
    group: 'debug',
    type: 'float',
    default: 1,
    min: 0,
    max: 1000,
    midi: true,
    description: 'Boxes are drawn for cells with density above this.',
  },
  {
    id: 'debug.range',
    label: 'heatmap range',
    group: 'debug',
    type: 'float',
    default: 4,
    min: 0.01,
    max: 1000,
    midi: true,
    description: 'Density mapped to the top of the heatmap.',
  },
  {
    id: 'debug.opacity',
    label: 'slice opacity',
    group: 'debug',
    type: 'float',
    default: 0.5,
    min: 0,
    max: 1,
    midi: true,
  },
]);

/** The default `fieldUpdate` (slot `fieldUpdate`): decay + diffusion. */
export const DEFAULT_FIELD_UPDATE = `// Field update: return the new density of one cell (runs once per cell per frame).
// Visible: time, deltaTime, timelineTime, timelineDeltaTime (main director; = time / deltaTime
// without one), decay, diffusion (field params, 1/s), cellSize, uvec3 cell, midi[16].
float fieldUpdate(float density, float neighborMean, vec3 position, float time) {
    float d = mix(density, neighborMean, 1.0 - exp(-diffusion * deltaTime));
    return d * exp(-decay * deltaTime);
}
`;
