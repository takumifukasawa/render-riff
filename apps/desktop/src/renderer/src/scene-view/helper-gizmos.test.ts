// G401: light / camera helpers as world segments: direction arrow (directional / spot, constant
// screen length), point range sphere and spot cone only while selected, camera frustum corners
// from the projection, near-plane clipping of segments.
import { describe, expect, it } from 'vitest';
import { composeTRS, rotationFromZ, type Entity } from '@render-riff/scene';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import {
  createViewCamera,
  length,
  projectPoint,
  sub,
  translationOf,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import {
  displayFarDepth,
  forwardOf,
  FRUSTUM_CAP,
  frustumHelpers,
  frustumLines,
  ghostFrustumHelpers,
  HELPER,
  HELPER_FILL_ALPHA,
  lightHelpers,
  pointRange,
  POINT_RANGE_IRRADIANCE,
  projectPolygon,
  projectSegment,
  viewEye,
} from './helper-gizmos';

const W = 800;
const H = 450;
const vcOf = (eye: V3, target: V3 = [0, 0, 0]): ViewCamera =>
  createViewCamera(
    {
      view: Array.from(invert(lookAtCameraToWorld(eye, target))),
      proj: Array.from(perspectiveFov(40, W / H, 0.05, 100)),
      width: W,
      height: H,
    },
    W,
    H,
  )!;
const light = (sub: string, data: Record<string, unknown>): Entity => ({
  id: 'l',
  name: 'l',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'light', sub, data: { color: [1, 1, 1], ...data } },
  components: {},
});

describe('light helpers (G401)', () => {
  const vc = vcOf([6, 2, 6]);
  // aimed down: +Z up, shines along -Z
  const world = composeTRS([0, 3, 0], rotationFromZ([0, 1, 0]), [1, 1, 1]);

  it('directional: one arrow along local -Z, constant screen length; no extras when selected', () => {
    const e = light('directional', { intensity: 3 });
    const l = lightHelpers(e, world, false, vc);
    expect(l).toHaveLength(1);
    expect(l[0]!.arrow).toBe(true);
    const d = sub(l[0]!.b, l[0]!.a);
    expect(d[0]).toBeCloseTo(0, 6);
    expect(d[1]).toBeLessThan(0);
    const a = projectPoint(vc, l[0]!.a)!;
    const b = projectPoint(vc, l[0]!.b)!;
    // about the constant screen length (foreshortened / perspective-stretched a little)
    const px = Math.hypot(b.x - a.x, b.y - a.y);
    expect(px).toBeGreaterThan(HELPER.arrowPx * 0.3);
    expect(px).toBeLessThan(HELPER.arrowPx * 1.2);
    expect(lightHelpers(e, world, true, vc)).toHaveLength(1);
  });

  it('point: no arrow; selected = 3 great circles at the irradiance radius', () => {
    const e = light('point', { intensity: 5 });
    expect(lightHelpers(e, world, false, vc)).toEqual([]);
    const l = lightHelpers(e, world, true, vc);
    expect(l).toHaveLength(3 * HELPER.circleSegments);
    const r = Math.sqrt(5 / POINT_RANGE_IRRADIANCE);
    for (const s of l) expect(length(sub(s.a, [0, 3, 0]))).toBeCloseTo(r, 6);
    // G402: no range = a dashed hint
    expect(l.every((s) => s.dashed)).toBe(true);
    expect(pointRange({ param: 'x.y' })).toBe(2);
  });

  it('point with a range (G402): solid sphere of exactly `range`, whatever the intensity', () => {
    const l = lightHelpers(light('point', { intensity: 5, range: 7 }), world, true, vc);
    expect(l).toHaveLength(3 * HELPER.circleSegments);
    for (const s of l) {
      expect(length(sub(s.a, [0, 3, 0]))).toBeCloseTo(7, 6);
      expect(s.dashed).toBeFalsy();
    }
    const zero = lightHelpers(light('point', { intensity: 5, range: 0 }), world, true, vc);
    expect(zero.every((s) => s.dashed)).toBe(true);
  });

  it('spot selected: outer cone solid, inner cone dashed, rim at the range', () => {
    const e = light('spot', { intensity: 10, range: 4, innerAngle: 0.3, outerAngle: 0.6 });
    const l = lightHelpers(e, world, true, vc);
    const solid = l.filter((s) => !s.dashed && !s.arrow);
    const dashed = l.filter((s) => s.dashed);
    expect(solid).toHaveLength(HELPER.circleSegments + 4);
    expect(dashed).toHaveLength(HELPER.circleSegments + 4);
    // the rim: every rim point at slant distance = range from the apex, at the outer angle
    const apex: V3 = [0, 3, 0];
    for (const s of solid.slice(0, HELPER.circleSegments)) {
      const v = sub(s.a, apex);
      expect(length(v)).toBeCloseTo(4, 6);
      expect(Math.acos(-v[1] / length(v))).toBeCloseTo(0.6, 6);
    }
    for (const s of dashed.slice(0, HELPER.circleSegments)) {
      const v = sub(s.a, apex);
      expect(Math.acos(-v[1] / length(v))).toBeCloseTo(0.3, 6);
    }
    // not selected: the arrow only
    expect(lightHelpers(e, world, false, vc)).toHaveLength(1);
  });

  it('forward = -Z column', () => {
    expect(forwardOf(world)!.map((v) => +v.toFixed(6) + 0)).toEqual([0, -1, 0]);
  });
});

describe('camera frustum (G401)', () => {
  it('near / far rectangles from the projection, in world space; live style', () => {
    const c2w = lookAtCameraToWorld([0, 0, 5], [0, 0, 0]);
    const proj = perspectiveFov(60, 2, 0.5, 10);
    const l = frustumLines(c2w, proj, true);
    expect(l).toHaveLength(14);
    expect(l.every((s) => s.style === 'cameraLive')).toBe(true);
    // first near edge: bottom (-1, -1) -> (1, -1) at z = 5 - 0.5
    const halfH = 0.5 * Math.tan(Math.PI / 6);
    expect(l[0]!.a[2]).toBeCloseTo(4.5, 6);
    expect(l[0]!.a[1]).toBeCloseTo(-halfH, 6);
    expect(l[0]!.a[0]).toBeCloseTo(-2 * halfH, 6);
    expect(l[1]!.a[2]).toBeCloseTo(-5, 5); // far at 10
    expect(frustumLines(c2w, proj, false)[0]!.style).toBe('camera');
    expect(translationOf(c2w)).toEqual([0, 0, 5]);
  });
});

describe('Main Camera frustum (G402)', () => {
  const c2w = lookAtCameraToWorld([0, 0, 5], [0, 0, 0]);
  const proj = perspectiveFov(60, 2, 0.5, 100);
  const l = frustumLines(c2w, proj, false, true);

  it('own style; near rectangle solid at the near plane, far rectangle dashed at the far plane', () => {
    expect(l).toHaveLength(14);
    expect(l.every((s) => s.style === 'cameraMain')).toBe(true);
    const near = [0, 3, 6, 9].map((i) => l[i]!.a); // first line of each (n_i, f_i, edge_i) triple
    for (const a of near) expect(a[2]).toBeCloseTo(5 - 0.5, 5);
    const far = [1, 4, 7, 10].map((i) => l[i]!);
    for (const s of far) {
      expect(s.dashed).toBe(true);
      expect(s.a[2]).toBeCloseTo(5 - 100, 3);
    }
    // near corners: half height = near * tan(fov / 2); far = 100 * tan(fov / 2) (aspect 2)
    const th = Math.tan(Math.PI / 6);
    expect(Math.abs(l[0]!.a[1])).toBeCloseTo(0.5 * th, 6);
    expect(Math.abs(l[1]!.a[1])).toBeCloseTo(100 * th, 3);
    expect(Math.abs(l[1]!.a[0])).toBeCloseTo(100 * th * 2, 3);
    // the near rectangle and the 4 edges are not dashed
    expect(l.filter((s) => s.dashed)).toHaveLength(4);
  });

  it('a live / plain camera is unchanged by the new argument', () => {
    expect(frustumLines(c2w, proj, true).every((s) => s.style === 'cameraLive' && !s.dashed)).toBe(
      true,
    );
  });
});

describe('far side capped for display (SV02h)', () => {
  it('displayFarDepth: the real far when it is within the cap', () => {
    expect(displayFarDepth(0.5, 10, 20)).toBe(10);
    expect(displayFarDepth(0.5, 100, null)).toBe(100);
    expect(displayFarDepth(0.5, 100, Number.NaN)).toBe(100);
  });
  it('displayFarDepth: capped at viewMul x the view distance, never closer than nearMul x near', () => {
    expect(displayFarDepth(0.5, 1000, 10)).toBeCloseTo(FRUSTUM_CAP.viewMul * 10, 9);
    expect(displayFarDepth(0.5, 1000, 0)).toBeCloseTo(FRUSTUM_CAP.nearMul * 0.5, 9);
    // the cap never pushes past the real far, never in front of the near plane
    expect(displayFarDepth(0.5, 1, 0)).toBe(1);
    expect(displayFarDepth(2, 1000, 0)).toBeGreaterThan(2);
  });

  const c2w = lookAtCameraToWorld([0, 0, 5], [0, 0, 0]);
  const proj = perspectiveFov(60, 2, 0.5, 1000);
  it('a far eye: the real far plane; a near eye: the far rectangle at the capped depth', () => {
    const real = frustumHelpers(c2w, proj, 'camera', { eye: [0, 0, 5000] });
    expect(real.farDepth).toBeCloseTo(1000, 3);
    expect(real.capped).toBe(false);
    const eye: V3 = [0, 4, 5]; // 4 m from the camera
    const h = frustumHelpers(c2w, proj, 'camera', { eye });
    expect(h.capped).toBe(true);
    expect(h.farDepth).toBeCloseTo(FRUSTUM_CAP.viewMul * 4, 6);
    const far = [1, 4, 7, 10].map((i) => h.lines[i]!);
    for (const s of far) expect(s.a[2]).toBeCloseTo(5 - h.farDepth, 5);
    // the near rectangle is the real one; the capped far corners stay on the real edges
    const near = [0, 3, 6, 9].map((i) => h.lines[i]!.a);
    for (const a of near) expect(a[2]).toBeCloseTo(4.5, 6);
    const th = Math.tan(Math.PI / 6);
    expect(Math.abs(h.lines[1]!.a[1])).toBeCloseTo(h.farDepth * th, 5);
    expect(Math.abs(h.lines[1]!.a[0])).toBeCloseTo(h.farDepth * th * 2, 5);
    // frustumLines with the same eye gives the same lines
    expect(frustumLines(c2w, proj, false, false, eye)).toEqual(h.lines);
  });
  it('the near and far rectangles get a faint fill in the frustum style', () => {
    const h = frustumHelpers(c2w, proj, 'cameraLive', { eye: [0, 4, 5] });
    expect(h.fills).toHaveLength(2);
    expect(h.fills.every((f) => f.style === 'cameraLive' && f.points.length === 4)).toBe(true);
    expect(h.fills[0]!.points[0]![2]).toBeCloseTo(4.5, 6);
    expect(h.fills[1]!.points[0]![2]).toBeCloseTo(5 - h.farDepth, 5);
    expect(HELPER_FILL_ALPHA).toBeGreaterThan(0);
    expect(HELPER_FILL_ALPHA).toBeLessThan(0.25);
  });
  it('ghost frustums follow the same rule (all dashed, ghost fills)', () => {
    const g = ghostFrustumHelpers(c2w, proj, [0, 4, 5]);
    expect(g.lines.every((l) => l.style === 'ghost' && l.dashed)).toBe(true);
    expect(g.fills.map((f) => f.style)).toEqual(['ghost', 'ghost']);
    expect(g.lines[1]!.a[2]).toBeCloseTo(5 - FRUSTUM_CAP.viewMul * 4, 5);
  });
  it('the Main Camera keeps its dashed far side when capped', () => {
    const l = frustumLines(c2w, proj, false, true, [0, 4, 5]);
    expect(l.filter((s) => s.dashed)).toHaveLength(4);
    expect([1, 4, 7, 10].every((i) => l[i]!.dashed)).toBe(true);
  });
  it('viewEye: the Scene view camera position', () => {
    const e = viewEye(vcOf([1, 2, 7]))!;
    expect(e[0]).toBeCloseTo(1, 4);
    expect(e[1]).toBeCloseTo(2, 4);
    expect(e[2]).toBeCloseTo(7, 4);
  });
});

describe('projectPolygon (SV02h)', () => {
  const vc = vcOf([0, 0, 5]);
  it('in front: every corner as projectPoint', () => {
    const q: V3[] = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ];
    const s = projectPolygon(vc, q)!;
    expect(s).toHaveLength(4);
    const p = projectPoint(vc, [1, 1, 0])!;
    expect(s[2]!.x).toBeCloseTo(p.x, 6);
    expect(s[2]!.y).toBeCloseTo(p.y, 6);
  });
  it('crossing the eye plane: clipped (finite points); wholly behind: null', () => {
    const q: V3[] = [
      [-1, -1, 0],
      [1, -1, 0],
      [1, -1, 10],
      [-1, -1, 10],
    ];
    const s = projectPolygon(vc, q)!;
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(s.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    expect(
      projectPolygon(vc, [
        [0, 0, 6],
        [1, 0, 6],
        [1, 1, 8],
      ]),
    ).toBeNull();
  });
});

describe('projectSegment (G401)', () => {
  const vc = vcOf([0, 0, 5]);
  it('in front: both ends as projectPoint', () => {
    const s = projectSegment(vc, [0, 0, 0], [1, 0, 0])!;
    const p = projectPoint(vc, [1, 0, 0])!;
    expect(s[1].x).toBeCloseTo(p.x, 6);
    expect(s[1].y).toBeCloseTo(p.y, 6);
  });
  it('crossing the eye plane: clipped (finite); wholly behind: null', () => {
    const s = projectSegment(vc, [0, -1, 0], [0, -1, 10])!;
    expect(s).not.toBeNull();
    expect(Number.isFinite(s[1].x) && Number.isFinite(s[1].y)).toBe(true);
    expect(projectSegment(vc, [0, 0, 6], [1, 0, 8])).toBeNull();
  });
});
