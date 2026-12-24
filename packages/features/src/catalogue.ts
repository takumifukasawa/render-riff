/**
 * X1-3 (decision 0030 §2 / §3): the renderer feature ids. A feature id names what an export
 * report must name and what a player may add later; whether a target has it is only in that
 * target's declaration (`profiles.ts`), never derived from a GPU capability. Plain data.
 *
 * Adding a renderer feature (docs/architecture.md "Renderer neutrality (X1)"): an entry here
 * first, then the WebGPU implementation, then the id in the `webgpu` profile (C8 test).
 */

/** A feature id: `vfx.lane`, `vfx.module.<Module>`, `slot:<id>`, ... (0030 §3, C8). */
export type FeatureId = string;

export type FeatureDef = { id: FeatureId; label: string };

/**
 * The effects of the app's lane config (`lanes.config.json`): the editor's lane list. Schema,
 * parser and per-effect defaults: lanes.ts. Not feature ids (0030 C8 as revised by G0d): an
 * effect is a project file (`vfx/<id>.vfx.json`, user effects included) and needs exactly the
 * features of the modules in its stacks.
 */
export const LANE_EFFECTS = ['pointcloud', 'voxels', 'trails', 'pointcloudAvoid'] as const;

/**
 * The VFX module types (the WebGPU block registry's ids, packages/vfx blocks.ts): one feature
 * `vfx.module.<Module>` each, so a target declares the modules it can run and an effect file is
 * supported where every module of its stacks is (0030 C8, G0d). A new module adds its id here
 * (packages/vfx catalogue-defaults.test.ts checks the registry against this list).
 */
export const VFX_MODULES = [
  'SpawnRate',
  'PositionFromDepth',
  'SetLifetime',
  'SetSize',
  'SetColorFromCapture',
  'SetColor',
  'SetVelocityRandom',
  'Drag',
  'Turbulence',
  'Accelerate',
  'AgeAndKill',
  'FillToCapacity',
  'FreeSpawn',
  'OutputPoint',
  'OutputQuad',
  'OutputFreePoint',
  'SetLifetimePow',
  'SnapToGrid',
  'SizeOverLife',
  'OutputMesh',
  'AllocStrip',
  'EmitTrailEvents',
  'OutputStrip',
  'SplatDensity',
  'AvoidDensity',
  'Value',
] as const;

/** The feature id of VFX module type `module` (`vfx.module.<Module>`). */
export const vfxModuleFeature = (module: string): FeatureId => `vfx.module.${module}`;

/** Editable shader slots: one authored GLSL body each, wrapped per target (0030 §2 "Shaders"). */
export const SLOT_IDS = [
  'surface',
  'sdf.map',
  'grade',
  'fullPass',
  'post',
  'vfx.customModule',
  'lane.acceleration',
  'fieldUpdate',
] as const;

export type SlotId = (typeof SLOT_IDS)[number];

/** The feature id of slot `id` (`slot:<id>`): a target lists the slots it can wrap. */
export const slotFeature = (id: string): FeatureId => `slot:${id}`;

/** Each lane effect's display name: the one source (the editor's lane list). */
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
  post: 'post()',
  'vfx.customModule': 'VFX custom module()',
  'lane.acceleration': 'acceleration()',
  fieldUpdate: 'fieldUpdate()',
};

/** Every renderer feature, in catalogue order. */
export const FEATURES: readonly FeatureDef[] = [
  { id: 'lighting.deferred', label: 'Deferred lighting' },
  { id: 'shadows.directional', label: 'Directional shadow' },
  { id: 'sdf', label: 'SDF objects' },
  { id: 'mesh.material', label: 'Mesh material files' },
  { id: 'post.bloom', label: 'Bloom' },
  { id: 'post.tonemap', label: 'Tone mapping' },
  { id: 'post.grade', label: 'Colour grade' },
  { id: 'post.lut', label: 'LUT' },
  { id: 'post.fullPass', label: 'Full-screen pass' },
  { id: 'post.userPass', label: 'Post pass files' },
  { id: 'vfx.lane', label: 'VFX lanes' },
  ...VFX_MODULES.map((m) => ({ id: vfxModuleFeature(m), label: `VFX module · ${m}` })),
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
