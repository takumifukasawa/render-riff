// V401: editor-only helpers (axes, capture frustum, helper grid) are their own pass in queue
// `hud` (after encode), scene view only; the in-scene overlay pass keeps content (grid entities,
// depth test points).
import { describe, expect, it, vi } from 'vitest';
import { rgbaOf } from './editor-palette';
import {
  createHelperPass,
  HELPER_DASH,
  HELPER_PASS,
  HELPER_WIDTH,
  helperFrameSegments,
  helperSegments,
  helperVertexColors,
  sceneViewLineSegment,
} from './helper-pass';
import { LINE_DEFAULT_WIDTH_PX, type LineSegment } from './line-renderer';
import { buildOverlayLines } from './overlay-pass';
import { AA_LINES_WGSL, LINES_WGSL } from './shaders';
import { HOST_QUEUES } from '../../host/host-graph';
import { addGraphPass, createRenderGraph, planGraphView } from '@render-riff/render-graph';
import type { SceneViewLine } from '../../scene-view/scene-view-parts';
import { gizmoLayout, WORLD_BASIS, createViewCamera } from '../../scene-view/gizmo-math';
import { gizmoMeshOf } from './gizmo-mesh';

// SV02R: the icon atlas is rasterised on a canvas (none under the unit tests): a stand-in source
vi.mock('./icon-billboard', async (orig) => ({
  ...(await orig<typeof import('./icon-billboard')>()),
  rasterizeIconAtlas: () => ({}),
}));

const K = { fx: 500, fy: 500, cx: 320, cy: 240, referenceWidth: 640, referenceHeight: 480 };
const POSE = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.2, 0, 1]);
// G403: the colours come from the shared palette module (editor-palette.test.ts checks the values)
const AXIS_X: readonly number[] = rgbaOf('x');
const AXIS_Z: readonly number[] = rgbaOf('z');
const FRUSTUM: readonly number[] = rgbaOf('capture');

function hasColor(lines: Float32Array | readonly LineSegment[], rgba: readonly number[]): boolean {
  const cols =
    lines instanceof Float32Array ? helperVertexColors(lines) : lines.map((l) => [...l.color]);
  return cols.some((c) => c.every((v, i) => Math.abs(v - rgba[i]!) < 1e-6));
}

describe('editor-only helpers (V401)', () => {
  it('helper lines: grid + world axes always, the frustum with a capture', () => {
    const none = helperSegments({ gizmos: true, capture: false, pose: POSE, intrinsics: K });
    expect(none.length).toBeGreaterThan(0);
    expect(hasColor(none, AXIS_X)).toBe(true);
    expect(hasColor(none, AXIS_Z)).toBe(true);
    expect(hasColor(none, FRUSTUM)).toBe(false);
    // SV02b: all drawn by the line renderer, depth-tested, at their widths (CSS px)
    expect(none.every((l) => l.depthTest)).toBe(true);
    const axis = none.find((l) => l.color.every((v, i) => Math.abs(v - AXIS_X[i]!) < 1e-6))!;
    expect(axis.widthPx).toBe(HELPER_WIDTH.axes);
    expect(new Set(none.map((l) => l.widthPx))).toEqual(
      new Set([HELPER_WIDTH.gridMinor, HELPER_WIDTH.gridMajor, HELPER_WIDTH.axes]),
    );
    const withCap = helperSegments({ gizmos: true, capture: true, pose: POSE, intrinsics: K });
    expect(hasColor(withCap, FRUSTUM)).toBe(true);
    // no capture frame yet: no frustum even when the source is on
    const noPose = helperSegments({ gizmos: true, capture: true, pose: null, intrinsics: null });
    expect(hasColor(noPose, FRUSTUM)).toBe(false);
  });

  it('Gizmos off draws nothing (the editor helpers neither)', () => {
    const off = helperSegments({ gizmos: false, capture: true, pose: POSE, intrinsics: K });
    expect(off.length).toBe(0);
    const line: SceneViewLine = {
      a: [0, 0, 0],
      b: [1, 0, 0],
      color: 'camera',
      dashed: false,
      arrow: false,
      depth: 'test',
    };
    const own = { gizmos: false, capture: false, pose: null, intrinsics: null };
    expect(helperFrameSegments(own, [line])).toEqual([]);
    expect(helperFrameSegments({ ...own, gizmos: true }, [line]).at(-1)).toEqual(
      sceneViewLineSegment(line),
    );
  });

  it('SV02b: an editor helper keeps its colour, dash, arrow and depth mode', () => {
    const base: SceneViewLine = {
      a: [0, 0, 0],
      b: [0, 1, 0],
      color: 'camera',
      dashed: true,
      arrow: false,
      depth: 'test',
    };
    const g = sceneViewLineSegment(base);
    expect(g.color).toEqual([...rgbaOf('camera').slice(0, 3), 1]);
    expect(g.dash).toEqual(HELPER_DASH);
    expect(g.depthTest).toBe(true);
    expect(g.widthPx).toBe(HELPER_WIDTH.helper);
    expect(HELPER_WIDTH.helper).toBe(LINE_DEFAULT_WIDTH_PX);
    const sel = sceneViewLineSegment({
      ...base,
      color: 'lightSelected',
      dashed: false,
      arrow: true,
      depth: 'always',
    });
    expect(sel.color).toEqual(rgbaOf('selection'));
    expect(sel.dash).toBeNull();
    expect(sel.arrow).toBe(true);
    expect(sel.depthTest).toBe(false);
    expect(sel.widthPx).toBe(HELPER_WIDTH.strong);
  });

  it('the in-scene overlay (game view too) has no axes and no frustum, only grid entities', () => {
    const none = buildOverlayLines(undefined);
    expect(none.length).toBe(0);
    const grid = buildOverlayLines([
      new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    ]);
    expect(grid.length).toBeGreaterThan(0);
    expect(hasColor(new Float32Array(grid), AXIS_X)).toBe(false);
    expect(hasColor(new Float32Array(grid), FRUSTUM)).toBe(false);
  });

  it('the helper pass is in queue hud (after encode), scene view only', () => {
    const p = createHelperPass({
      views: ['scene'],
      gizmos: () => true,
      capture: () => true,
      intrinsics: () => K,
    });
    expect(p.name).toBe(HELPER_PASS);
    expect(p.queue).toBe('hud');
    expect(p.views).toEqual(['scene']);
    expect(HOST_QUEUES.indexOf('hud')).toBeGreaterThan(HOST_QUEUES.indexOf('encode'));
    expect(p.reads).toContain('depth');
    expect(p.writes).toEqual(['encoded']);
  });

  it('only the Scene view plans it (never the game view = Game view tab / output)', () => {
    const g = createRenderGraph();
    addGraphPass(
      g,
      createHelperPass({
        views: ['scene'],
        gizmos: () => true,
        capture: () => false,
        intrinsics: () => null,
      }) as never,
    );
    const names = (view: string) =>
      planGraphView(g, { name: view, queues: HOST_QUEUES }).map((p) => p.name);
    expect(names('scene')).toEqual([HELPER_PASS]);
    expect(names('game')).toEqual([]);
  });

  it('the display-referred line shader does not linearise (the target is already sRGB)', () => {
    expect(LINES_WGSL).toContain('srgbToLinear');
    expect(AA_LINES_WGSL).not.toContain('srgbToLinear');
    // SV02b: screen-linear pixel coordinates (the AA edge and the dash are measured on screen)
    expect(AA_LINES_WGSL).toContain('@interpolate(linear)');
  });
});

// --- SV02R: a device change / reset releases every SV02b-e resource and recreates it ------------

describe('the helper pass on a device change (SV02R)', () => {
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_DST: 2 });

  type Res = { device: string; label: string; destroyed: boolean };
  function fakeDevice(name: string, all: Res[]) {
    const res = (d: { label?: string }) => {
      const r = { device: name, label: d.label ?? '?', destroyed: false };
      all.push(r);
      return Object.assign(r, {
        destroy: () => {
          r.destroyed = true;
        },
      });
    };
    const obj = () => ({ createView: () => ({}), getBindGroupLayout: () => ({}) });
    return {
      queue: { writeBuffer() {}, copyExternalImageToTexture() {} },
      createBuffer: (d: { label?: string; size: number }) =>
        Object.assign(res(d), {
          size: d.size,
        }),
      createTexture: (d: { label?: string; size: number[] }) =>
        Object.assign(res(d), obj(), {
          width: d.size[0],
          height: d.size[1],
        }),
      createShaderModule: obj,
      createRenderPipeline: obj,
      createBindGroup: obj,
      createSampler: obj,
    } as unknown as GPUDevice;
  }

  it('every buffer / texture of device A is destroyed, the same set is made on device B', () => {
    const W = 64;
    const H = 32;
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const vc = createViewCamera({ view: I, proj: I, width: W, height: H }, W, H)!;
    const layout = gizmoLayout(vc, [0, 0, 0], WORLD_BASIS)!;
    const gizmo = gizmoMeshOf({
      gizmo: {
        target: 'a',
        tool: 'move',
        space: 'world',
        origin: [0, 0, 0],
        basis: WORLD_BASIS,
        hover: null,
        active: null,
        locked: null,
      },
      layout,
      rotate: null,
    });
    const line: SceneViewLine = {
      a: [0, 0, 0],
      b: [0.5, 0, 0],
      color: 'light',
      dashed: false,
      arrow: false,
      depth: 'test',
    };
    const p = createHelperPass({
      views: ['scene'],
      gizmos: () => true,
      capture: () => false,
      intrinsics: () => null,
      frame: () => ({
        pxPerCss: 1,
        lines: [line],
        icons: [{ id: 'a', icon: 'camera', x: 10, y: 10, selected: true }],
        viewport: { width: W, height: H },
        gizmo,
        selected: ['a'],
      }),
      outline: {
        shapes: () => ({ models: new Float32Array(16), meshes: 1, ranges: [], sdf: new Set() }),
        drawSdf: () => 0,
      },
    });
    const all: Res[] = [];
    const rp = new Proxy({}, { get: () => () => {} });
    const encoder = { beginRenderPass: () => rp } as unknown as GPUCommandEncoder;
    const tex = { format: 'bgra8unorm', width: W, height: H, version: 0, mip: () => ({}) };
    const cam = { viewProj: I, outputWidth: W, outputHeight: H, hasCapture: false };
    const frameOn = (device: GPUDevice) => {
      const ctx = {
        device,
        view: { name: 'scene', camera: { cam, cameraBuffer: {} } },
        frame: { frameIndex: 1 },
        resources: { texture: () => tex },
      };
      p.prepare!(ctx as never);
      p.encode!(encoder, ctx as never);
    };
    const labels = (d: string) =>
      all
        .filter((r) => r.device === d)
        .map((r) => r.label)
        .sort();

    frameOn(fakeDevice('A', all));
    const onA = labels('A');
    // lines, icons (buffer + atlas), gizmo (solids + lines + layer), outline (shapes / params / models)
    for (const l of [
      'scene helpers',
      'scene icons',
      'scene icon atlas',
      'scene gizmo',
      'scene gizmo lines',
      'scene gizmo msaa',
      'selection outline shapes',
      'selection outline params',
    ])
      expect(onA).toContain(l);
    expect(all.every((r) => !r.destroyed)).toBe(true);

    const b = fakeDevice('B', all);
    frameOn(b); // a device loss / reset: a new device
    expect(all.filter((r) => r.device === 'A' && !r.destroyed)).toEqual([]);
    expect(labels('B')).toEqual(onA);

    // RA1: the Scene tab closes: what has the size of its picture is freed, and made again
    const screenSized = ['scene gizmo depth', 'scene gizmo layer', 'scene gizmo msaa'];
    screenSized.push('selection mask');
    const gone = () => all.filter((r) => r.device === 'B' && r.destroyed).map((r) => r.label);
    p.releaseView!('game');
    expect(gone()).toEqual([]);
    p.releaseView!('scene');
    expect(gone().sort()).toEqual(screenSized);
    p.releaseView!('scene');
    frameOn(b);
    expect(gone().sort()).toEqual(screenSized);
    expect(labels('B')).toEqual([...onA, ...screenSized].sort());

    p.destroy!();
    expect(all.filter((r) => !r.destroyed)).toEqual([]);
  });
});
