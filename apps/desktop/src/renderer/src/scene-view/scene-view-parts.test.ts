// SV02a (decision 0018 addendum "SV02 look and rollout"): the Scene view's editor parts as plain
// data. The output computes them from its scene mirror + the editor's state (off the port) + the
// frame camera, and gets exactly the lists the editor hit-tests for the same scene.
import { describe, expect, it } from 'vitest';
import {
  type JsonObject,
  componentList,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { appSceneRegistry } from '../scene/app-registry';
import { createSceneMirror, snapshotSceneMirror } from '../scene/scene-mirror';
import type { SceneFrameCamera, SceneFrameCameraView } from '../host/scene-tab-stream';
import {
  createSceneViewPartsOutput,
  frameSceneViewPartsOutput,
  gizmosSettingSceneViewPartsOutput,
  linkSceneViewPartsOutput,
  setStateSceneViewPartsOutput,
} from '../host/scene-view-parts-output';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import type { V3 } from './gizmo-math';
import { viewCameraOf } from './gizmo-view';
import { FRUSTUM_CAP } from './helper-gizmos';
import {
  readSceneViewEditorState,
  SCENE_VIEW_MAX_ID_LENGTH,
  SCENE_VIEW_MAX_SELECTED,
  SCENE_VIEW_MAX_VIEWPORT,
  sceneViewPartsOf,
  type SceneViewEditorState,
  type ScriptDrivenFields,
  timelineLockNote,
} from './scene-view-parts';
import {
  roleDataOf,
  roleSpecOf,
  rot,
  rotQuat,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const ids = DEFAULT_ENTITY_IDS;
const r = appSceneRegistry;
const W = 800;
const H = 450;
const EMPTY: Scene = { version: defaultScene().version, entities: [] };

const actor = (
  id: string,
  type: string,
  data: Record<string, unknown>,
  t: V3,
  components: Record<string, JsonObject> = {},
  sub?: string,
): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: sub ? { type, sub, data } : { type, data },
    components: componentList(...Object.entries(components)),
  });
const edit = (scene: Scene, id: string, f: (e: Entity) => Entity): Scene => ({
  ...scene,
  entities: scene.entities.map((e) => (e.id === id ? f(e) : e)),
});

/** The default scene + a cube, a point light, a spot light and a plain virtual camera. */
function testScene(): Scene {
  const d = defaultScene();
  return {
    ...d,
    entities: [
      ...d.entities,
      actor('cube', 'mesh', { color: [1, 1, 1] }, [0, 0.5, 0], {}, 'cube'),
      actor('bulb', 'light', { color: [1, 1, 1], intensity: 4, range: 0 }, [2, 1, 0], {}, 'point'),
      actor(
        'spot',
        'light',
        { color: [1, 1, 1], intensity: 4, range: 5, innerAngle: 0.3, outerAngle: 0.5 },
        [-2, 2, 0],
        {},
        'spot',
      ),
      actor(
        'vc',
        'virtualCamera',
        { enabled: true, fov: 50, near: 0.05, far: 100, blendIn: 1 },
        [0, 1, 6],
      ),
    ],
  };
}

const camView = (id: string, eye: V3, extra: Partial<SceneFrameCameraView> = {}) => ({
  id,
  c2w: Array.from(lookAtCameraToWorld(eye, [0, 0, 0])),
  proj: Array.from(perspectiveFov(50, 16 / 9, 0.05, 100)),
  live: false,
  ...extra,
});

/** A frame camera as the output sends it, with the Game view's cameras of that frame. */
function frame(extra: SceneFrameCameraView[] = []): SceneFrameCamera {
  return {
    view: Array.from(invert(lookAtCameraToWorld([6, 5, 9], [0, 0, 0]))),
    proj: Array.from(perspectiveFov(40, W / H, 0.05, 200)),
    width: W,
    height: H,
    cameras: [
      camView(ids.mainCamera, [3, 2, 4], { main: true }),
      camView(ids.mainCamera, [3, 2, 4], { live: true }),
      camView('vc', [0, 1, 6]),
      ...extra,
    ],
  };
}

const state = (o: Partial<SceneViewEditorState> = {}): SceneViewEditorState => ({
  selected: ['bulb'],
  tool: 'move',
  space: 'world',
  gizmos: true,
  hover: 'x',
  active: null,
  piloted: null,
  viewport: { width: W, height: H },
  ...o,
});

/** The editor side: its own document, its view camera over the picture box (gizmo-view.ts). */
function editorParts(
  scene: Scene,
  s: SceneViewEditorState,
  playing: boolean,
  scriptDriven?: ScriptDrivenFields,
  extraCameras: SceneFrameCameraView[] = [],
  timelineDriven?: ScriptDrivenFields,
) {
  const cam = frame(extraCameras);
  const rect = { left: 10, top: 20, width: s.viewport.width, height: s.viewport.height };
  return sceneViewPartsOf({
    ...(timelineDriven ? { timelineDriven } : {}),
    scene,
    runtime: EMPTY,
    registry: r,
    state: s,
    playing,
    ...(scriptDriven ? { scriptDriven } : {}),
    camera: cam,
    vc: viewCameraOf(cam, rect),
  });
}

/** The output side: the mirror from a snapshot, the state off the port (cloned), the frame. */
function outputParts(
  scene: Scene,
  s: SceneViewEditorState,
  playing: boolean,
  scriptDriven?: ScriptDrivenFields,
  extraCameras: SceneFrameCameraView[] = [],
) {
  const mirror = createSceneMirror();
  expect(
    snapshotSceneMirror(mirror, {
      name: 'main',
      seq: 1,
      scene: structuredClone(scene),
      runtime: EMPTY,
    }),
  ).toBe(true);
  const o = createSceneViewPartsOutput();
  expect(setStateSceneViewPartsOutput(o, structuredClone(s))).toBe(true);
  return frameSceneViewPartsOutput(o, {
    doc: mirror,
    registry: r,
    playing,
    ...(scriptDriven ? { scriptDriven } : {}),
    camera: structuredClone(frame(extraCameras)),
  });
}

describe('Scene view parts: output-side lists = editor-side lists (SV02a)', () => {
  it('Edit, a point light selected: helpers, icons and the move gizmo match', () => {
    const scene = testScene();
    const s = state();
    const ed = editorParts(scene, s, false);
    const out = outputParts(scene, s, false);
    expect(out).toEqual(ed);
    // and they are not trivially empty
    expect(ed.gizmo).toMatchObject({ target: 'bulb', tool: 'move', hover: 'x', locked: null });
    expect(ed.layout).not.toBeNull();
    expect(ed.lines.filter((l) => l.color === 'lightSelected').length).toBeGreaterThan(64);
    expect(ed.lines.some((l) => l.color === 'cameraMain')).toBe(true);
    expect(ed.lines.some((l) => l.color === 'camera')).toBe(true);
    expect(ed.icons.find((i) => i.id === 'bulb')).toMatchObject({ selected: true });
    expect(ed.icons.some((i) => i.id === 'cube')).toBe(false); // meshes have no icon
    expect(ed.selected).toEqual(['bulb']);
  });

  it('SV02g: the Scale tool on a rotated cube: handles along its own axes (World ignored); output = editor', () => {
    const c = Math.SQRT1_2;
    const scene = edit(testScene(), 'cube', (e) => ({
      ...e,
      transform: { ...e.transform, r: rotQuat(0, c, 0, c) }, // 90 deg about +y
    }));
    const s = state({ selected: ['cube'], tool: 'scale', space: 'world', hover: 'sx' });
    const ed = editorParts(scene, s, false);
    expect(outputParts(scene, s, false)).toEqual(ed);
    expect(ed.layout).toBeNull();
    expect(ed.rotate).toBeNull();
    expect(ed.scale).not.toBeNull();
    expect(ed.gizmo).toMatchObject({ target: 'cube', tool: 'scale', hover: 'sx' });
    // the cube's own x axis = world -z
    const sx = ed.scale!.axes.find((a) => a.handle === 'sx')!;
    expect(sx.dir.map((v) => +v.toFixed(6) + 0)).toEqual([0, 0, -1]);
    expect(ed.gizmo!.basis[0].map((v) => +v.toFixed(6) + 0)).toEqual([0, 0, -1]);
    expect(readSceneViewEditorState(s)).toEqual(s);
  });

  it('SM01: a state without `selected` keeps the previous selection; refused with none', () => {
    const prev = state({ selected: ['cube', 'b'] });
    const rest: Partial<SceneViewEditorState> = state({ viewport: { width: 10, height: 20 } });
    delete rest.selected;
    expect(readSceneViewEditorState(rest)).toBeNull();
    expect(readSceneViewEditorState(rest, prev)).toEqual({ ...rest, selected: ['cube', 'b'] });
    expect(readSceneViewEditorState({ ...rest, selected: 'x' }, prev)).toBeNull();
    expect(readSceneViewEditorState({ ...rest, selected: [1] }, prev)).toBeNull();
  });

  it('SV02h / SV02f: frustums are lines only (no plane fills); the far side capped by the view distance', () => {
    const scene = testScene();
    const s = state();
    const ed = editorParts(scene, s, false);
    expect(outputParts(scene, s, false)).toEqual(ed);
    expect('fills' in ed).toBe(false);
    expect('helperFills' in ed).toBe(false);
    // `vc` at [0, 1, 6] looks at the origin with far 100; the Scene view eye is at [6, 5, 9]
    const d = Math.hypot(6, 4, 3);
    // the far rectangle's corners: every third line from the second (frustumHelpers order)
    const camLines = ed.lines.filter((l) => l.color === 'camera');
    const vcFar = [1, 4, 7, 10].map((k) => camLines[k]!.a);
    const centre = vcFar.reduce<V3>(
      (c, p) => [c[0] + p[0] / 4, c[1] + p[1] / 4, c[2] + p[2] / 4],
      [0, 0, 0],
    );
    expect(Math.hypot(centre[0], centre[1] - 1, centre[2] - 6)).toBeCloseTo(
      FRUSTUM_CAP.viewMul * d,
      4,
    );
  });

  it('SA04b Play: script-driven actors are drawn once; the gizmo on the effective pose; a driven field locks its tool', () => {
    // the scene as it renders: the scripts moved the cube up by 1 and the light / camera too
    const moved = (sc: Scene, id: string, t: V3) =>
      edit(sc, id, (e) => ({ ...e, transform: { ...e.transform, t } }));
    const scene = moved(
      moved(moved(testScene(), 'cube', [0, 1.5, 0]), 'bulb', [2, 2, 0]),
      'vc',
      [0, 2, 6],
    );
    const driven: ScriptDrivenFields = [
      { id: 'bulb', fields: ['transform.t'] },
      { id: 'cube', fields: ['transform.t', 'actor.data.color'] },
      { id: 'vc', fields: ['transform.t'] },
    ];
    const s = state({ selected: ['cube'], hover: 'x' });
    const ed = editorParts(scene, s, true, driven);
    expect(outputParts(scene, s, true, driven)).toEqual(ed);
    // SA06: Orbit is a script too: one icon each
    expect(ed.icons.filter((i) => i.id === 'bulb')).toHaveLength(1);
    expect(ed.icons.filter((i) => i.id === 'vc')).toHaveLength(1);
    expect(ed.icons.find((i) => i.id === 'bulb')!.world).toEqual([2, 2, 0]);
    // the gizmo sits where the cube renders; Move changes the driven position: locked
    expect(ed.gizmo).toMatchObject({
      target: 'cube',
      origin: [0, 1.5, 0],
      locked: 'Driven by script: position',
      hover: null,
    });
    // Rotate / Scale change fields no script writes: they work
    for (const tool of ['rotate', 'scale'] as const) {
      const p = editorParts(scene, state({ selected: ['cube'], tool, hover: null }), true, driven);
      expect(
        outputParts(scene, state({ selected: ['cube'], tool, hover: null }), true, driven),
      ).toEqual(p);
      expect(p.gizmo).toMatchObject({ target: 'cube', locked: null, origin: [0, 1.5, 0] });
    }
    // a driven rotation locks Rotate (and only it)
    const rot: ScriptDrivenFields = [{ id: 'cube', fields: ['transform.r'] }];
    const rs = state({ selected: ['cube'], tool: 'rotate', hover: null });
    expect(editorParts(scene, rs, true, rot).gizmo!.locked).toBe('Driven by script: rotation');
    expect(editorParts(scene, s, true, rot).gizmo!.locked).toBeNull();
    const sc: ScriptDrivenFields = [{ id: 'cube', fields: ['transform.s'] }];
    const ss = state({ selected: ['cube'], tool: 'scale', hover: null });
    expect(editorParts(scene, ss, true, sc).gizmo!.locked).toBe('Driven by script: scale');
    // Edit: nothing is locked even if a stale list arrives
    expect(editorParts(scene, s, false, driven).gizmo!.locked).toBeNull();
  });

  it('TL11: a tool whose field the timeline holds is locked (Edit Preview too), only that tool', () => {
    const scene = testScene();
    const held: ScriptDrivenFields = [{ id: 'cube', fields: ['transform.t'] }];
    expect(timelineLockNote(held, 'cube', 'move')).toBe('Driven by timeline: position');
    expect(timelineLockNote(held, 'cube', 'rotate')).toBeNull();
    expect(timelineLockNote(held, 'bulb', 'move')).toBeNull();
    expect(timelineLockNote(undefined, 'cube', 'move')).toBeNull();
    const mv = state({ selected: ['cube'], tool: 'move', hover: null });
    // not playing (Edit Preview): still locked
    expect(editorParts(scene, mv, false, undefined, [], held).gizmo!.locked).toBe(
      'Driven by timeline: position',
    );
    const rt = state({ selected: ['cube'], tool: 'rotate', hover: null });
    expect(editorParts(scene, rt, false, undefined, [], held).gizmo!.locked).toBeNull();
  });

  it('Play: the iPhone Camera has one pose (SC01 / 0023: the iPhone module poses it)', () => {
    const base = testScene();
    const iphone = legacyDefaultScene().entities.find((e) => e.id === ids.iphoneCamera)!;
    const scene: Scene = {
      ...base,
      entities: [...base.entities, iphone],
    };
    const s = state({
      selected: [ids.iphoneCamera, 'cube'],
      tool: 'rotate',
      hover: null,
      active: 'ry',
    });
    const phone = [camView(ids.iphoneCamera, [1, 1, 5])];
    const ed = editorParts(scene, s, true, undefined, phone);
    expect(outputParts(scene, s, true, undefined, phone)).toEqual(ed);
    // one icon, where the Game view has the camera this frame
    expect(ed.icons.filter((i) => i.id === ids.iphoneCamera)).toEqual([
      expect.objectContaining({ world: [1, 1, 5] }),
    ]);
    expect(ed.gizmo).toMatchObject({
      target: ids.iphoneCamera,
      tool: 'rotate',
      active: 'ry',
    });
    expect(ed.rotate).not.toBeNull();
    expect(ed.selected).toEqual([ids.iphoneCamera, 'cube']);
  });

  it('SV02i: the Rotate tool carries the free-rotate sphere; hover rf survives the port', () => {
    const scene = testScene();
    const s = state({ selected: ['cube'], tool: 'rotate', hover: 'rf', active: null });
    expect(readSceneViewEditorState(s)).toEqual(s);
    const ed = editorParts(scene, s, false);
    expect(outputParts(scene, s, false)).toEqual(ed);
    expect(ed.gizmo).toMatchObject({ tool: 'rotate', hover: 'rf' });
    expect(ed.rotate?.sphere?.outline.length).toBeGreaterThan(0);
  });

  it('the piloted actor gets no frustum, icon, helper or gizmo', () => {
    const scene = testScene();
    const s = state({ selected: ['vc'], piloted: 'vc' });
    const ed = editorParts(scene, s, false);
    expect(outputParts(scene, s, false)).toEqual(ed);
    expect(ed.gizmo).toBeNull();
    expect(ed.icons.some((i) => i.id === 'vc')).toBe(false);
    expect(ed.lines.some((l) => l.color === 'camera')).toBe(false);
    const piloted = state({ selected: ['bulb'], piloted: 'bulb' });
    const p = editorParts(scene, piloted, false);
    expect(p.lines.some((l) => l.color === 'lightSelected')).toBe(false);
  });

  it('C402: the Main Camera under a Live shot: the gizmo is locked with the note, no hover', () => {
    const scene = edit(testScene(), ids.mainCamera, (e) =>
      withRole(e, { ...roleSpecOf(e), data: { ...roleDataOf(e), live: 'vc' } }),
    );
    const s = state({ selected: [ids.mainCamera], hover: 'y' });
    const ed = editorParts(scene, s, false);
    expect(outputParts(scene, s, false)).toEqual(ed);
    expect(ed.gizmo?.locked).toMatch(/^Live: .* drives the camera$/);
    expect(ed.gizmo?.hover).toBeNull();
  });

  it('Gizmos off or no frame camera: no parts (the selection is still carried)', () => {
    const scene = testScene();
    const off = outputParts(scene, state({ gizmos: false }), false);
    expect(off).toMatchObject({ lines: [], icons: [], gizmo: null, selected: ['bulb'] });
    const none = sceneViewPartsOf({
      scene,
      runtime: EMPTY,
      registry: r,
      state: state(),
      playing: false,
      camera: null,
    });
    expect(none).toMatchObject({ lines: [], icons: [], gizmo: null, helpers: [] });
  });

  it('helper lines are depth-tested; every line carries world endpoints and a colour key', () => {
    const ed = editorParts(testScene(), state(), false);
    for (const l of ed.lines) {
      expect(l.depth).toBe('test');
      expect(l.a).toHaveLength(3);
      expect(l.b).toHaveLength(3);
      expect(typeof l.color).toBe('string');
    }
    // the screen-space helpers the editor hit-tests are the same segments
    expect(ed.helpers.map((h) => [h.a, h.b])).toEqual(ed.lines.map((l) => [l.a, l.b]));
  });
});

describe('the output without a state computes nothing', () => {
  it('no state yet / a new link: null', () => {
    const o = createSceneViewPartsOutput();
    const f = {
      doc: { scene: testScene(), runtime: EMPTY },
      registry: r,
      playing: false,
      camera: frame(),
    };
    expect(frameSceneViewPartsOutput(o, f)).toBeNull();
    setStateSceneViewPartsOutput(o, state());
    expect(frameSceneViewPartsOutput(o, f)).not.toBeNull();
    linkSceneViewPartsOutput(o);
    expect(o.parts).toBeNull();
    expect(frameSceneViewPartsOutput(o, f)).toBeNull();
  });
});

describe('readSceneViewEditorState (off the port)', () => {
  it('keeps a well-formed state, drops unknown handles / empty ids', () => {
    expect(readSceneViewEditorState(state())).toEqual(state());
    expect(readSceneViewEditorState({ ...state(), hover: 'nope', piloted: '' })).toEqual(
      state({ hover: null, piloted: null }),
    );
  });

  it('keeps the largest allowed sizes', () => {
    const big = state({
      selected: Array.from({ length: SCENE_VIEW_MAX_SELECTED }, (_, k) => `e${k}`),
      viewport: { width: SCENE_VIEW_MAX_VIEWPORT, height: SCENE_VIEW_MAX_VIEWPORT },
    });
    expect(readSceneViewEditorState(big)).toEqual(big);
  });

  it('refuses a malformed one', () => {
    for (const bad of [
      null,
      1,
      { ...state(), selected: [1] },
      { ...state(), tool: 'shear' },
      { ...state(), space: 'screen' },
      { ...state(), gizmos: 'yes' },
      { ...state(), viewport: { width: Number.NaN, height: 1 } },
      { ...state(), viewport: null },
      { ...state(), viewport: { width: 1e9, height: 1 } },
      { ...state(), viewport: { width: 1, height: Number.POSITIVE_INFINITY } },
      {
        ...state(),
        selected: Array.from({ length: SCENE_VIEW_MAX_SELECTED + 1 }, (_, k) => `e${k}`),
      },
      { ...state(), selected: ['x'.repeat(SCENE_VIEW_MAX_ID_LENGTH + 1)] },
    ])
      expect(readSceneViewEditorState(bad)).toBeNull();
  });
});

describe('Gizmos has one source: the editor state (SV02R)', () => {
  it('the scene setting follows the state as it arrives; nothing before a state', () => {
    const o = createSceneViewPartsOutput();
    expect(gizmosSettingSceneViewPartsOutput(o, { gizmos: true })).toBeNull();
    setStateSceneViewPartsOutput(o, state({ gizmos: false }));
    expect(gizmosSettingSceneViewPartsOutput(o, { gizmos: true })).toEqual({ gizmos: false });
    expect(gizmosSettingSceneViewPartsOutput(o, { gizmos: false })).toBeNull();
    setStateSceneViewPartsOutput(o, state({ gizmos: true }));
    expect(gizmosSettingSceneViewPartsOutput(o, { gizmos: false })).toEqual({ gizmos: true });
  });
});

describe('the output reuses a still frame (SV02R)', () => {
  it('same state, document, Play state and camera: the last lists, not recomputed', () => {
    const o = createSceneViewPartsOutput();
    const doc = { scene: testScene(), runtime: EMPTY, revision: 1 };
    setStateSceneViewPartsOutput(o, state());
    const f = () => ({ doc, registry: r, playing: false, camera: structuredClone(frame()) });
    const first = frameSceneViewPartsOutput(o, f());
    expect(frameSceneViewPartsOutput(o, f())).toBe(first);
    expect(o.frames).toBe(1);
    expect(o.reused).toBe(1);
    // a moved camera, a document change, a new state: recomputed
    const moved = f();
    moved.camera.view = moved.camera.view.map((x, k) => (k === 12 ? x + 1 : x));
    expect(frameSceneViewPartsOutput(o, moved)).not.toBe(first);
    doc.revision = 2;
    frameSceneViewPartsOutput(o, moved);
    setStateSceneViewPartsOutput(o, state({ tool: 'rotate' }));
    frameSceneViewPartsOutput(o, moved);
    expect(o.frames).toBe(4);
  });
});
