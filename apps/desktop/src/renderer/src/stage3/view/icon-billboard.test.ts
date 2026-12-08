// SV02c (decision 0018 addendum "SV02 look and rollout", SV02-Q2.3): the engine-drawn actor icons.
// The atlas is rasterised from the shared icon set (one set, same ids, fallback box); the quads sit
// where the editor hit-tests the icons, at the same on-screen size.
import { describe, expect, it } from 'vitest';
import { defaultScene, type Entity, type Scene } from '@render-riff/scene';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { ACTOR_ICON_SHAPES, FALLBACK_ICON_SHAPES } from '../../hierarchy/actor-icon-shapes';
import type { SceneFrameCamera } from '../../host/scene-tab-stream';
import { viewCameraOf } from '../../scene-view/gizmo-view';
import { hitIcon, SCENE_ICON } from '../../scene-view/scene-icons';
import {
  GHOST_ALPHA,
  sceneViewPartsOf,
  type SceneViewEditorState,
} from '../../scene-view/scene-view-parts';
import { appSceneRegistry } from '../../scene/app-registry';
import { perspectiveFov } from '../camera/conventions';
import { invert, lookAtCameraToWorld } from '../camera/mat4';
import { EDITOR_PALETTE } from './editor-palette';
import {
  clipOfCss,
  createIconAtlasLayout,
  drawIconAtlas,
  expandIcons,
  ICON_CELL_CSS,
  ICON_FALLBACK_KEY,
  ICON_LOOKS,
  ICON_QUAD_VERTICES,
  ICON_VERTEX_FLOATS,
  iconAtlasCell,
  iconAtlasIds,
  iconBillboardsOf,
  type IconCanvas2D,
} from './icon-billboard';
import { ICONS_WGSL } from './shaders';
import { roleSpec, rot, testEntity } from '@render-riff/scene/src/test-builders';

const W = 800;
const H = 450;
const EMPTY: Scene = { version: defaultScene().version, entities: [] };

const actor = (
  id: string,
  type: string,
  data: Record<string, unknown>,
  t: number[],
  sub?: string,
) =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: t as [number, number, number], r: rot(), s: [1, 1, 1] },
    role: roleSpec(type, sub, data),
    components: [],
  }) as unknown as Entity;

function testScene(): Scene {
  const d = defaultScene();
  return {
    ...d,
    entities: [
      ...d.entities,
      actor('cube', 'mesh', { color: [1, 1, 1] }, [0, 0.5, 0], 'cube'),
      actor('bulb', 'light', { color: [1, 1, 1], intensity: 4, range: 0 }, [2, 1, 0], 'point'),
      actor('vc', 'virtualCamera', { enabled: true, fov: 50, near: 0.05, far: 100 }, [0, 1, 6]),
    ],
  };
}

const frame = (): SceneFrameCamera => ({
  view: Array.from(invert(lookAtCameraToWorld([6, 5, 9], [0, 0, 0]))),
  proj: Array.from(perspectiveFov(40, W / H, 0.05, 200)),
  width: W,
  height: H,
});

const state = (o: Partial<SceneViewEditorState> = {}): SceneViewEditorState => ({
  selected: ['bulb'],
  tool: 'move',
  space: 'world',
  gizmos: true,
  hover: null,
  active: null,
  piloted: null,
  viewport: { width: W, height: H },
  ...o,
});

/** A 2D context that records what is drawn (enough of CanvasRenderingContext2D). */
function recorder() {
  const calls: { op: string; alpha: number; stroke: unknown; dash: number[]; arg?: unknown }[] = [];
  const g = {
    globalAlpha: 1,
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    dash: [] as number[],
    save() {},
    restore() {},
    translate() {},
    scale() {},
    beginPath() {},
    clearRect() {},
    arc(...a: number[]) {
      calls.push({ op: 'arc', alpha: g.globalAlpha, stroke: g.strokeStyle, dash: g.dash, arg: a });
    },
    roundRect(...a: number[]) {
      calls.push({ op: 'rect', alpha: g.globalAlpha, stroke: g.strokeStyle, dash: g.dash, arg: a });
    },
    fill() {
      calls.push({ op: 'fill', alpha: g.globalAlpha, stroke: g.fillStyle, dash: g.dash });
    },
    stroke(p?: unknown) {
      calls.push({
        op: 'stroke',
        alpha: g.globalAlpha,
        stroke: g.strokeStyle,
        dash: g.dash,
        arg: p,
      });
    },
    setLineDash(d: number[]) {
      g.dash = d.slice();
    },
  };
  return { g: g as unknown as IconCanvas2D, calls };
}

describe('icon atlas (SV02c)', () => {
  it('one row per id of the shared set + the fallback box, four looks each, no overlap', () => {
    const a = createIconAtlasLayout(2);
    expect(a.ids).toEqual([...Object.keys(ACTOR_ICON_SHAPES), ICON_FALLBACK_KEY]);
    expect(iconAtlasIds()).toEqual(a.ids);
    expect(a.cellPx).toBe(Math.ceil(ICON_CELL_CSS * 2));
    const seen = new Set<string>();
    for (const id of a.ids) {
      const row = a.cells.get(id)!;
      expect(row.length).toBe(ICON_LOOKS.length);
      for (const c of row) {
        const k = `${c.x},${c.y}`;
        expect(seen.has(k)).toBe(false);
        seen.add(k);
        expect(c.x + a.cellPx).toBeLessThanOrEqual(a.width);
        expect(c.y + a.cellPx).toBeLessThanOrEqual(a.height);
        expect(c.u0).toBeCloseTo(c.x / a.width, 12);
        expect(c.v1).toBeCloseTo((c.y + a.cellPx) / a.height, 12);
      }
    }
    // an id without a drawing (an extension's own) gets the fallback box
    expect(iconAtlasCell(a, 'no-such-icon', true, false)).toBe(a.cells.get(ICON_FALLBACK_KEY)![1]);
    expect(iconAtlasCell(a, 'light-point', false, true)).toBe(a.cells.get('light-point')![2]);
    // the scale is quantised (no rebuild on float noise), cells grow with it
    expect(createIconAtlasLayout(2.0001).scale).toBe(2);
    expect(createIconAtlasLayout(1).cellPx).toBe(ICON_CELL_CSS);
  });

  it('rasterised from actorIconShapes: every stroke of every icon, four looks, the 2D overlay look', () => {
    const a = createIconAtlasLayout(1, ['light-point', 'virtual-camera', ICON_FALLBACK_KEY]);
    const { g, calls } = recorder();
    const paths: string[] = [];
    drawIconAtlas(a, g, (d) => {
      paths.push(d);
      return d as unknown as Path2D;
    });
    // the paths are the shared set's, once per look
    const want = (id: string) =>
      ACTOR_ICON_SHAPES[id]!.flatMap((s) => ('path' in s ? [s.path] : []));
    expect(paths).toEqual(
      [want('light-point'), want('virtual-camera')].flatMap((p) => [...p, ...p, ...p, ...p]),
    );
    // the dashed body of the virtual camera keeps its dash; the fallback row draws the box
    const rects = calls.filter((c) => c.op === 'rect');
    expect(rects.filter((c) => c.dash.length > 0).length).toBe(4);
    const box = (FALLBACK_ICON_SHAPES[0] as { rect: readonly number[] }).rect;
    expect(rects.filter((c) => JSON.stringify(c.arg) === JSON.stringify(box)).length).toBe(4);
    // per cell: the disc (arc + fill), the ring stroke; the selected looks in the selection colour,
    // the ghost looks translucent with a dashed ring
    const rings = calls.filter(
      (c, k) => c.op === 'stroke' && calls[k - 1]?.op === 'fill' && calls[k - 2]?.op === 'arc',
    );
    expect(rings.length).toBe(3 * 4);
    ICON_LOOKS.forEach((look, col) => {
      for (let row = 0; row < 3; row++) {
        const r = rings[row * 4 + col]!;
        expect(r.alpha).toBe(look.ghost ? GHOST_ALPHA : 1);
        expect(r.dash.length > 0).toBe(look.ghost);
        expect(r.stroke).toBe(
          look.selected
            ? EDITOR_PALETTE.selection
            : look.ghost
              ? EDITOR_PALETTE.ghost
              : EDITOR_PALETTE.icon,
        );
      }
    });
    // the disc radius is the overlay's (22 px disc)
    const disc = calls.find((c) => c.op === 'arc')!.arg as number[];
    expect(disc[2]).toBe(SCENE_ICON.sizePx / 2);
  });
});

describe('icon quads (SV02c)', () => {
  it('sit where the editor hit-tests the icons, at the overlay size, far to near', () => {
    const scene = testScene();
    const s = state();
    // the editor: its view camera over the picture box (what hitIcon tests against)
    const cam = frame();
    const editor = sceneViewPartsOf({
      scene,
      runtime: EMPTY,
      registry: appSceneRegistry,
      state: s,
      playing: false,
      camera: cam,
      vc: viewCameraOf(cam, { left: 10, top: 20, width: W, height: H }),
    });
    // the output: the same function over the state's viewport (scene-view-parts-output.ts)
    const output = sceneViewPartsOf({
      scene: structuredClone(scene),
      runtime: EMPTY,
      registry: appSceneRegistry,
      state: structuredClone(s),
      playing: false,
      camera: structuredClone(cam),
    });
    expect(editor.iconLayouts.length).toBeGreaterThan(1);
    const icons = iconBillboardsOf(output.iconLayouts, output.selected[0] ?? null);
    expect(icons.map((i) => i.id)).toEqual(editor.iconLayouts.map((l) => l.id));
    expect(icons.find((i) => i.id === 'bulb')!.selected).toBe(true);
    expect(icons.filter((i) => i.selected).length).toBe(1);
    const atlas = createIconAtlasLayout(2);
    const q = expandIcons(icons, s.viewport, atlas);
    expect(q.vertices).toBe(icons.length * ICON_QUAD_VERTICES);
    const F = ICON_VERTEX_FLOATS;
    icons.forEach((icon, k) => {
      const v = Array.from({ length: ICON_QUAD_VERTICES }, (_, j) =>
        Array.from(
          q.data.slice((k * ICON_QUAD_VERTICES + j) * F, (k * ICON_QUAD_VERTICES + j + 1) * F),
        ),
      );
      const xs = v.map((p) => p[0]!);
      const ys = v.map((p) => p[1]!);
      // the quad's centre, back in CSS px of the picture = the editor's layout = a hit there
      const cx = ((Math.min(...xs) + Math.max(...xs)) / 2 + 1) * (W / 2);
      const cy = ((1 - (Math.min(...ys) + Math.max(...ys)) / 2) * H) / 2;
      const l = editor.iconLayouts[k]!;
      expect(cx).toBeCloseTo(l.x, 3);
      expect(cy).toBeCloseTo(l.y, 3);
      expect(hitIcon(editor.iconLayouts, { x: cx, y: cy })).not.toBeNull();
      // constant size: ICON_CELL_CSS CSS px whatever the distance (the 22 px disc inside it)
      expect(((Math.max(...xs) - Math.min(...xs)) / 2) * W).toBeCloseTo(ICON_CELL_CSS, 4);
      expect(((Math.max(...ys) - Math.min(...ys)) / 2) * H).toBeCloseTo(ICON_CELL_CSS, 4);
      // its texture cell is the icon's look (selected tint, ghost)
      const c = iconAtlasCell(atlas, icon.icon, icon.selected, icon.ghost);
      expect(Math.min(...v.map((p) => p[2]!))).toBeCloseTo(c.u0, 6);
      expect(Math.max(...v.map((p) => p[3]!))).toBeCloseTo(c.v1, 6);
    });
    // the clip centre is the world point through the frame's camera (the rendered picture)
    const bulb = icons.findIndex((i) => i.id === 'bulb');
    const [bx, by] = clipOfCss(icons[bulb]!.x, icons[bulb]!.y, s.viewport);
    const m = (a: number[], b: number[]) => {
      const o = new Array(16).fill(0);
      for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++)
          for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r]! * b[c * 4 + k]!;
      return o;
    };
    const vp = m(cam.proj, cam.view);
    const p = [2, 1, 0, 1];
    const clip = [0, 1, 2, 3].map((r) => p.reduce((acc, x, c) => acc + vp[c * 4 + r] * x, 0));
    expect(bx).toBeCloseTo(clip[0]! / clip[3]!, 6);
    expect(by).toBeCloseTo(clip[1]! / clip[3]!, 6);
  });

  it('ghost icons (Play) use the ghost look; nothing without icons or a viewport', () => {
    const atlas = createIconAtlasLayout(1);
    const icons = iconBillboardsOf(
      [
        { id: 'a', icon: 'camera', x: 100, y: 50, w: 3, ghost: true },
        { id: 'a', icon: 'camera', x: 120, y: 60, w: 2 },
      ],
      'a',
    );
    expect(icons.map((i) => [i.ghost, i.selected])).toEqual([
      [true, true],
      [false, true],
    ]);
    const q = expandIcons(icons, { width: W, height: H }, atlas);
    const ghostCell = iconAtlasCell(atlas, 'camera', true, true);
    expect(q.data[2]).toBeCloseTo(ghostCell.u0, 6);
    expect(q.data[3]).toBeCloseTo(ghostCell.v0, 6);
    expect(expandIcons([], { width: W, height: H }, atlas).vertices).toBe(0);
    expect(expandIcons(icons, { width: 0, height: H }, atlas).vertices).toBe(0);
  });

  it('the icon shader validates with naga and samples the premultiplied atlas as it is', () => {
    const r = loadShaderCompiler().validateWgsl(ICONS_WGSL);
    expect(r.ok, r.message ?? '').toBe(true);
    expect(ICONS_WGSL).not.toContain('srgbToLinear');
  });
});
