// M1a: the vertex table of the mesh shapes: ranges, winding, normals, uv, wire indices, draws.
import { describe, expect, it } from 'vitest';
import {
  drawMeshShapes,
  drawMeshShapeWires,
  MESH_SHAPE_IDS,
  MESH_SHAPES,
  MESH_VERTEX_COUNT,
  MESH_VERTEX_FLOATS,
  meshShapeOf,
  meshShapeVertices,
  triangleWireIndices,
  type MeshShapeId,
} from './mesh-shapes';

const V = meshShapeVertices();
const vertex = (i: number) => {
  const v = Array.from(V.subarray(i * MESH_VERTEX_FLOATS, (i + 1) * MESH_VERTEX_FLOATS));
  return { p: v.slice(0, 3), n: v.slice(3, 6), uv: v.slice(6, 8) };
};
const triangles = (id: MeshShapeId) => {
  const s = MESH_SHAPES[id];
  return Array.from({ length: s.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => vertex(s.first + t * 3 + k)),
  );
};
const cross = (a: number[], b: number[]) => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]!);

describe('mesh shapes (M1a)', () => {
  it('the ranges are contiguous, in draw order, and cover the table', () => {
    let at = 0;
    for (const id of MESH_SHAPE_IDS) {
      expect(MESH_SHAPES[id].first).toBe(at);
      expect(MESH_SHAPES[id].count % 3).toBe(0);
      at += MESH_SHAPES[id].count;
    }
    expect(at).toBe(MESH_VERTEX_COUNT);
    expect(V.length).toBe(at * MESH_VERTEX_FLOATS);
    expect(MESH_VERTEX_COUNT).toBeLessThan(65536); // the wire indices are uint16
  });

  it.each([...MESH_SHAPE_IDS])(
    '%s: triangles with area, wound along their unit normals, inside the unit cube',
    (id) => {
      for (const t of triangles(id)) {
        const face = cross(sub(t[1]!.p, t[0]!.p), sub(t[2]!.p, t[0]!.p));
        expect(Math.hypot(...face)).toBeGreaterThan(1e-5);
        for (const { p, n, uv } of t) {
          expect(dot(face, n)).toBeGreaterThan(0);
          expect(Math.hypot(...n)).toBeCloseTo(1, 5);
          p.forEach((x, k) =>
            expect(Math.abs(x)).toBeLessThanOrEqual(MESH_SHAPES[id].half[k]! + 1e-7),
          );
          for (const x of uv) expect(x >= 0 && x <= 1).toBe(true);
        }
      }
    },
  );

  it('the sphere is closed (every edge is shared by two triangles) and has smooth normals', () => {
    const key = (p: number[]) => p.map((x) => x.toFixed(6).replace('-0.000000', '0.000000')).join();
    const edges = new Map<string, number>();
    for (const t of triangles('sphere')) {
      for (let k = 0; k < 3; k++) {
        const e = `${key(t[k]!.p)}|${key(t[(k + 1) % 3]!.p)}`;
        edges.set(e, (edges.get(e) ?? 0) + 1);
        expect(dot(t[k]!.p, t[k]!.n)).toBeCloseTo(0.5, 5); // radius 0.5 along the normal
      }
    }
    for (const [e, n] of edges) {
      expect(n).toBe(1);
      expect(edges.has(e.split('|').reverse().join('|'))).toBe(true);
    }
  });

  it('the plane lies at y = 0 facing +Y', () => {
    for (const t of triangles('plane'))
      for (const { p, n } of t) {
        expect(Math.abs(p[1]!)).toBe(0);
        expect(n).toEqual([0, 1, 0]);
        expect([Math.abs(p[0]!), Math.abs(p[2]!)]).toEqual([0.5, 0.5]);
      }
  });

  it('an unknown kind draws as the cube', () => {
    expect(['cube', 'sphere', 'plane', 'torus', undefined].map(meshShapeOf)).toEqual([
      'cube',
      'sphere',
      'plane',
      'cube',
      'cube',
    ]);
  });

  it('wire indices: every triangle edge (3 per triangle)', () => {
    expect(Array.from(triangleWireIndices(6))).toEqual([0, 1, 1, 2, 2, 0, 3, 4, 4, 5, 5, 3]);
  });

  it('draws one range per shape with its first vertex and first instance, within the capacity', () => {
    const calls: number[][] = [];
    const rp = {
      draw: (...a: number[]) => void calls.push(a),
      drawIndexed: (...a: number[]) => void calls.push(a),
    };
    const ranges = [
      { shape: 'cube', first: 0, count: 2 },
      { shape: 'plane', first: 2, count: 3 },
    ] as const;
    const { first, count } = MESH_SHAPES.plane;
    expect(drawMeshShapes(rp, ranges)).toBe(2);
    expect(calls.splice(0)).toEqual([
      [36, 2, 0, 0],
      [count, 3, first, 2],
    ]);
    expect(drawMeshShapes(rp, ranges, 2)).toBe(1);
    expect(calls.splice(0)).toEqual([[36, 2, 0, 0]]);
    drawMeshShapeWires(rp, ranges, 4);
    expect(calls).toEqual([
      [72, 2, 0, 0, 0],
      [count * 2, 2, first * 2, 0, 2],
    ]);
  });
});
