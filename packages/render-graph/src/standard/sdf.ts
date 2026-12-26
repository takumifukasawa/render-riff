/**
 * Object-space raymarched SDF objects (T416, decision 0011 #19 + the 4b/4c log: "SDF in two
 * modes (object-space proxy boxes and screen-space full-screen march), both writing G-buffer +
 * depth with real-depth early-out"). This is the OBJECT-SPACE mode; a screen-space full-screen
 * march is a later task.
 *
 * Own code (decision 0012: the structure follows PaleGL's object-space raymarch material — a proxy
 * box rasterised, the ray marched in the object's space, G-buffer + depth written — rewritten
 * here; sphere tracing ref: J. C. Hart, "Sphere Tracing", The Visual Computer 1996,
 * https://doi.org/10.1007/s003710050084; the normal is
 * the central-difference gradient; nothing third-party is ported).
 *
 * Per SDF object = one proxy box (half extents `halfSize`, object units) placed by its model
 * matrix. The vertex stage (library WGSL `SDF_VERTEX_WGSL`) rasterises the box's BACK faces (so a
 * camera inside the box still gets every pixel, each once); the fragment stage is the user's
 * `map(p)` compiled through the `fragmentSdf` template (crates/shader-compiler, fragment id
 * `map`): the pixel's ray unprojected from its clip position (perspective and the shadow
 * pass's orthographic light camera alike), taken to object space, clipped to the box and to the
 * REAL depth already in the view (`depth` before this pass: meshes, the M2 cube, the capture
 * background; copied into `sdf.depth` because a pass cannot read its own depth attachment),
 * sphere-traced, then frag depth + the G-buffer like the `surface()` slot. A miss or a real
 * surface in front of the box entry discards before / during the march: that is the early-out.
 * The hardware depth test (`less`) against the written frag depth resolves the rest.
 *
 * M4S: an object whose material has a GLSL file is drawn with the pipeline of the two files together
 * (template `fragmentSdfMaterial`, `SdfPassOptions.shaded`). `surface()` does not move the hit, so
 * every depth-only draw (shadow, selection mask) stays with the map file's own pipeline.
 * M4X: such a pipeline may read the images of the material (bind group `MATERIAL_TEXTURE_GROUP`, the
 * textured templates); it has a layout of its own, everything else keeps the three groups.
 *
 * Shadows: the same fragment module in a depth-only pipeline (`SDF shadow`), drawn by the host's
 * shadow provider through `drawShadowSdfPass` with the light's Camera block; the depth copy is a
 * 1x1 far texture there (no early-out).
 *
 * Bind groups: 0 = Camera (gpu-pass CAMERA_WGSL), 1 = Frame (fragment-contract.ts, `FRAGMENT_FRAME_BYTES` = 192 B),
 * 2 = object records (read-only storage, `SDF_OBJECT_BYTES` each) + the depth copy (unfilterable
 * float) + a non-filtering sampler + the material records (read-only storage, one per object, the
 * layout of a mesh instance's: `SDF_MATERIAL_BYTES`). Mirrors the template constants (fragmentTemplateLayout();
 * apps/desktop utility fragment-contract.test.ts compares them). Plain data + functions.
 */
import { setActiveViewport } from './active';
import {
  CAMERA_WGSL,
  GBUFFER_ALBEDO,
  GBUFFER_NAMES,
  GBUFFER_NORMAL,
  GBUFFER_VELOCITY,
  gbufferColorTargets,
  timelineClockOf,
  type TimelineClockFields,
} from '@render-riff/gpu-pass';
import type { GraphPass, PassContext } from '../pass';
import {
  FRAGMENT_ENTRY,
  FRAGMENT_FRAME_BYTES,
  FRAME_FLOAT_COUNT,
  MATERIAL_TEXTURE_GROUP,
  SURFACE_DEFAULT_METALLIC,
  SURFACE_DEFAULT_ROUGHNESS,
  writeFrameUniform,
} from './fragment-contract';
import { invertMat4, type Aabb, type Mat4Like } from './shadow-fit';
import {
  DEFAULT_SDF,
  DEFAULT_SDF_MAP_GLSL,
  SDF_MAX_STEPS,
  type SdfSettings,
} from '@render-riff/features';

type Vec3 = [number, number, number];

/** Fragment id of an SDF object's `map(p)` (template `fragmentSdf`). */
export const SDF_FRAGMENT = 'map';
export const SDF_CAMERA_GROUP = 0;
export const SDF_FRAME_GROUP = 1;
export const SDF_OBJECT_GROUP = 2;
export const SDF_OBJECTS_BINDING = 0;
export const SDF_DEPTH_BINDING = 1;
export const SDF_SAMPLER_BINDING = 2;
export const SDF_MATERIALS_BINDING = 3;
/** Bytes per object record: model, invModel (mat4), halfSize, color, march (vec4). */
export const SDF_OBJECT_BYTES = 176;
export const SDF_OBJECT_FLOATS = SDF_OBJECT_BYTES / 4;
/** Bytes per material record (`MeshMaterial`): color, emissive, rm (vec4), user (vec4[4]). */
export const SDF_MATERIAL_BYTES = 112;
export const SDF_MATERIAL_FLOATS = SDF_MATERIAL_BYTES / 4;
export { SDF_MAX_STEPS };

/** The graph queue of the SDF pass (after `background`: the capture depth is in `depth`). */
export const SDF_QUEUE = 'sdf';
export const SDF_PASS = 'sdf-objects';
/** Graph resource: the view's depth before the SDF pass (the early-out reads it). */
export const SDF_DEPTH_COPY = 'sdf.depth';
export const SDF_SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
export const SDF_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';
/** The shadow pipeline's depth format (render-graph `shadow.ts` SHADOW_MAP_FORMAT). */
export const SDF_SHADOW_FORMAT: GPUTextureFormat = 'depth32float';

export { DEFAULT_SDF_MAP_GLSL };

export { DEFAULT_SDF, type SdfSettings };

/** One object to draw this frame. */
export interface SdfObjectInput {
  /** Pipeline key (the map file the entity references). */
  map: string;
  /** M4S: the GLSL file of its material (null / absent = none): `SdfPassOptions.shaded`. */
  shader?: string | null;
  /** Object -> world, column-major. */
  model: Mat4Like;
  /** Proxy box half extents (object units, > 0). */
  halfSize: Vec3;
  /** Linear base colour (what the object is drawn with when it has no `material`). */
  color: Vec3;
  /**
   * M4A: the packed material record, `SDF_MATERIAL_FLOATS` floats (linear colour + 1, emissive x
   * its intensity + the bits of the assigned built-in textures, roughness / metallic / uvScale (0 = 1),
   * the 16 user floats). Absent:
   * `color` with the built-in roughness / metallic and no emissive.
   */
  material?: ArrayLike<number>;
  /**
   * M4X: the images of its material (`SdfPassOptions.textureGroup` knows them). With them `shaded` is
   * asked also when there is no `shader`.
   */
  images?: object | null;
}

/**
 * Library vertex stage: the unit proxy cube (-0.5..0.5, `sdfProxyCubeVertices`) scaled to the
 * object's box and placed in the world; outputs the clip position as a varying too (the template
 * unprojects the pixel's ray from it) and the object record index (flat). A mirrored model
 * (halfSize.w = -1) mirrors the box in x, which is the same box, so the winding stays outward.
 */
export const SDF_VERTEX_WGSL = /* wgsl */ `
${CAMERA_WGSL}
struct SdfObject {
  model: mat4x4f,
  invModel: mat4x4f,
  halfSize: vec4f,
  color: vec4f,
  march: vec4f,
};
@group(${SDF_CAMERA_GROUP}) @binding(0) var<uniform> cam: Camera;
@group(${SDF_OBJECT_GROUP}) @binding(${SDF_OBJECTS_BINDING}) var<storage, read> objects: array<SdfObject>;

struct SdfVsOut {
  @builtin(position) pos: vec4f,
  @location(0) clip: vec4f,
  @location(1) @interpolate(flat) object: u32,
};

@vertex fn vs(@location(0) p: vec3f, @builtin(instance_index) index: u32) -> SdfVsOut {
  let o = objects[index];
  let local = p * 2.0 * o.halfSize.xyz * vec3f(o.halfSize.w, 1.0, 1.0);
  let world = o.model * vec4f(local, 1.0);
  var out: SdfVsOut;
  out.pos = cam.viewProj * world;
  out.clip = out.pos;
  out.object = index;
  return out;
}
`;
export const SDF_VERTEX_ENTRY = 'vs';

/** The 36 vertices (xyz) of the unit cube -0.5..0.5, counter-clockwise seen from outside. */
export function sdfProxyCubeVertices(): Float32Array<ArrayBuffer> {
  // per face: outward axis, then two in-plane axes (u x v = outward)
  const faces: [Vec3, Vec3, Vec3][] = [
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 0],
    ],
    [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [0, 1, 0],
      [1, 0, 0],
    ],
  ];
  const out = new Float32Array(36 * 3);
  let k = 0;
  for (const [n, u, v] of faces) {
    const corner = (a: number, b: number): Vec3 => [
      0.5 * (n[0] + a * u[0] + b * v[0]),
      0.5 * (n[1] + a * u[1] + b * v[1]),
      0.5 * (n[2] + a * u[2] + b * v[2]),
    ];
    const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      out.set(q[i]!, k);
      k += 3;
    }
  }
  return out;
}
export const SDF_PROXY_VERTEX_COUNT = 36;

/**
 * Pack one object record into `out` at float `at` (std430 = the WGSL struct): model, inverse
 * model, halfSize (w = -1 for a mirrored model), linear colour, march = (steps, epsilon, early-out
 * 0/1, normal epsilon). Returns false (nothing written) for a singular / non-finite model or a
 * non-positive size: such an object is not drawn.
 */
export function packSdfObject(
  out: Float32Array,
  at: number,
  o: SdfObjectInput,
  s: SdfSettings,
): boolean {
  if (!o.halfSize.every((h) => h > 0 && Number.isFinite(h))) return false;
  for (let i = 0; i < 16; i++) if (!Number.isFinite(o.model[i]!)) return false;
  const det = det3(o.model);
  if (!(Math.abs(det) > 1e-12)) return false;
  const inv = invertMat4(o.model);
  for (let i = 0; i < 16; i++) if (!Number.isFinite(inv[i]!)) return false;
  for (let i = 0; i < 16; i++) out[at + i] = o.model[i]!;
  out.set(inv, at + 16);
  out[at + 32] = o.halfSize[0];
  out[at + 33] = o.halfSize[1];
  out[at + 34] = o.halfSize[2];
  out[at + 35] = det < 0 ? -1 : 1;
  out[at + 36] = o.color[0];
  out[at + 37] = o.color[1];
  out[at + 38] = o.color[2];
  out[at + 39] = 1;
  out[at + 40] = Math.min(SDF_MAX_STEPS, Math.max(1, Math.round(s.maxSteps)));
  out[at + 41] = s.epsilon;
  out[at + 42] = s.earlyOut ? 1 : 0;
  out[at + 43] = s.normalEpsilon;
  return true;
}

/** Write the material record of `o` into `out` at float `at` (`SdfObjectInput.material`). */
export function packSdfMaterial(out: Float32Array, at: number, o: SdfObjectInput): void {
  if (o.material) {
    for (let i = 0; i < SDF_MATERIAL_FLOATS; i++) out[at + i] = o.material[i] ?? 0;
    return;
  }
  out.fill(0, at, at + SDF_MATERIAL_FLOATS);
  out.set(o.color, at);
  out[at + 3] = 1;
  out[at + 8] = SURFACE_DEFAULT_ROUGHNESS;
  out[at + 9] = SURFACE_DEFAULT_METALLIC;
}

/** Determinant of the upper-left 3x3 of a column-major 4x4. */
function det3(m: Mat4Like): number {
  return (
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
    m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
    m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!)
  );
}

/** World AABB of one proxy box (the 3x3 part's absolute values times the half extents). */
export function sdfProxyBounds(model: Mat4Like, halfSize: Vec3): Aabb {
  const min: Vec3 = [0, 0, 0];
  const max: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const e =
      Math.abs(model[k]!) * halfSize[0] +
      Math.abs(model[4 + k]!) * halfSize[1] +
      Math.abs(model[8 + k]!) * halfSize[2];
    const c = model[12 + k]!;
    min[k] = c - e;
    max[k] = c + e;
  }
  return { min, max };
}

/** Union of the objects' proxy-box AABBs (null = none drawable). */
export function sdfObjectsBounds(objects: readonly SdfObjectInput[]): Aabb | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const o of objects) {
    const b = sdfProxyBounds(o.model, o.halfSize);
    if (![...b.min, ...b.max].every(Number.isFinite)) continue;
    any = true;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, b.min[k]!);
      max[k] = Math.max(max[k]!, b.max[k]!);
    }
  }
  return any ? { min, max } : null;
}

/**
 * CPU mirror of the template's ray set-up (object space): the interval [enter, exit] of the ray
 * `ro + rd t` (rd unit) inside the box of half extents `h`, from t = 0, up to `far` and the real
 * surface at `realT` (Infinity = none). null = empty (the template discards).
 */
export function sdfRayInterval(
  ro: Vec3,
  rd: Vec3,
  h: Vec3,
  far: number,
  realT = Infinity,
): { enter: number; exit: number } | null {
  let enter = 0;
  let exit = Math.min(far, realT);
  for (let k = 0; k < 3; k++) {
    const inv = Math.abs(rd[k]!) > 1e-12 ? 1 / rd[k]! : rd[k]! >= 0 ? 1e30 : -1e30;
    const a = (-h[k]! - ro[k]!) * inv;
    const b = (h[k]! - ro[k]!) * inv;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  return enter < exit ? { enter, exit } : null;
}

/** CPU mirror of the template's sphere trace: the hit t, or null (miss / out of steps). */
export function marchSdf(
  map: (p: Vec3) => number,
  ro: Vec3,
  rd: Vec3,
  interval: { enter: number; exit: number },
  steps: number,
  epsilon: number,
): { t: number; steps: number } | null {
  let t = interval.enter;
  const n = Math.min(SDF_MAX_STEPS, Math.max(1, Math.round(steps)));
  for (let i = 0; i < n; i++) {
    const d = map([ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t]);
    if (d < Math.max(epsilon, 1e-7)) return { t, steps: i + 1 };
    t += d;
    if (!(t <= interval.exit)) return null;
  }
  return null;
}

// --- GPU ------------------------------------------------------------------------------------

const VERTEX = 1;
const FRAGMENT = 2;

interface SdfShared {
  camLayout: GPUBindGroupLayout;
  frameLayout: GPUBindGroupLayout;
  objectLayout: GPUBindGroupLayout;
  layout: GPUPipelineLayout;
  vertex: GPUShaderModule;
  sampler: GPUSampler;
  /** 1x1 r32float = 1 (far): the depth copy of the shadow pass / early-out off. */
  far: GPUTextureView;
  cube: GPUBuffer;
}

const sharedByDevice = new WeakMap<GPUDevice, SdfShared>();

/** Per-device layouts, vertex module, proxy cube, far dummy (every SDF pipeline shares them). */
export function sdfShared(device: GPUDevice): SdfShared {
  let s = sharedByDevice.get(device);
  if (s) return s;
  const camLayout = device.createBindGroupLayout({
    label: 'sdf: camera',
    entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const frameLayout = device.createBindGroupLayout({
    label: 'sdf: frame',
    entries: [{ binding: 0, visibility: FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const objectLayout = device.createBindGroupLayout({
    label: 'sdf: objects',
    entries: [
      {
        binding: SDF_OBJECTS_BINDING,
        visibility: VERTEX | FRAGMENT,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: SDF_DEPTH_BINDING,
        visibility: FRAGMENT,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: SDF_SAMPLER_BINDING, visibility: FRAGMENT, sampler: { type: 'non-filtering' } },
      {
        binding: SDF_MATERIALS_BINDING,
        visibility: FRAGMENT,
        buffer: { type: 'read-only-storage' },
      },
    ],
  });
  const farTex = device.createTexture({
    label: 'sdf: far depth',
    size: { width: 1, height: 1 },
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: farTex }, new Float32Array([1]), { bytesPerRow: 4 }, [1, 1]);
  const v = sdfProxyCubeVertices();
  const cube = device.createBuffer({
    label: 'sdf: proxy cube',
    size: v.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(cube, 0, v);
  s = {
    camLayout,
    frameLayout,
    objectLayout,
    layout: device.createPipelineLayout({
      label: 'sdf',
      bindGroupLayouts: [camLayout, frameLayout, objectLayout],
    }),
    vertex: device.createShaderModule({ label: 'sdf proxy vs', code: SDF_VERTEX_WGSL }),
    sampler: device.createSampler({ label: 'sdf: depth', magFilter: 'nearest' }),
    far: farTex.createView(),
    cube,
  };
  sharedByDevice.set(device, s);
  return s;
}

const texturedLayouts = new WeakMap<GPUBindGroupLayout, GPUPipelineLayout>();

/** The layout of the pipelines that read images: the three groups and `textures`. */
function texturedLayout(device: GPUDevice, textures: GPUBindGroupLayout): GPUPipelineLayout {
  let layout = texturedLayouts.get(textures);
  if (!layout) {
    const { camLayout, frameLayout, objectLayout } = sdfShared(device);
    layout = device.createPipelineLayout({
      label: 'sdf, textured',
      bindGroupLayouts: [camLayout, frameLayout, objectLayout, textures],
    });
    texturedLayouts.set(textures, layout);
  }
  return layout;
}

/** The pipelines that read group `MATERIAL_TEXTURE_GROUP`. */
const texturedPipelines = new WeakSet<GPURenderPipeline>();

function sdfPipelineDescriptor(
  device: GPUDevice,
  fragment: GPUShaderModule,
  label: string,
  shadow: boolean,
  textures?: GPUBindGroupLayout,
): GPURenderPipelineDescriptor {
  const s = sdfShared(device);
  return {
    label,
    layout: textures ? texturedLayout(device, textures) : s.layout,
    vertex: {
      module: s.vertex,
      entryPoint: SDF_VERTEX_ENTRY,
      buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
      ],
    },
    // the shadow pipeline has no colour targets: the G-buffer outputs are dropped
    fragment: {
      module: fragment,
      entryPoint: FRAGMENT_ENTRY,
      targets: shadow ? [] : gbufferColorTargets(SDF_SCENE_FORMAT),
    },
    // back faces: a camera inside the box still covers every pixel, each once
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: {
      format: shadow ? SDF_SHADOW_FORMAT : SDF_DEPTH_FORMAT,
      depthWriteEnabled: true,
      depthCompare: 'less',
    },
  };
}

/** The shadow (depth-only) pipeline built with each G-buffer pipeline. */
const shadowOf = new WeakMap<GPURenderPipeline, GPURenderPipeline>();

/**
 * Build the G-buffer pipeline of one compiled `map(p)` module (user-fragment `build` option); its
 * depth-only shadow twin is built with it (`sdfShadowPipeline`). Either failing fails the build.
 */
export async function buildSdfPipeline(
  device: GPUDevice,
  fragment: GPUShaderModule,
): Promise<GPURenderPipeline> {
  const [g, sh] = await Promise.all([
    device.createRenderPipelineAsync(sdfPipelineDescriptor(device, fragment, 'sdf map', false)),
    device.createRenderPipelineAsync(
      sdfPipelineDescriptor(device, fragment, 'sdf map shadow', true),
    ),
  ]);
  shadowOf.set(g, sh);
  return g;
}

/**
 * M4S: the G-buffer pipeline of a map file shaded by a material file (no depth-only twin). M4X:
 * `textures` = the layout of the images' group, for the module of a textured variant.
 */
export async function buildSdfMaterialPipeline(
  device: GPUDevice,
  fragment: GPUShaderModule,
  textures?: GPUBindGroupLayout,
): Promise<GPURenderPipeline> {
  const label = textures ? 'sdf material, textured' : 'sdf material';
  const pipeline = await device.createRenderPipelineAsync(
    sdfPipelineDescriptor(device, fragment, label, false, textures),
  );
  if (textures) texturedPipelines.add(pipeline);
  return pipeline;
}

export function sdfShadowPipeline(gbuffer: GPURenderPipeline): GPURenderPipeline | null {
  return shadowOf.get(gbuffer) ?? null;
}

export interface SdfPassOptions<V> {
  name?: string;
  queue?: string;
  views?: readonly string[];
  /** The objects (read once per frame in prepareFrame). */
  objects: () => readonly SdfObjectInput[];
  /** The applied pipeline of a map on `device` (null = not compiled yet: not drawn). */
  pipeline: (map: string, device: GPUDevice) => GPURenderPipeline | null;
  /**
   * M4S: the G-buffer pipeline of `map` shaded by the material file `shader` (null = none yet: the
   * map's own pipeline draws with the material's values). M4X: `shader` null = the map file with the
   * images of a material that has values only.
   */
  shaded?: (map: string, shader: string | null, device: GPUDevice) => GPURenderPipeline | null;
  /** M4X: the bind group of `images` for a pipeline that reads them (null = none: all white). */
  textureGroup?: (images: object | null, device: GPUDevice) => GPUBindGroup;
  /** The view's Camera block (null = skip the view). */
  camera: (ctx: PassContext<V>) => GPUBuffer | null;
  settings?: () => SdfSettings;
  /** Panic bypass: user code is skipped (SDF objects are user code: none is drawn). */
  bypassUser?: () => boolean;
  /** `Frame.resolution` (the game view's render size; absent = 0 x 0). */
  frameSize?: () => { width: number; height: number };
}

export interface SdfPassStats {
  /** Objects with a pipeline drawn per view this frame. */
  drawn: number;
  /** Objects skipped: no pipeline yet (not compiled) or an unusable transform / size. */
  skipped: number;
  /** Times the depth copy was recorded. */
  copies: number;
  /** Times objects were drawn into the shadow map. */
  shadowDraws: number;
  /** Objects drawn this frame with a pipeline that reads images (0: no group more than before M4X). */
  textured: number;
  /** The maps drawn this frame. */
  maps: string[];
  /**
   * Frame index of the last prepareFrame (-1 never). The graph skips the pass (and its
   * prepareFrame) while the panic bypass excludes user passes: then it stops advancing.
   */
  frame: number;
}

export type SdfPass<V = unknown> = GraphPass<V> & {
  readonly o: SdfPassOptions<V>;
  device: GPUDevice | null;
  objects: GPUBuffer | null;
  /** The material records (grown with `objects`). */
  materials: GPUBuffer | null;
  capacity: number;
  frameBuf: GPUBuffer | null;
  frameBind: GPUBindGroup | null;
  readonly frameData: Float32Array<ArrayBuffer>;
  data: Float32Array<ArrayBuffer>;
  materialData: Float32Array<ArrayBuffer>;
  /** Per drawn record: its G-buffer pipeline (index = record = instance index). */
  draws: GPURenderPipeline[];
  /** Per drawn record: the images' group its G-buffer pipeline reads (null: it reads none). */
  groups: (GPUBindGroup | null)[];
  /** Per drawn record: its depth-only pipeline, always the map file's (shadow, selection mask). */
  depths: (GPURenderPipeline | null)[];
  /** Per drawn record: the input it was packed from (same index as `draws`). */
  inputs: SdfObjectInput[];
  readonly camBinds: Map<GPUBuffer, GPUBindGroup>;
  /** Group 2 per depth-copy texture (or the far dummy), rebuilt when the objects buffer grows. */
  readonly objectBinds: Map<GPUTextureView, GPUBindGroup>;
  objectBindsFor: GPUBuffer | null;
  settingsNow: SdfSettings;
  stats: SdfPassStats;
};

export function createSdfPass<V = unknown>(o: SdfPassOptions<V>): SdfPass<V> {
  const self: SdfPass<V> = {
    name: o.name ?? SDF_PASS,
    queue: o.queue ?? SDF_QUEUE,
    source: { wgsl: ['packages/render-graph/src/standard/sdf.ts'] },
    reads: ['scene', 'depth', ...GBUFFER_NAMES, SDF_DEPTH_COPY],
    writes: ['scene', 'depth', ...GBUFFER_NAMES, SDF_DEPTH_COPY],
    views: o.views,
    user: true,
    o,
    device: null,
    objects: null,
    materials: null,
    capacity: 0,
    frameBuf: null,
    frameBind: null,
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
    data: new Float32Array(SDF_OBJECT_FLOATS * 4),
    materialData: new Float32Array(SDF_MATERIAL_FLOATS * 4),
    draws: [],
    groups: [],
    depths: [],
    inputs: [],
    camBinds: new Map(),
    objectBinds: new Map(),
    objectBindsFor: null,
    settingsNow: { ...DEFAULT_SDF },
    stats: { drawn: 0, skipped: 0, copies: 0, shadowDraws: 0, textured: 0, maps: [], frame: -1 },
    prepareFrame: (frame, device) => prepareFrameSdfPass(self, frame, device),
    encode: (encoder, ctx) => encodeSdfPass(self, encoder, ctx),
    destroy: () => destroySdfPass(self),
  };
  return self;
}

/** Once per frame: settings, records, upload (the objects buffer grows by doubling). */
export function prepareFrameSdfPass<V>(
  self: SdfPass<V>,
  frame: { time: number; dt: number; frameIndex: number } & TimelineClockFields,
  device: GPUDevice,
): void {
  self.stats.frame = frame.frameIndex;
  if (self.device !== device) {
    destroySdfPass(self);
    self.device = device;
    self.frameBuf = device.createBuffer({
      label: 'sdf: frame',
      size: FRAGMENT_FRAME_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    self.frameBind = device.createBindGroup({
      label: 'sdf: frame',
      layout: sdfShared(device).frameLayout,
      entries: [{ binding: 0, resource: { buffer: self.frameBuf } }],
    });
  }
  const s = self.o.settings?.() ?? DEFAULT_SDF;
  self.settingsNow = s;
  self.draws = [];
  self.groups = [];
  self.depths = [];
  self.inputs = [];
  self.stats.drawn = 0;
  self.stats.textured = 0;
  self.stats.skipped = 0;
  self.stats.maps = [];
  const list = s.enabled && !self.o.bypassUser?.() ? self.o.objects() : [];
  if (self.data.length < list.length * SDF_OBJECT_FLOATS) {
    self.data = new Float32Array(Math.max(list.length, 4) * 2 * SDF_OBJECT_FLOATS);
    self.materialData = new Float32Array(Math.max(list.length, 4) * 2 * SDF_MATERIAL_FLOATS);
  }
  const maps = new Set<string>();
  for (const obj of list) {
    const p = self.o.pipeline(obj.map, device);
    if (!p || !packSdfObject(self.data, self.draws.length * SDF_OBJECT_FLOATS, obj, s)) {
      self.stats.skipped++;
      continue;
    }
    packSdfMaterial(self.materialData, self.draws.length * SDF_MATERIAL_FLOATS, obj);
    const { shader = null, images = null } = obj;
    const own = shader === null && images === null;
    const pipeline = (own ? null : self.o.shaded?.(obj.map, shader, device)) ?? p;
    const group = texturedPipelines.has(pipeline) ? self.o.textureGroup!(images, device) : null;
    if (group) self.stats.textured++;
    self.draws.push(pipeline);
    self.groups.push(group);
    self.depths.push(sdfShadowPipeline(p));
    self.inputs.push(obj);
    maps.add(obj.map);
  }
  self.stats.maps = [...maps];
  const n = self.draws.length;
  if (n === 0) return;
  if (n > self.capacity || !self.objects || !self.materials) {
    let cap = Math.max(4, self.capacity);
    while (cap < n) cap *= 2;
    self.objects?.destroy();
    self.objects = device.createBuffer({
      label: 'sdf: objects',
      size: cap * SDF_OBJECT_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    self.materials?.destroy();
    self.materials = device.createBuffer({
      label: 'sdf: materials',
      size: cap * SDF_MATERIAL_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    self.capacity = cap;
  }
  device.queue.writeBuffer(self.objects, 0, self.data, 0, n * SDF_OBJECT_FLOATS);
  device.queue.writeBuffer(self.materials, 0, self.materialData, 0, n * SDF_MATERIAL_FLOATS);
  const size = self.o.frameSize?.();
  writeFrameUniform(self.frameData, {
    width: size?.width ?? 0,
    height: size?.height ?? 0,
    time: frame.time,
    dt: frame.dt,
    timeline: timelineClockOf(frame),
    params: [],
  });
  device.queue.writeBuffer(self.frameBuf!, 0, self.frameData);
}

function camBind<V>(self: SdfPass<V>, device: GPUDevice, buf: GPUBuffer): GPUBindGroup {
  let g = self.camBinds.get(buf);
  if (!g) {
    // camera buffers are few (game, scene view, light); a view that re-creates its buffer
    // must not grow this without bound
    if (self.camBinds.size >= 8) self.camBinds.clear();
    g = device.createBindGroup({
      label: 'sdf: camera',
      layout: sdfShared(device).camLayout,
      entries: [{ binding: 0, resource: { buffer: buf } }],
    });
    self.camBinds.set(buf, g);
  }
  return g;
}

function objectBind<V>(self: SdfPass<V>, device: GPUDevice, depth: GPUTextureView): GPUBindGroup {
  if (self.objectBindsFor !== self.objects) {
    self.objectBinds.clear();
    self.objectBindsFor = self.objects;
  }
  let g = self.objectBinds.get(depth);
  if (!g) {
    if (self.objectBinds.size >= 8) self.objectBinds.clear();
    const s = sdfShared(device);
    g = device.createBindGroup({
      label: 'sdf: objects',
      layout: s.objectLayout,
      entries: [
        { binding: SDF_OBJECTS_BINDING, resource: { buffer: self.objects! } },
        { binding: SDF_DEPTH_BINDING, resource: depth },
        { binding: SDF_SAMPLER_BINDING, resource: s.sampler },
        { binding: SDF_MATERIALS_BINDING, resource: { buffer: self.materials! } },
      ],
    });
    self.objectBinds.set(depth, g);
  }
  return g;
}

/** Per view: copy the real depth (early-out on), then one draw per object into the G-buffer. */
export function encodeSdfPass<V>(
  self: SdfPass<V>,
  encoder: GPUCommandEncoder,
  ctx: PassContext<V>,
): void {
  const device = self.device;
  const n = self.draws.length;
  if (n === 0 || !device || device !== ctx.device || !self.objects || !self.frameBind) return;
  const camera = self.o.camera(ctx);
  if (!camera) return;
  const r = ctx.resources;
  const color = r.texture('scene');
  const depth = r.texture('depth');
  let depthView = sdfShared(device).far;
  if (self.settingsNow.earlyOut) {
    const copy = r.texture(SDF_DEPTH_COPY);
    encoder.copyTextureToTexture(
      { texture: depth.texture },
      { texture: copy.texture },
      { width: depth.width, height: depth.height },
    );
    self.stats.copies++;
    depthView = copy.mip(0);
  }
  const load = (view: GPUTextureView): GPURenderPassColorAttachment => ({
    view,
    loadOp: 'load',
    storeOp: 'store',
  });
  const rp = encoder.beginRenderPass({
    label: 'sdf objects',
    colorAttachments: [
      load(color.mip(0)),
      load(r.texture(GBUFFER_ALBEDO).mip(0)),
      load(r.texture(GBUFFER_NORMAL).mip(0)),
      load(r.texture(GBUFFER_VELOCITY).mip(0)),
    ],
    depthStencilAttachment: { view: depth.mip(0), depthLoadOp: 'load', depthStoreOp: 'store' },
  });
  setActiveViewport(rp, ctx.activeRect); // T419b: the proxies rasterise into the active rect
  rp.setBindGroup(SDF_CAMERA_GROUP, camBind(self, device, camera));
  rp.setBindGroup(SDF_FRAME_GROUP, self.frameBind);
  rp.setBindGroup(SDF_OBJECT_GROUP, objectBind(self, device, depthView));
  rp.setVertexBuffer(0, sdfShared(device).cube);
  let bound: GPURenderPipeline | null = null;
  let images: GPUBindGroup | null = null;
  for (let i = 0; i < n; i++) {
    const p = self.draws[i]!;
    if (p !== bound) rp.setPipeline(p);
    bound = p;
    const group = self.groups[i]!;
    if (group && group !== images) rp.setBindGroup(MATERIAL_TEXTURE_GROUP, (images = group));
    rp.draw(SDF_PROXY_VERTEX_COUNT, 1, 0, i);
  }
  rp.end();
  self.stats.drawn = n;
}

/**
 * Shadow caster: every drawn object (when `castShadows`) depth-only into the shadow map with the
 * light's Camera block (`lightCamera`). Only when the objects were packed THIS frame
 * (`frameIndex`): a pass the graph skipped (panic bypass) casts nothing either.
 */
export function drawShadowSdfPass<V>(
  self: SdfPass<V>,
  encoder: GPUCommandEncoder,
  target: { depth: GPUTextureView; depthFormat: GPUTextureFormat },
  lightCamera: GPUBuffer,
  device: GPUDevice,
  frameIndex: number,
): void {
  const n = self.draws.length;
  if (n === 0 || !self.settingsNow.castShadows || self.stats.frame !== frameIndex) return;
  if (self.device !== device || !self.objects || !self.frameBind) return;
  if (target.depthFormat !== SDF_SHADOW_FORMAT)
    throw new Error(`sdf shadow: map format ${target.depthFormat}, want ${SDF_SHADOW_FORMAT}`);
  const rp = encoder.beginRenderPass({
    label: 'sdf objects shadow',
    colorAttachments: [],
    depthStencilAttachment: { view: target.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
  });
  rp.setBindGroup(SDF_CAMERA_GROUP, camBind(self, device, lightCamera));
  rp.setBindGroup(SDF_FRAME_GROUP, self.frameBind);
  rp.setBindGroup(SDF_OBJECT_GROUP, objectBind(self, device, sdfShared(device).far));
  rp.setVertexBuffer(0, sdfShared(device).cube);
  let drew = false;
  for (let i = 0; i < n; i++) {
    const p = self.depths[i];
    if (!p) continue;
    rp.setPipeline(p);
    rp.draw(SDF_PROXY_VERTEX_COUNT, 1, 0, i);
    drew = true;
  }
  rp.end();
  if (drew) self.stats.shadowDraws++;
}

/**
 * Generic depth hook (SV02e, the Scene view's selection mask): the drawn records whose input
 * `pick` accepts, depth-only (the shadow twin pipelines: same `map(p)`, no colour) with `camera`
 * into the depth32float attachment of the caller's open render pass `rp` (`SDF_SHADOW_FORMAT`).
 * Only when the objects were packed THIS frame. Leaves `rp` with the SDF bind groups / pipeline
 * set (the caller sets its own again). Returns the number of draws recorded.
 */
export function drawDepthSdfPass<V>(
  self: SdfPass<V>,
  rp: GPURenderPassEncoder,
  camera: GPUBuffer,
  device: GPUDevice,
  frameIndex: number,
  pick: (input: SdfObjectInput) => boolean,
): number {
  const n = self.draws.length;
  if (n === 0 || self.stats.frame !== frameIndex) return 0;
  if (self.device !== device || !self.objects || !self.frameBind) return 0;
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    if (!pick(self.inputs[i]!)) continue;
    const p = self.depths[i];
    if (!p) continue;
    if (drawn === 0) {
      rp.setBindGroup(SDF_CAMERA_GROUP, camBind(self, device, camera));
      rp.setBindGroup(SDF_FRAME_GROUP, self.frameBind);
      rp.setBindGroup(SDF_OBJECT_GROUP, objectBind(self, device, sdfShared(device).far));
      rp.setVertexBuffer(0, sdfShared(device).cube);
    }
    rp.setPipeline(p);
    rp.draw(SDF_PROXY_VERTEX_COUNT, 1, 0, i);
    drawn++;
  }
  return drawn;
}

export function statsSdfPass<V>(self: SdfPass<V>): SdfPassStats {
  return { ...self.stats, maps: [...self.stats.maps] };
}

export function destroySdfPass<V>(self: SdfPass<V>): void {
  self.objects?.destroy();
  self.materials?.destroy();
  self.frameBuf?.destroy();
  self.objects = null;
  self.materials = null;
  self.frameBuf = null;
  self.frameBind = null;
  self.capacity = 0;
  self.draws = [];
  self.groups = [];
  self.depths = [];
  self.inputs = [];
  self.camBinds.clear();
  self.objectBinds.clear();
  self.objectBindsFor = null;
  self.device = null;
}
