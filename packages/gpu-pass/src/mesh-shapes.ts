/**
 * M1a: the mesh shapes a scene `mesh` can have (`cube` / `sphere` / `plane`), as one vertex table:
 * every shape sits inside the unit cube (-0.5..0.5) and is a plain triangle list, counter-clockwise
 * seen from its front (outside; +Y for the plane). A draw takes a shape's vertex range
 * (`MESH_SHAPES[id].first` / `.count`), so one vertex buffer serves the mesh pass, the shadow map,
 * the selection mask and the wire. Pure data + functions, no GPU objects.
 */

export type MeshShapeId = 'cube' | 'sphere' | 'plane';

/** Draw order of the shapes (= their order in the vertex table and of the sorted instances). */
export const MESH_SHAPE_IDS: readonly MeshShapeId[] = ['cube', 'sphere', 'plane'];

/** f32 per vertex: position xyz, normal xyz, uv (v down, as a texture is read). */
export const MESH_VERTEX_FLOATS = 8;
export const MESH_VERTEX_BYTES = MESH_VERTEX_FLOATS * 4;

/** The UV sphere's segments around the Y axis and rings from pole to pole. */
export const SPHERE_SEGMENTS = 32;
export const SPHERE_RINGS = 16;

type V3 = readonly [number, number, number];

/** Two triangles over the quad `centre + a u + b v` (a, b = +-0.5), u x v = `n`. */
function pushQuad(out: number[], centre: V3, n: V3, u: V3, v: V3): void {
  const corner = (a: number, b: number) => [
    ...[0, 1, 2].map((k) => centre[k]! + 0.5 * (a * u[k]! + b * v[k]!)),
    ...n,
    (a + 1) / 2,
    (1 - b) / 2,
  ];
  const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i]!);
}

/** Per cube face: outward normal, then the in-plane axes u, v (u x v = normal). */
const CUBE_FACES: readonly (readonly [V3, V3, V3])[] = [
  // prettier-ignore
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  // prettier-ignore
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  // prettier-ignore
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  // prettier-ignore
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  // prettier-ignore
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  // prettier-ignore
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

function cube(): number[] {
  const out: number[] = [];
  for (const [n, u, v] of CUBE_FACES) pushQuad(out, [0.5 * n[0], 0.5 * n[1], 0.5 * n[2]], n, u, v);
  return out;
}

/** UV sphere of radius 0.5: smooth normals, u around +Y (0 = +Z, growing to +X), v from the top. */
function sphere(): number[] {
  const out: number[] = [];
  const push = (seg: number, ring: number) => {
    // the last segment ends on the first one's angle: no crack at the seam
    const a = ((seg % SPHERE_SEGMENTS) / SPHERE_SEGMENTS) * 2 * Math.PI;
    const b = (ring / SPHERE_RINGS) * Math.PI;
    const pole = ring === 0 || ring === SPHERE_RINGS;
    const r = pole ? 0 : Math.sin(b);
    const n = [r * Math.sin(a), Math.cos(b), r * Math.cos(a)] as const;
    out.push(...n.map((x) => 0.5 * x), ...n, seg / SPHERE_SEGMENTS, ring / SPHERE_RINGS);
  };
  for (let ring = 0; ring < SPHERE_RINGS; ring++)
    for (let seg = 0; seg < SPHERE_SEGMENTS; seg++) {
      // one triangle per segment at the poles (the other one has no area)
      if (ring < SPHERE_RINGS - 1) {
        push(seg, ring + 1);
        push(seg + 1, ring + 1);
        push(ring === 0 ? seg : seg + 1, ring);
      }
      if (ring > 0) {
        push(seg, ring + 1);
        push(seg + 1, ring);
        push(seg, ring);
      }
    }
  return out;
}

/** The XZ square at y = 0, normal +Y (drawn from both sides: the mesh pass does not cull). */
function plane(): number[] {
  const out: number[] = [];
  pushQuad(out, [0, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, -1]);
  return out;
}

export type MeshShape = {
  /** First vertex in `meshShapeVertices()`. */
  first: number;
  /** Vertices (3 per triangle). */
  count: number;
  /** Half extents of its local box: what the shadow bounds read (the plane is flat). */
  half: V3;
};

const spherePerRing = SPHERE_SEGMENTS * 3;
const SPHERE_COUNT = spherePerRing * 2 * (SPHERE_RINGS - 1);

export const MESH_SHAPES: Readonly<Record<MeshShapeId, MeshShape>> = {
  cube: { first: 0, count: 36, half: [0.5, 0.5, 0.5] },
  sphere: { first: 36, count: SPHERE_COUNT, half: [0.5, 0.5, 0.5] },
  plane: { first: 36 + SPHERE_COUNT, count: 6, half: [0.5, 0, 0.5] },
};
export const MESH_VERTEX_COUNT = 36 + SPHERE_COUNT + 6;

/** The shape a mesh `kind` draws as (an unknown kind: the cube). */
export const meshShapeOf = (kind: unknown): MeshShapeId =>
  kind === 'sphere' || kind === 'plane' ? kind : 'cube';

let table: Float32Array<ArrayBuffer> | null = null;

/** The vertices of every shape, in `MESH_SHAPE_IDS` order (built once; do not write to it). */
export function meshShapeVertices(): Float32Array<ArrayBuffer> {
  return (table ??= new Float32Array([...cube(), ...sphere(), ...plane()]));
}

/**
 * Line-list indices over a triangle-list of `vertexCount` vertices: the three edges of each
 * triangle (a, a+1), (a+1, a+2), (a+2, a). Vertex range [first, count] of the list = index range
 * [2 first, 2 count].
 */
export function triangleWireIndices(vertexCount: number): Uint16Array<ArrayBuffer> {
  const out = new Uint16Array(vertexCount * 2);
  let k = 0;
  for (let a = 0; a < vertexCount; a += 3)
    for (const [i, j] of [
      [0, 1],
      [1, 2],
      [2, 0],
    ] as const) {
      out[k++] = a + i;
      out[k++] = a + j;
    }
  return out;
}

/** Instances [first, first + count) of a shape-sorted instance buffer. */
export type MeshShapeRange = { shape: MeshShapeId; first: number; count: number };

/** One instanced draw per range; `capacity` = instances the buffer holds. Returns the draws. */
export function drawMeshShapes(
  rp: Pick<GPURenderPassEncoder, 'draw'>,
  ranges: readonly MeshShapeRange[],
  capacity = Infinity,
): number {
  let draws = 0;
  for (const r of ranges) {
    const n = Math.min(r.count, capacity - r.first);
    if (n <= 0) continue;
    const s = MESH_SHAPES[r.shape];
    rp.draw(s.count, n, s.first, r.first);
    draws++;
  }
  return draws;
}

/** `drawMeshShapes` as wires: the bound index buffer is `triangleWireIndices(MESH_VERTEX_COUNT)`. */
export function drawMeshShapeWires(
  rp: Pick<GPURenderPassEncoder, 'drawIndexed'>,
  ranges: readonly MeshShapeRange[],
  capacity = Infinity,
): void {
  for (const r of ranges) {
    const n = Math.min(r.count, capacity - r.first);
    if (n <= 0) continue;
    const s = MESH_SHAPES[r.shape];
    rp.drawIndexed(s.count * 2, n, s.first * 2, 0, r.first);
  }
}
