import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { perspectiveFov } from '../camera/conventions';
import { invert, lookAtCameraToWorld } from '../camera/mat4';
import type { SceneFrameCamera } from '../../host/scene-tab-stream';
import {
  createViewCamera,
  distanceToSegment,
  GIZMO,
  gizmoLayout,
  hitGizmo,
  projectPoint,
  WORLD_BASIS,
  type Basis,
  type V2,
  type V3,
  type ViewCamera,
} from '../../scene-view/gizmo-math';
import type { ToolHandle } from '../../scene-view/gizmo-view';
import { hitRing, ringDistance, ROTATE, rotateLayout } from '../../scene-view/rotate-math';
import { hitFree, hitRotate, withFreeSphere } from '../../scene-view/free-rotate-math';
import { hitScale, SCALE, scaleLayout } from '../../scene-view/scale-math';
import type { SceneViewGizmo } from '../../scene-view/scene-view-parts';
import { rgbaOf } from './editor-palette';
import { GIZMO_COMPOSITE_WGSL, GIZMO_SOLID_WGSL } from './shaders';
import {
  addBox,
  expandGizmoMesh,
  GIZMO_MESH,
  GIZMO_VERTEX_FLOATS,
  gizmoLineSegments,
  gizmoMeshOf,
  type GizmoMesh,
  type GizmoPart,
} from './gizmo-mesh';

const W = 800;
const H = 450;

function frameCam(eye: V3, target: V3 = [0, 0, 0]): SceneFrameCamera {
  const view = invert(lookAtCameraToWorld(eye, target));
  const proj = perspectiveFov(40, W / H, 0.05, 100);
  return { view: Array.from(view), proj: Array.from(proj), width: W, height: H };
}
const vcOf = (eye: V3, target: V3 = [0, 0, 0]): ViewCamera =>
  createViewCamera(frameCam(eye, target), W, H)!;

const gizmoOf = (p: Partial<SceneViewGizmo> = {}): SceneViewGizmo => ({
  target: 'e',
  tool: 'move',
  space: 'world',
  origin: [0.3, 0.2, -0.1],
  basis: WORLD_BASIS,
  hover: null,
  active: null,
  locked: null,
  ghost: false,
  box: true,
  ...p,
});

function moveMeshFor(vc: ViewCamera, g: SceneViewGizmo, basis: Basis = WORLD_BASIS) {
  const layout = gizmoLayout(vc, g.origin, basis)!;
  return { layout, mesh: gizmoMeshOf({ gizmo: g, layout, rotate: null }) };
}

/** Screen points of a part's triangle centroids. */
function centroids(vc: ViewCamera, p: GizmoPart): V2[] {
  const out: V2[] = [];
  for (let k = 0; k + 2 < p.tris.length; k += 3) {
    const [a, b, c] = [p.tris[k]!, p.tris[k + 1]!, p.tris[k + 2]!];
    const m: V3 = [0, 1, 2].map((i) => (a[i]! + b[i]! + c[i]!) / 3) as V3;
    const s = projectPoint(vc, m);
    if (s) out.push({ x: s.x, y: s.y });
  }
  return out;
}
/** Screen points of every vertex of a part. */
const vertices = (vc: ViewCamera, p: GizmoPart): V2[] =>
  p.tris.flatMap((w) => {
    const s = projectPoint(vc, w);
    return s ? [{ x: s.x, y: s.y }] : [];
  });

const partOf = (m: GizmoMesh, h: ToolHandle) => m.parts.filter((p) => p.handle === h);
const rgb = (c: readonly number[]) => c.slice(0, 3);

describe('SV02d gizmo mesh: the drawn handles agree with the editor hit-test', () => {
  const eyes: V3[] = [
    [4, 3, 5],
    [-3, 2.5, 4],
    [2, -1.5, -4],
    [40, 30, 50],
  ];

  it('move: every vertex of an arrow lies within the hit reach of its axis; the rest hits it', () => {
    for (const eye of eyes) {
      const vc = vcOf(eye);
      const { layout, mesh } = moveMeshFor(vc, gizmoOf());
      for (const ax of layout.axes) {
        const parts = partOf(mesh, ax.handle);
        expect(parts.length).toBe(ax.visible ? 1 : 0);
        if (!ax.visible) continue;
        const end = ax.end;
        for (const p of vertices(vc, parts[0]!))
          expect(distanceToSegment(p, layout.origin, end)).toBeLessThanOrEqual(GIZMO.hitPx);
        // a centroid hits the axis, unless a handle the hit-test checks first owns that pixel
        // (the screen circle on the origin, a plane square)
        const pts = centroids(vc, parts[0]!);
        let own = 0;
        for (const p of pts) {
          const h = hitGizmo(layout, p);
          if (h === ax.handle) own++;
          else expect(['screen', 'xy', 'yz', 'xz']).toContain(h);
        }
        // (a plane square in front of an axis that points away owns those pixels in the hit-test
        // too: what is drawn behind it is not grabbed there)
        expect(own).toBeGreaterThan(0);
      }
    }
  });

  it('move: the cone tip is the hit-tested axis end, constant screen size near and far', () => {
    for (const eye of [eyes[0]!, eyes[3]!]) {
      const vc = vcOf(eye);
      const { layout, mesh } = moveMeshFor(vc, gizmoOf());
      for (const ax of layout.axes) {
        const pts = vertices(vc, partOf(mesh, ax.handle)[0]!);
        // the farthest drawn point from the origin is the axis end
        const far = pts.reduce((b, p) =>
          Math.hypot(p.x - layout.origin.x, p.y - layout.origin.y) >
          Math.hypot(b.x - layout.origin.x, b.y - layout.origin.y)
            ? p
            : b,
        );
        expect(Math.hypot(far.x - ax.end.x, far.y - ax.end.y)).toBeLessThan(
          GIZMO_MESH.coneRadiusPx + 0.5,
        );
      }
    }
  });

  it('move: plane square fills hit their plane; the screen circle is the hit circle', () => {
    for (const eye of eyes) {
      const vc = vcOf(eye);
      const { layout, mesh } = moveMeshFor(vc, gizmoOf());
      for (const pl of layout.planes) {
        const fills = partOf(mesh, pl.handle).filter((p) => p.layer === 'fill');
        expect(fills.length).toBe(pl.visible ? 1 : 0);
        if (!pl.visible) continue;
        for (const p of centroids(vc, fills[0]!)) expect(hitGizmo(layout, p)).toBe(pl.handle);
      }
      const circle = mesh.lines.find((l) => l.handle === 'screen')!;
      for (const w of circle.points) {
        const s = projectPoint(vc, w)!;
        const d = Math.hypot(s.x - layout.origin.x, s.y - layout.origin.y);
        expect(Math.abs(d - GIZMO.screenPx)).toBeLessThan(0.3);
        // just inside the drawn circle is the screen handle
        const k = (d - 0.5) / d;
        const inside = {
          x: layout.origin.x + (s.x - layout.origin.x) * k,
          y: layout.origin.y + (s.y - layout.origin.y) * k,
        };
        expect(hitGizmo(layout, inside)).toBe('screen');
      }
    }
  });

  it('rotate: every tube vertex is within the hit reach of its ring; centroids hit that ring', () => {
    for (const eye of eyes) {
      const vc = vcOf(eye);
      const g = gizmoOf({ tool: 'rotate' });
      const rotate = rotateLayout(vc, g.origin, WORLD_BASIS)!;
      const mesh = gizmoMeshOf({ gizmo: g, layout: null, rotate });
      for (const ring of rotate.rings) {
        if (ring.handle === 'rv') {
          const line = mesh.lines.find((l) => l.handle === 'rv')!;
          for (const w of line.points) {
            const s = projectPoint(vc, w)!;
            expect(ringDistance(ring, s).d).toBeLessThan(0.5);
          }
          continue;
        }
        const tube = partOf(mesh, ring.handle);
        expect(tube.length).toBe(1);
        for (const p of vertices(vc, tube[0]!))
          expect(ringDistance(ring, p).d).toBeLessThanOrEqual(ROTATE.hitPx);
        const pts = centroids(vc, tube[0]!);
        expect(pts.length).toBeGreaterThan(0);
        const own = pts.filter((p) => hitRing(rotate, p) === ring.handle).length;
        expect(own / pts.length).toBeGreaterThan(0.9);
      }
    }
  });

  it('SV02i: the free-rotate disc covers the hit sphere: its outline projects onto it, centroids hit', () => {
    for (const eye of eyes) {
      const vc = vcOf(eye);
      const g = gizmoOf({ tool: 'rotate' });
      const rotate = withFreeSphere(vc, rotateLayout(vc, g.origin, WORLD_BASIS)!, g.origin);
      const mesh = gizmoMeshOf({ gizmo: g, layout: null, rotate });
      const disc = partOf(mesh, 'rf');
      expect(disc.length).toBe(1);
      expect(disc[0]!.layer).toBe('fill');
      const s = rotate.sphere!;
      s.world.forEach((w, k) => {
        const p = projectPoint(vc, w)!;
        expect(Math.hypot(p.x - s.outline[k]!.x, p.y - s.outline[k]!.y)).toBeLessThan(0.5);
      });
      const pts = centroids(vc, disc[0]!);
      expect(pts.every((p) => hitFree(s, p))).toBe(true);
      // hot when hovered; hidden while a ring drags
      const hot = gizmoMeshOf({ gizmo: { ...g, hover: 'rf' }, layout: null, rotate });
      expect(partOf(hot, 'rf')[0]!.color[3]).toBeGreaterThan(disc[0]!.color[3]);
      const ringDrag = gizmoMeshOf({ gizmo: { ...g, active: 'rx' }, layout: null, rotate });
      expect(partOf(ringDrag, 'rf')).toEqual([]);
      expect(hitRotate(rotate, s.origin)).toBe('rf');
    }
  });

  it('a handle seen end-on is not drawn (it is not hit either)', () => {
    const vc = vcOf([0, 6, 0.001]);
    const { layout, mesh } = moveMeshFor(vc, gizmoOf({ origin: [0, 0, 0] }));
    expect(layout.axes.find((a) => a.handle === 'y')!.visible).toBe(false);
    expect(partOf(mesh, 'y')).toEqual([]);
    expect(partOf(mesh, 'xy')).toEqual([]);
    expect(partOf(mesh, 'yz')).toEqual([]);
    expect(partOf(mesh, 'xz').length).toBeGreaterThan(0);
  });
});

function scaleMeshFor(vc: ViewCamera, g: SceneViewGizmo, basis: Basis = WORLD_BASIS) {
  const scale = scaleLayout(vc, g.origin, basis)!;
  return { scale, mesh: gizmoMeshOf({ gizmo: g, layout: null, rotate: null, scale }) };
}

describe('SV02g scale gizmo mesh: the drawn handles agree with the editor hit-test', () => {
  const eyes: V3[] = [
    [4, 3, 5],
    [-3, 2.5, 4],
    [2, -1.5, -4],
    [40, 30, 50],
  ];
  const c = Math.SQRT1_2;
  const local: Basis = [
    [c, 0, -c],
    [0, 1, 0],
    [c, 0, c],
  ];

  it('axes: every vertex is within the hit reach of the shaft or the tip; centroids hit the axis', () => {
    for (const eye of eyes)
      for (const basis of [WORLD_BASIS, local]) {
        const vc = vcOf(eye);
        const { scale, mesh } = scaleMeshFor(vc, gizmoOf({ tool: 'scale', basis }), basis);
        for (const ax of scale.axes) {
          const parts = partOf(mesh, ax.handle);
          expect(parts.length).toBe(ax.visible ? 1 : 0);
          if (!ax.visible) continue;
          for (const p of vertices(vc, parts[0]!)) {
            const shaft = distanceToSegment(p, scale.origin, ax.end);
            const tip = Math.hypot(p.x - ax.end.x, p.y - ax.end.y);
            expect(shaft <= SCALE.hitPx || tip <= SCALE.tipHitPx).toBe(true);
          }
          // a centroid hits the axis, unless the centre cube (checked first) owns that pixel
          let own = 0;
          for (const p of centroids(vc, parts[0]!)) {
            const h = hitScale(scale, p);
            if (h === ax.handle) own++;
            else expect(['su', 'sx', 'sy', 'sz']).toContain(h);
          }
          expect(own).toBeGreaterThan(0);
        }
      }
  });

  it('the cube tip is centred on the hit-tested axis end; constant screen size near and far', () => {
    for (const eye of [eyes[0]!, eyes[3]!]) {
      const vc = vcOf(eye);
      const { scale, mesh } = scaleMeshFor(vc, gizmoOf({ tool: 'scale' }));
      for (const ax of scale.axes) {
        const pts = vertices(vc, partOf(mesh, ax.handle)[0]!);
        // the farthest drawn point from the origin is a corner of the tip cube
        const far = pts.reduce((b, p) =>
          Math.hypot(p.x - scale.origin.x, p.y - scale.origin.y) >
          Math.hypot(b.x - scale.origin.x, b.y - scale.origin.y)
            ? p
            : b,
        );
        expect(Math.hypot(far.x - ax.end.x, far.y - ax.end.y)).toBeLessThanOrEqual(SCALE.tipHitPx);
      }
    }
  });

  it('the centre cube: every vertex within the centre hit radius, every centroid hits it', () => {
    for (const eye of eyes) {
      const vc = vcOf(eye);
      const { scale, mesh } = scaleMeshFor(vc, gizmoOf({ tool: 'scale', basis: local }), local);
      const centre = partOf(mesh, 'su');
      expect(centre.length).toBe(1);
      for (const p of vertices(vc, centre[0]!))
        expect(Math.hypot(p.x - scale.origin.x, p.y - scale.origin.y)).toBeLessThanOrEqual(
          SCALE.centerHitPx,
        );
      for (const p of centroids(vc, centre[0]!)) expect(hitScale(scale, p)).toBe('su');
    }
  });

  it('addBox: 12 outward-wound triangles, corners at the half extents', () => {
    const tris: V3[] = [];
    addBox(tris, [1, 2, 3], WORLD_BASIS, 0.5);
    expect(tris.length).toBe(36);
    for (let k = 0; k < 36; k += 3) {
      const [a, b, cc] = [tris[k]!, tris[k + 1]!, tris[k + 2]!];
      const u = [0, 1, 2].map((i) => b[i]! - a[i]!);
      const v = [0, 1, 2].map((i) => cc[i]! - a[i]!);
      const n = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ];
      const m = [0, 1, 2].map((i) => (a[i]! + b[i]! + cc[i]!) / 3 - [1, 2, 3][i]!);
      expect(n[0]! * m[0]! + n[1]! * m[1]! + n[2]! * m[2]!).toBeGreaterThan(0);
      for (const p of [a, b, cc])
        for (let i = 0; i < 3; i++) expect(Math.abs(p[i]! - [1, 2, 3][i]!)).toBeCloseTo(0.5, 12);
    }
  });
});

describe('SV02g scale gizmo mesh: colours and states', () => {
  const vc = vcOf([4, 3, 5]);

  it('X / Y / Z red / green / blue, the centre cube grey, hovered yellow', () => {
    const { mesh } = scaleMeshFor(vc, gizmoOf({ tool: 'scale' }));
    expect(rgb(partOf(mesh, 'sx')[0]!.color)).toEqual(rgb(rgbaOf('x')));
    expect(rgb(partOf(mesh, 'sy')[0]!.color)).toEqual(rgb(rgbaOf('y')));
    expect(rgb(partOf(mesh, 'sz')[0]!.color)).toEqual(rgb(rgbaOf('z')));
    expect(rgb(partOf(mesh, 'su')[0]!.color)).toEqual(rgb(rgbaOf('screen')));
    expect(mesh.lines).toEqual([]);
    expect(mesh.parts.every((p) => p.layer === 'solid')).toBe(true);
    const hov = scaleMeshFor(vc, gizmoOf({ tool: 'scale', hover: 'sy' })).mesh;
    expect(rgb(partOf(hov, 'sy')[0]!.color)).toEqual(rgb(rgbaOf('active')));
    expect(rgb(partOf(hov, 'sx')[0]!.color)).toEqual(rgb(rgbaOf('x')));
    const hu = scaleMeshFor(vc, gizmoOf({ tool: 'scale', hover: 'su' })).mesh;
    expect(rgb(partOf(hu, 'su')[0]!.color)).toEqual(rgb(rgbaOf('active')));
  });

  it('an axis drag hides the other axes (centre kept); a centre drag keeps every handle', () => {
    const ax = scaleMeshFor(vc, gizmoOf({ tool: 'scale', hover: 'sy', active: 'sx' })).mesh;
    expect(new Set(ax.parts.map((p) => p.handle))).toEqual(new Set(['sx', 'su']));
    expect(rgb(partOf(ax, 'sx')[0]!.color)).toEqual(rgb(rgbaOf('active')));
    const u = scaleMeshFor(vc, gizmoOf({ tool: 'scale', active: 'su' })).mesh;
    expect(new Set(u.parts.map((p) => p.handle))).toEqual(new Set(['sx', 'sy', 'sz', 'su']));
    expect(rgb(partOf(u, 'su')[0]!.color)).toEqual(rgb(rgbaOf('active')));
  });

  it('a Live lock greys every handle; no scale layout = nothing', () => {
    const { mesh } = scaleMeshFor(
      vc,
      gizmoOf({ tool: 'scale', locked: 'Live: Shot', hover: 'sx' }),
    );
    for (const p of mesh.parts) expect(rgb(p.color)).toEqual(rgb(rgbaOf('locked')));
    const layout = gizmoLayout(vc, [0, 0, 0], WORLD_BASIS);
    expect(gizmoMeshOf({ gizmo: gizmoOf({ tool: 'scale' }), layout, rotate: null }).parts).toEqual(
      [],
    );
  });

  it('an axis seen end-on is not drawn', () => {
    const v = vcOf([0, 6, 0.001]);
    const { scale, mesh } = scaleMeshFor(v, gizmoOf({ tool: 'scale', origin: [0, 0, 0] }));
    expect(scale.axes.find((a) => a.handle === 'sy')!.visible).toBe(false);
    expect(partOf(mesh, 'sy')).toEqual([]);
    expect(partOf(mesh, 'sx').length).toBe(1);
  });
});

describe('SV02d gizmo mesh: colours and states', () => {
  const vc = vcOf([4, 3, 5]);

  it('X / Y / Z red / green / blue; plane edges in their two axes; screen circle light grey', () => {
    const { mesh } = moveMeshFor(vc, gizmoOf());
    expect(rgb(partOf(mesh, 'x')[0]!.color)).toEqual(rgb(rgbaOf('x')));
    expect(rgb(partOf(mesh, 'y')[0]!.color)).toEqual(rgb(rgbaOf('y')));
    expect(rgb(partOf(mesh, 'z')[0]!.color)).toEqual(rgb(rgbaOf('z')));
    const xz = mesh.lines.filter((l) => l.handle === 'xz').map((l) => rgb(l.color));
    expect(xz).toEqual([rgb(rgbaOf('x')), rgb(rgbaOf('z'))]);
    const fill = partOf(mesh, 'xz').find((p) => p.layer === 'fill')!;
    expect(fill.color[3]).toBe(GIZMO_MESH.fill);
    expect(rgb(mesh.lines.find((l) => l.handle === 'screen')!.color)).toEqual(
      rgb(rgbaOf('screen')),
    );
  });

  it('the hovered handle is yellow; while one is dragged the others are hidden', () => {
    const hov = moveMeshFor(vc, gizmoOf({ hover: 'y' })).mesh;
    expect(rgb(partOf(hov, 'y')[0]!.color)).toEqual(rgb(rgbaOf('active')));
    expect(rgb(partOf(hov, 'x')[0]!.color)).toEqual(rgb(rgbaOf('x')));
    const drag = moveMeshFor(vc, gizmoOf({ hover: 'y', active: 'x' })).mesh;
    const handles = new Set(drag.parts.map((p) => p.handle));
    expect(handles).toEqual(new Set(['x', null]));
    expect(rgb(partOf(drag, 'x')[0]!.color)).toEqual(rgb(rgbaOf('active')));
    // a plane drag keeps its two axes
    const plane = moveMeshFor(vc, gizmoOf({ active: 'xz' })).mesh;
    expect(new Set(plane.parts.map((p) => p.handle))).toEqual(new Set(['xz', 'x', 'z', null]));
    // rotate: only the dragged ring
    const g = gizmoOf({ tool: 'rotate', active: 'ry' });
    const rot = gizmoMeshOf({
      gizmo: g,
      layout: null,
      rotate: rotateLayout(vc, g.origin, WORLD_BASIS),
    });
    expect(new Set(rot.parts.map((p) => p.handle))).toEqual(new Set(['ry', null]));
    expect(rot.lines).toEqual([]);
    expect(rgb(partOf(rot, 'ry')[0]!.color)).toEqual(rgb(rgbaOf('active')));
  });

  it('a Live lock greys every handle', () => {
    const { mesh } = moveMeshFor(vc, gizmoOf({ locked: 'Live: Shot drives the camera' }));
    for (const p of mesh.parts.filter((x) => x.handle !== null && x.layer === 'solid'))
      expect(rgb(p.color)).toEqual(rgb(rgbaOf('locked')));
    for (const l of mesh.lines) expect(rgb(l.color)).toEqual(rgb(rgbaOf('locked')));
    const g = gizmoOf({ tool: 'rotate', locked: 'x' });
    const rot = gizmoMeshOf({
      gizmo: g,
      layout: null,
      rotate: rotateLayout(vc, g.origin, WORLD_BASIS),
    });
    for (const p of rot.parts.filter((x) => x.handle !== null))
      expect(rgb(p.color)).toEqual(rgb(rgbaOf('locked')));
  });

  it('no target / no layout for the tool: nothing', () => {
    expect(gizmoMeshOf({ gizmo: null, layout: null, rotate: null }).parts).toEqual([]);
    const layout = gizmoLayout(vc, [0, 0, 0], WORLD_BASIS);
    expect(gizmoMeshOf({ gizmo: gizmoOf({ tool: 'rotate' }), layout, rotate: null }).parts).toEqual(
      [],
    );
  });
});

describe('SV02d gizmo mesh: GPU data', () => {
  const vc = vcOf([4, 3, 5]);
  const { mesh } = moveMeshFor(vc, gizmoOf());

  it('clip positions = viewProj x world, solids first then the translucent fills', () => {
    const e = expandGizmoMesh(mesh, vc.viewProj);
    const solids = mesh.parts.filter((p) => p.layer === 'solid');
    const fills = mesh.parts.filter((p) => p.layer === 'fill');
    expect(e.solid).toBe(solids.reduce((s, p) => s + p.tris.length, 0));
    expect(e.fill).toBe(fills.reduce((s, p) => s + p.tris.length, 0));
    expect(e.fill).toBeGreaterThan(0);
    // the first vertex: the first solid's first point, its colour
    const w = solids[0]!.tris[0]!;
    const s = projectPoint(vc, w)!;
    const d = e.data;
    const sx = ((d[0]! / d[3]! + 1) / 2) * W;
    const sy = ((1 - d[1]! / d[3]!) / 2) * H;
    expect(sx).toBeCloseTo(s.x, 3);
    expect(sy).toBeCloseTo(s.y, 3);
    expect(Array.from(d.slice(4, 8))).toEqual(solids[0]!.color.map((c) => Math.fround(c)));
    // the first fill vertex sits right after the solids, with its opacity
    const f = e.solid * GIZMO_VERTEX_FLOATS;
    expect(d[f + 7]).toBeCloseTo(GIZMO_MESH.fill, 6);
  });

  it('thin lines: always on top, every dark outline before the colours', () => {
    const segs = gizmoLineSegments(mesh);
    expect(segs.length).toBeGreaterThan(0);
    expect(segs.every((s) => !s.depthTest)).toBe(true);
    const half = segs.length / 2;
    for (let k = 0; k < half; k++) {
      expect(rgb(segs[k]!.color)).toEqual(rgb(rgbaOf('outline')));
      expect(segs[k]!.widthPx).toBeCloseTo(segs[k + half]!.widthPx! + GIZMO_MESH.outlinePx, 9);
    }
  });
});

describe('SV02d gizmo shaders', () => {
  it('validate with naga; unlit and display-referred (no linearisation)', () => {
    for (const code of [GIZMO_SOLID_WGSL, GIZMO_COMPOSITE_WGSL]) {
      const r = loadShaderCompiler().validateWgsl(code);
      expect(r.ok, r.message ?? '').toBe(true);
      expect(code).not.toContain('srgbToLinear');
    }
  });
});
