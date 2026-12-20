/**
 * X1-3 (decision 0030 §2 / §3): the renderer feature ids. A feature id names what an export
 * report must name and what a player may add later; whether a target has it is only in that
 * target's declaration (`profiles.ts`), never derived from a GPU capability. Plain data.
 *
 * Adding a renderer feature (docs/architecture.md "Renderer neutrality (X1)"): an entry here
 * first, then the WebGPU implementation, then the id in the `webgpu` profile (C8 test).
 */

/** A feature id: `vfx.lane`, `vfx.effect.<name>`, `slot:<id>`, ... (0030 §3). */
export type FeatureId = string;

export type FeatureDef = { id: FeatureId; label: string };

/**
 * The effects of the app's lane config (`lanes.config.json`; one feature per effect / block
 * family). Schema, parser and per-effect defaults: lanes.ts; the C8 test checks the config.
 */
export const LANE_EFFECTS = ['pointcloud', 'voxels', 'trails', 'pointcloudAvoid'] as const;

/** The feature id of lane effect `name` (`vfx.effect.<name>`). */
export const laneEffectFeature = (name: string): FeatureId => `vfx.effect.${name}`;

/** Editable shader slots: one authored GLSL body each, wrapped per target (0030 §2 "Shaders"). */
export const SLOT_IDS = [
  'surface',
  'sdf.map',
  'grade',
  'fullPass',
  'lane.update',
  'lane.acceleration',
  'fieldUpdate',
] as const;

export type SlotId = (typeof SLOT_IDS)[number];

/** The feature id of slot `id` (`slot:<id>`): a target lists the slots it can wrap. */
export const slotFeature = (id: string): FeatureId => `slot:${id}`;

/** Each lane effect's display name: the one source (the editor's lane list and the feature label). */
export const LANE_EFFECT_NAMES: Readonly<Record<(typeof LANE_EFFECTS)[number], string>> = {
  pointcloud: 'Point cloud',
  voxels: 'Voxels',
  trails: 'Trails',
  pointcloudAvoid: 'Point cloud (field avoid demo)',
};

const SLOT_LABELS: Record<SlotId, string> = {
  surface: 'surface()',
  'sdf.map': 'SDF map()',
  grade: 'grade()',
  fullPass: 'Full pass',
  'lane.update': 'Lane update()',
  'lane.acceleration': 'acceleration()',
  fieldUpdate: 'fieldUpdate()',
};

/** Every renderer feature, in catalogue order. */
export const FEATURES: readonly FeatureDef[] = [
  { id: 'lighting.deferred', label: 'Deferred lighting' },
  { id: 'shadows.directional', label: 'Directional shadow' },
  { id: 'sdf', label: 'SDF objects' },
  { id: 'post.bloom', label: 'Bloom' },
  { id: 'post.tonemap', label: 'Tone mapping' },
  { id: 'post.grade', label: 'Colour grade' },
  { id: 'post.lut', label: 'LUT' },
  { id: 'post.fullPass', label: 'Full-screen pass' },
  { id: 'vfx.lane', label: 'VFX lanes' },
  ...LANE_EFFECTS.map((e) => ({
    id: laneEffectFeature(e),
    label: `VFX · ${LANE_EFFECT_NAMES[e]}`,
  })),
  { id: 'vfx.trails', label: 'VFX trails' },
  { id: 'vfx.fieldCoupling', label: 'VFX field coupling' },
  { id: 'vfx.freeParticles', label: 'Free particles' },
  { id: 'field.grid', label: '3D grid field' },
  { id: 'capture.background', label: 'Capture background' },
  { id: 'capture.occlusion', label: 'Capture occlusion' },
  ...SLOT_IDS.map((s) => ({ id: slotFeature(s), label: `Slot · ${SLOT_LABELS[s]}` })),
  { id: 'debug.frameCapture', label: 'Frame Debugger' },
  { id: 'debug.gpuTimings', label: 'Per-pass timings' },
];

export const FEATURE_IDS: readonly FeatureId[] = FEATURES.map((f) => f.id);

const FEATURE_ID_SET: ReadonlySet<string> = new Set(FEATURE_IDS);

export const isFeatureId = (id: string): boolean => FEATURE_ID_SET.has(id);

/** The label of `id`, or undefined for an unknown id. */
export const featureLabel = (id: string): string | undefined =>
  FEATURES.find((f) => f.id === id)?.label;
