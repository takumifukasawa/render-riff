/**
 * Mesh output support (Voxels): the built-in meshes, the grid-snap math, the per-instance data
 * derivation (CPU mirror of the vertex shader) and the generated render shader of `OutputMesh`.
 *
 * One instanced draw per lane: `vertsPerParticle` vertices (non-indexed triangle list) x one
 * instance per alive particle. A mesh is a table of positions + a face normal per triangle pair,
 * emitted into the WGSL as constants, so the TS table below is the single source (mesh.test.ts
 * checks it). The mesh is picked by the `OutputMesh.mesh` enum (codegen param); further meshes
 * are added to `MESHES` and the enum.
 *
 * Lighting: on a forward host a PLACEHOLDER (Lambert with one fixed key light (world space)
 * plus a constant ambient term; opaque: alpha blend state with alpha 1, depth write + test).
 * T414 lit voxels: on a deferred host the lane draws `meshRenderShaderLit` in the opaque queue
 * instead (gpu-pass G-buffer: albedo = particle colour, default roughness / metallic, the
 * lane's `emissive` above 1 adds glow), lit by the host's light entities.
 */
import { GBUFFER_WGSL } from '@render-riff/gpu-pass';
import type { ResolvedModule } from './schema';

export type Vec3 = readonly [number, number, number];

export interface MeshData {
  id: string;
  /** Triangle-list positions (3 per triangle), unit size (cube edge 1, centred). */
  positions: readonly Vec3[];
  /** One normal per triangle (positions.length / 3). */
  normals: readonly Vec3[];
}

function buildCube(): MeshData {
  // Per face: outward normal + 4 corners in CCW order seen from outside.
  const faces: { n: Vec3; c: [Vec3, Vec3, Vec3, Vec3] }[] = [
    {
      n: [1, 0, 0],
      c: [
        [0.5, -0.5, 0.5],
        [0.5, -0.5, -0.5],
        [0.5, 0.5, -0.5],
        [0.5, 0.5, 0.5],
      ],
    },
    {
      n: [-1, 0, 0],
      c: [
        [-0.5, -0.5, -0.5],
        [-0.5, -0.5, 0.5],
        [-0.5, 0.5, 0.5],
        [-0.5, 0.5, -0.5],
      ],
    },
    {
      n: [0, 1, 0],
      c: [
        [-0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        [0.5, 0.5, -0.5],
        [-0.5, 0.5, -0.5],
      ],
    },
    {
      n: [0, -1, 0],
      c: [
        [-0.5, -0.5, -0.5],
        [0.5, -0.5, -0.5],
        [0.5, -0.5, 0.5],
        [-0.5, -0.5, 0.5],
      ],
    },
    {
      n: [0, 0, 1],
      c: [
        [-0.5, -0.5, 0.5],
        [0.5, -0.5, 0.5],
        [0.5, 0.5, 0.5],
        [-0.5, 0.5, 0.5],
      ],
    },
    {
      n: [0, 0, -1],
      c: [
        [0.5, -0.5, -0.5],
        [-0.5, -0.5, -0.5],
        [-0.5, 0.5, -0.5],
        [0.5, 0.5, -0.5],
      ],
    },
  ];
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  for (const f of faces) {
    const [a, b, c, d] = f.c;
    positions.push(a, b, c, a, c, d);
    normals.push(f.n, f.n);
  }
  return { id: 'cube', positions, normals };
}

export const CUBE_MESH: MeshData = buildCube();
export const MESHES: ReadonlyMap<string, MeshData> = new Map([[CUBE_MESH.id, CUBE_MESH]]);
export const MESH_IDS: readonly string[] = [...MESHES.keys()];

export const meshVertexCount = (id: string): number =>
  (MESHES.get(id) ?? CUBE_MESH).positions.length;

// ---- grid snap ---------------------------------------------------------------------------

/**
 * Snap one coordinate to the centre of its grid cell: (floor(p / cell) + 0.5) * cell. This is the
 * LiMixer modulo snap (p - mod(p, cell)) shifted by half a cell so a cube of edge `cell` covers
 * the cell exactly. cell <= 0 (or non-finite) = no snap. Mirrors `vfxSnapToGrid` (WGSL).
 */
export function snapToGrid(p: number, cell: number): number {
  if (!(cell > 0) || !Number.isFinite(cell)) return p;
  return (Math.floor(p / cell) + 0.5) * cell;
}

export const snapVec3 = (p: Vec3, cell: number): [number, number, number] => [
  snapToGrid(p[0], cell),
  snapToGrid(p[1], cell),
  snapToGrid(p[2], cell),
];

export const SNAP_WGSL = /* wgsl */ `
fn vfxSnapToGrid(p: vec3f, cell: f32) -> vec3f {
  if (!(cell > 0.0)) { return p; }
  return (floor(p / cell) + vec3f(0.5)) * cell;
}
`;

// ---- lighting (placeholder) --------------------------------------------------------------

/** World-space direction towards the key light (normalised in the shader). */
export const KEY_LIGHT_DIR: Vec3 = [0.4, 0.8, 0.45];
export const AMBIENT = 0.35;
export const KEY_INTENSITY = 0.85;

/** Lambert shade factor for a unit `normal`: ambient + key * max(n . l, 0). */
export function lambert(normal: Vec3): number {
  const l = KEY_LIGHT_DIR;
  const len = Math.hypot(l[0], l[1], l[2]);
  const d = (normal[0] * l[0] + normal[1] * l[1] + normal[2] * l[2]) / len;
  return AMBIENT + KEY_INTENSITY * Math.max(0, d);
}

// ---- per-instance data (CPU mirror of the vertex shader) ----------------------------------

export interface MeshInstance {
  /** Centre in the lane's local space (snapped when `cell` > 0). */
  center: [number, number, number];
  /** Mesh scale: particle size (attrib.x, metres) x sizeScale. */
  scale: number;
  /** Straight-alpha colour of the particle. */
  color: [number, number, number, number];
}

export const MESH_INSTANCE_FLOATS = 8;
export const PARTICLE_FLOATS = 16;

/** Instance data of the particle at float offset `base` of the AoS particle array. */
export function meshInstance(
  particles: ArrayLike<number>,
  base: number,
  o: { cell: number; sizeScale: number },
): MeshInstance {
  const g = (k: number) => particles[base + k]!;
  return {
    center: snapVec3([g(0), g(1), g(2)], o.cell),
    scale: g(12) * o.sizeScale,
    color: [g(8), g(9), g(10), g(11)],
  };
}

/** Pack the alive particles (slot list `alive[0..count)`) into instances: centre xyz, scale, rgba. */
export function packMeshInstances(
  particles: ArrayLike<number>,
  alive: ArrayLike<number>,
  count: number,
  o: { cell: number; sizeScale: number },
): Float32Array {
  const out = new Float32Array(count * MESH_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    const m = meshInstance(particles, alive[i]! * PARTICLE_FLOATS, o);
    const b = i * MESH_INSTANCE_FLOATS;
    out.set(m.center, b);
    out[b + 3] = m.scale;
    out.set(m.color, b + 4);
  }
  return out;
}

// ---- render shader -------------------------------------------------------------------------

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const wv = (v: Vec3) => `vec3f(${f(v[0])}, ${f(v[1])}, ${f(v[2])})`;

/** WGSL constant tables of a mesh (`MESH_POS`, `MESH_NRM`) + its vertex count. */
export function meshWgsl(mesh: MeshData): string {
  return /* wgsl */ `
const MESH_VERTS: u32 = ${mesh.positions.length}u;
var<private> MESH_POS = array<vec3f, ${mesh.positions.length}>(${mesh.positions.map(wv).join(', ')});
var<private> MESH_NRM = array<vec3f, ${mesh.normals.length}>(${mesh.normals.map(wv).join(', ')});
`;
}

/**
 * Full render module of an `OutputMesh` node. `base` = the lane's common declarations (structs,
 * Camera, bindings, `P()`), from codegen.ts.
 */
export function meshRenderShader(base: string, out: ResolvedModule): string {
  const mesh = MESHES.get(String(out.raw['mesh'])) ?? CUBE_MESH;
  return `${base}
${SNAP_WGSL}
${meshWgsl(mesh)}
struct VOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) normal: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let pt = particles[aliveList[ii]];
  let center = vfxSnapToGrid(pt.position.xyz, P(${out.slots['snapCell']}u));
  let scale = pt.attrib.x * P(${out.slots['sizeScale']}u);
  var o: VOut;
  o.pos = cam.viewProj * vfxWorld(center + MESH_POS[vi] * scale);
  o.color = vec4f(pt.color.rgb * P(${out.slots['emissive']}u), pt.color.a);
  o.normal = vfxNormal(MESH_NRM[vi / 3u]);
  return o;
}
// Placeholder lighting (stage-4 lit blocks replace it): one fixed key light + ambient.
const KEY_DIR = normalize(${wv(KEY_LIGHT_DIR)});
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let shade = ${f(AMBIENT)} + ${f(KEY_INTENSITY)} * max(dot(normalize(i.normal), KEY_DIR), 0.0);
  return vec4f(i.color.rgb * shade * i.color.a, i.color.a);
}
`;
}

/** Roughness / metallic of lit voxels (the scene meshes' defaults). */
export const LIT_MESH_ROUGHNESS = 0.5;
export const LIT_MESH_METALLIC = 0;

/**
 * T414: the G-buffer variant of `meshRenderShader` (same vertex placement; fragment = gpu-pass
 * `gbufferLit`). Albedo = the particle colour; `emissive` (default 1) above 1 adds
 * colour x (emissive - 1) as glow; velocity from the camera's previous viewProj and the
 * lane's previous model. The grid snap runs in the lane's local space.
 */
export function meshRenderShaderLit(base: string, out: ResolvedModule): string {
  const mesh = MESHES.get(String(out.raw['mesh'])) ?? CUBE_MESH;
  return `${base}
${SNAP_WGSL}
${meshWgsl(mesh)}
${GBUFFER_WGSL}
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) color: vec4f,
  @location(1) normal: vec3f,
  @location(2) clip: vec4f,
  @location(3) prevClip: vec4f,
  @location(4) glow: f32,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let pt = particles[aliveList[ii]];
  let center = vfxSnapToGrid(pt.position.xyz, P(${out.slots['snapCell']}u));
  let scale = pt.attrib.x * P(${out.slots['sizeScale']}u);
  let local = center + MESH_POS[vi] * scale;
  var o: VOut;
  o.pos = cam.viewProj * vfxWorld(local);
  o.clip = o.pos;
  o.prevClip = cam.prevViewProj * vfxPrevWorld(local);
  o.color = pt.color;
  o.normal = vfxNormal(MESH_NRM[vi / 3u]);
  o.glow = max(P(${out.slots['emissive']}u) - 1.0, 0.0);
  return o;
}
@fragment fn fs(i: VOut) -> GBufferOut {
  return gbufferLit(i.color.rgb, i.normal, ${f(LIT_MESH_ROUGHNESS)}, ${f(LIT_MESH_METALLIC)},
    i.color.rgb * i.glow, gbufferVelocity(i.clip, i.prevClip));
}
`;
}
