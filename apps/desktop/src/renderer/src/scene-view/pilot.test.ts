// G401: Pilot (look through a camera / light; navigation writes the actor's transform, ONE
// transaction per navigation gesture, not per frame), what can be piloted (the runtime-driven
// iPhone Camera cannot), leaving, following an edit from elsewhere, Align to View (one undo step),
// and the rotate gizmo against the document (one undo step, Escape restores).
import { describe, expect, it, vi } from 'vitest';
import {
  componentDefaultData,
  composeTRS,
  rotationFromZ,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import type { Stage3Input } from '../host/protocol';
import type { SceneFrameCamera } from '../host/scene-tab-stream';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import { createEditorScene, editorSceneBusy, undoEditorScene } from '../scene/scene-store';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import { createViewCamera, screenRay, WORLD_BASIS, type V3 } from './gizmo-math';
import { beginGizmoRotate, gizmoTargetOf, sceneWorlds } from './gizmo-scene';
import {
  actorLook,
  alignToView,
  createPilot,
  framePilot,
  navPilot,
  PILOT_LIGHT_FOV,
  PILOT_REASON_DRIVEN,
  pilotTargetOf,
  scenePilot,
  type PilotDeps,
  SCENE_VIEW_FOV,
  startPilot,
  stopPilot,
  WHEEL_QUIET_MS,
} from './pilot';
import { ringGrabPoint, rotateLayout, ROTATE } from './rotate-math';
import {
  rolePathOf,
  roleSpec,
  type RoleSpec,
  rot,
  rotQuat,
  testEntity,
} from '@render-riff/scene/src/test-builders';
import type { JsonObject } from '@render-riff/scene';

const ent = (
  id: string,
  actor: RoleSpec,
  t: V3 = [0, 0, 0],
  parent: string | null = null,
): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: actor,
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
/** The registry's default data of a type (sub-type), so every op validates. */
const data = (type: string, sub?: string, extra: Record<string, unknown> = {}) =>
  ({ ...componentDefaultData(appSceneRegistry, type, sub), ...extra }) as JsonObject;
const camAt = (eye: V3, target: V3): SceneFrameCamera => ({
  view: Array.from(invert(lookAtCameraToWorld(eye, target))),
  proj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0],
  width: 800,
  height: 450,
});
const r6 = (a: readonly number[]) => a.map((v) => +v.toFixed(5) + 0);

function setup(over: { timelineHeld?: PilotDeps['timelineHeld'] } = {}) {
  const vcam = ent(
    'vc',
    roleSpec('virtualCamera', undefined, data('virtualCamera', undefined, { fov: 50 })),
    [0, 1, 4],
  );
  const sun = ent('sun', roleSpec('light', 'directional', data('light', 'directional')));
  const iph = ent('iph', roleSpec('iphoneCamera', undefined, data('iphoneCamera')));
  const cube = ent('cube', roleSpec('mesh', 'cube', data('mesh', 'cube')));
  const parent: Entity = {
    ...ent('p', roleSpec('empty')),
    transform: { t: [2, 0, 0], r: rotQuat(0, Math.SQRT1_2, 0, Math.SQRT1_2), s: [1, 1, 1] },
  };
  const child = ent(
    'child',
    roleSpec('virtualCamera', undefined, data('virtualCamera')),
    [0, 0, 1],
    'p',
  );
  const store = createEditorScene('main', scene(vcam, sun, iph, cube, parent, child));
  const sent: Stage3Input[] = [];
  vi.useFakeTimers();
  const pilot = createPilot({
    store: () => store,
    registry: appSceneRegistry,
    send: (i) => sent.push(i),
    ...over,
  });
  return { store, sent, pilot };
}
const tOf = (s: ReturnType<typeof setup>['store'], id: string) =>
  s.doc.scene.entities.find((e) => e.id === id)!.transform;

describe('pilot (G401)', () => {
  it('what can be piloted: cameras (lens fov), lights (60 deg); not the iPhone Camera, not a mesh', () => {
    const { store } = setup();
    const sc = store.doc.scene;
    expect(pilotTargetOf(sc, appSceneRegistry, 'vc')).toEqual({ ok: true, fov: 50 });
    expect(pilotTargetOf(sc, appSceneRegistry, 'child')).toEqual({ ok: true, fov: 40 });
    expect(pilotTargetOf(sc, appSceneRegistry, 'sun')).toEqual({ ok: true, fov: PILOT_LIGHT_FOV });
    expect(pilotTargetOf(sc, appSceneRegistry, 'iph')).toEqual({
      ok: false,
      reason: PILOT_REASON_DRIVEN,
    });
    expect(pilotTargetOf(sc, appSceneRegistry, 'cube').ok).toBe(false);
    expect(pilotTargetOf(sc, appSceneRegistry, null).ok).toBe(false);
    vi.useRealTimers();
  });

  it('start: the view looks through the actor (eye, -Z, fov); leave restores the fov', () => {
    const { sent, pilot } = setup();
    expect(startPilot(pilot, 'iph')).toBe(false);
    expect(startPilot(pilot, 'vc')).toBe(true);
    expect(sent.at(-1)).toMatchObject({ kind: 'look', eye: [0, 1, 4], fovYDeg: 50 });
    expect(r6((sent.at(-1) as { forward: number[] }).forward)).toEqual([0, 0, -1]);
    stopPilot(pilot);
    expect(pilot.id).toBeNull();
    expect(sent.at(-1)).toEqual({ kind: 'look', fovYDeg: SCENE_VIEW_FOV, leave: true });
    vi.useRealTimers();
  });

  it('G402: a rolled actor keeps its roll through a navigation gesture (free camera in place)', async () => {
    const { store, sent, pilot } = setup();
    const { createFreeCamera, cameraToWorldFreeCamera } =
      await import('../stage3/camera/free-camera');
    const { lookFreeCamera } = await import('../stage3/view/scene-view');
    const { applyFreeCameraInput } = await import('../stage3/view/input');
    const a = (30 * Math.PI) / 180;
    setEntityValue(store, 'vc', ['transform', 'r'], rot(0, 0, 30));
    const roll = () => {
      const w = sceneWorlds(store.doc.scene, store.doc.runtime).get('vc')!;
      return Math.asin(w[1]!); // the right vector's elevation
    };
    expect(roll()).toBeCloseTo(a, 6);
    startPilot(pilot, 'vc');
    const free = createFreeCamera();
    lookFreeCamera(free, sent.at(-1) as never);
    const cam = (): SceneFrameCamera => ({
      view: Array.from(invert(cameraToWorldFreeCamera(free))),
      proj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0],
      width: 800,
      height: 450,
    });
    navPilot(pilot, 'press');
    applyFreeCameraInput(
      free,
      { kind: 'drag', dx: 0, dy: 60, pan: false, viewHeight: 450 },
      () => {},
    );
    applyFreeCameraInput(free, { kind: 'cameraKey', dolly: 1, yaw: 0.08 }, () => {});
    framePilot(pilot, cam());
    navPilot(pilot, 'release');
    framePilot(pilot, cam());
    expect(roll()).toBeCloseTo(a, 6);
    // it looked down by 60 px x 0.004 rad and moved (local axes)
    const w = sceneWorlds(store.doc.scene, store.doc.runtime).get('vc')!;
    expect(w[10]!).toBeGreaterThan(0.9); // still facing roughly -Z
    expect(tOf(store, 'vc').t).not.toEqual([0, 1, 4]);
    vi.useRealTimers();
  });

  it('a drag gesture = ONE undo step however many frames; committed with the frame after release', () => {
    const { store, pilot } = setup();
    startPilot(pilot, 'vc');
    const undo0 = store.doc.undo.length;
    navPilot(pilot, 'press');
    expect(editorSceneBusy(store)).toBe(true); // other edits are refused meanwhile (R412)
    for (let i = 1; i <= 5; i++) framePilot(pilot, camAt([i * 0.1, 1, 4], [i * 0.1, 1, 0]));
    expect(r6(tOf(store, 'vc').t)).toEqual([0.5, 1, 4]);
    navPilot(pilot, 'release');
    expect(editorSceneBusy(store)).toBe(true); // waits for the frame after the last input
    framePilot(pilot, camAt([0.6, 1, 4], [0.6, 1, 0]));
    expect(editorSceneBusy(store)).toBe(false);
    expect(store.doc.undo.length).toBe(undo0 + 1);
    expect(r6(tOf(store, 'vc').t)).toEqual([0.6, 1, 4]);
    // a second gesture is a second step; looking down -x now: rotation written too
    navPilot(pilot, 'press');
    framePilot(pilot, camAt([0.6, 1, 4], [-1, 1, 4]));
    navPilot(pilot, 'release');
    vi.advanceTimersByTime(600); // no frame came: the timeout commits
    expect(store.doc.undo.length).toBe(undo0 + 2);
    const w = sceneWorlds(store.doc.scene, store.doc.runtime).get('vc')!;
    expect(r6(actorLook(w)!.forward)).toEqual([-1, 0, 0]);
    undoEditorScene(store);
    undoEditorScene(store);
    expect(r6(tOf(store, 'vc').t)).toEqual([0, 1, 4]);
    vi.useRealTimers();
  });

  it('RF02: a gesture commits on a frame that handled its last input, not on an earlier one', () => {
    const { store, pilot } = setup();
    let sentCount = 0;
    pilot.deps.sent = () => sentCount; // (Required<PilotDeps>: replaced in place)
    startPilot(pilot, 'vc');
    const undo0 = store.doc.undo.length;
    navPilot(pilot, 'press');
    sentCount = 5; // five drag steps sent
    framePilot(pilot, { ...camAt([0.3, 1, 4], [0.3, 1, 0]), inputSeq: 3 });
    navPilot(pilot, 'release');
    // a frame rendered after the release but before inputs 4 and 5 arrived: shown, not committed
    framePilot(pilot, { ...camAt([0.4, 1, 4], [0.4, 1, 0]), inputSeq: 4 });
    expect(editorSceneBusy(store)).toBe(true);
    expect(r6(tOf(store, 'vc').t)).toEqual([0.4, 1, 4]);
    framePilot(pilot, { ...camAt([0.5, 1, 4], [0.5, 1, 0]), inputSeq: 5 });
    expect(editorSceneBusy(store)).toBe(false);
    expect(store.doc.undo.length).toBe(undo0 + 1);
    expect(r6(tOf(store, 'vc').t)).toEqual([0.5, 1, 4]);
    // an output that never catches up (reloaded: its count restarted): the timeout commits
    navPilot(pilot, 'press');
    sentCount = 9;
    framePilot(pilot, { ...camAt([0.7, 1, 4], [0.7, 1, 0]), inputSeq: 1 });
    navPilot(pilot, 'release');
    framePilot(pilot, { ...camAt([0.8, 1, 4], [0.8, 1, 0]), inputSeq: 2 });
    expect(editorSceneBusy(store)).toBe(true);
    vi.advanceTimersByTime(600);
    expect(store.doc.undo.length).toBe(undo0 + 2);
    vi.useRealTimers();
  });

  it('wheel steps form one gesture ended by the quiet time; an unchanged pose records nothing', () => {
    const { store, pilot } = setup();
    startPilot(pilot, 'vc');
    const undo0 = store.doc.undo.length;
    navPilot(pilot, 'wheel');
    framePilot(pilot, camAt([0, 1, 3.9], [0, 1, 0]));
    vi.advanceTimersByTime(WHEEL_QUIET_MS / 2);
    navPilot(pilot, 'wheel');
    framePilot(pilot, camAt([0, 1, 3.8], [0, 1, 0]));
    vi.advanceTimersByTime(WHEEL_QUIET_MS + 10);
    framePilot(pilot, camAt([0, 1, 3.8], [0, 1, 0]));
    expect(store.doc.undo.length).toBe(undo0 + 1);
    expect(r6(tOf(store, 'vc').t)).toEqual([0, 1, 3.8]);
    // a press without any change: nothing recorded
    navPilot(pilot, 'press');
    framePilot(pilot, camAt([0, 1, 3.8], [0, 1, 0]));
    navPilot(pilot, 'release');
    framePilot(pilot, camAt([0, 1, 3.8], [0, 1, 0]));
    expect(store.doc.undo.length).toBe(undo0 + 1);
    expect(editorSceneBusy(store)).toBe(false);
    vi.useRealTimers();
  });

  it('a child is written in its parent space; an edit from elsewhere moves the view; deleted = leave', () => {
    const { store, sent, pilot } = setup();
    startPilot(pilot, 'child');
    navPilot(pilot, 'press');
    framePilot(pilot, camAt([3, 0, 0], [3, 0, -5]));
    navPilot(pilot, 'release');
    framePilot(pilot, camAt([3, 0, 0], [3, 0, -5]));
    const w = sceneWorlds(store.doc.scene, store.doc.runtime).get('child')!;
    expect(r6(actorLook(w)!.eye)).toEqual([3, 0, 0]);
    expect(r6(actorLook(w)!.forward)).toEqual([0, 0, -1]);
    const n = sent.length;
    scenePilot(pilot); // our own write: nothing re-sent
    expect(sent.length).toBe(n);
    setEntityValue(store, 'child', ['transform', 't'], [0, 0, 2]);
    scenePilot(pilot);
    expect(sent.at(-1)).toMatchObject({ kind: 'look' });
    expect(r6((sent.at(-1) as { eye: number[] }).eye)).toEqual([4, 0, 0]);
    store.doc.scene.entities.splice(
      store.doc.scene.entities.findIndex((e) => e.id === 'child'),
      1,
    );
    scenePilot(pilot);
    expect(pilot.id).toBeNull();
    vi.useRealTimers();
  });

  it('SC1: a new fov (the inspector, undo) moves the lens of the view; the same fov sends nothing', () => {
    const { store, sent, pilot } = setup();
    startPilot(pilot, 'vc');
    const n = sent.length;
    const fov = rolePathOf(
      store.doc.scene.entities.find((e) => e.id === 'vc')!,
      'fov',
    );
    setEntityValue(store, 'vc', fov, 90);
    scenePilot(pilot);
    expect(sent.slice(n)).toMatchObject([{ kind: 'look', eye: [0, 1, 4], fovYDeg: 90 }]);
    scenePilot(pilot);
    expect(sent.length).toBe(n + 1);
    undoEditorScene(store);
    scenePilot(pilot);
    expect(sent.slice(n + 1)).toMatchObject([{ kind: 'look', fovYDeg: 50 }]);
    vi.useRealTimers();
  });

  it.each([[[-1, 1, 1]], [[1, -1, 1]], [[1, 1, -1]]] as [V3][])(
    'SC1: under a parent mirrored by scale %j, Pilot and Align to View point where the view does',
    (s) => {
      const { store, pilot } = setup();
      setEntityValue(store, 'p', ['transform', 's'], s);
      const look = () => actorLook(sceneWorlds(store.doc.scene, store.doc.runtime).get('child')!)!;
      const cam = camAt([1, 2, 3], [-2, 1, -1]);
      const want = actorLook(lookAtCameraToWorld([1, 2, 3], [-2, 1, -1]))!;
      const same = () => {
        for (const key of ['eye', 'forward', 'up'] as const)
          look()[key].forEach((v, i) => expect(v).toBeCloseTo(want[key][i]!, 5));
      };
      startPilot(pilot, 'child');
      navPilot(pilot, 'press');
      framePilot(pilot, cam);
      navPilot(pilot, 'release');
      framePilot(pilot, cam);
      same();
      stopPilot(pilot);
      undoEditorScene(store);
      expect(alignToView(store, appSceneRegistry, 'child', cam)).toBe(true);
      same();
      vi.useRealTimers();
    },
  );

  it('Align to View: the actor takes the Scene view camera pose (scale kept), one undo step', () => {
    const { store } = setup();
    const undo0 = store.doc.undo.length;
    setEntityValue(store, 'cube', ['transform', 's'], [2, 2, 2]);
    expect(alignToView(store, appSceneRegistry, 'cube', camAt([1, 2, 3], [1, 2, 0]))).toBe(true);
    expect(store.doc.undo.length).toBe(undo0 + 2);
    expect(r6(tOf(store, 'cube').t)).toEqual([1, 2, 3]);
    expect(tOf(store, 'cube').s).toEqual([2, 2, 2]);
    expect(alignToView(store, appSceneRegistry, 'iph', camAt([1, 2, 3], [1, 2, 0]))).toBe(false);
    expect(alignToView(store, appSceneRegistry, 'cube', null)).toBe(false);
    undoEditorScene(store);
    expect(tOf(store, 'cube').t).toEqual([0, 0, 0]);
    vi.useRealTimers();
  });
});

describe('Pilot / Align to View write the nearest triple (V606, decision 0024 B Writers)', () => {
  const DEG = Math.PI / 180;
  /** A camera at `eye` looking along yaw `deg` (forward -Z turned about +Y). */
  const camYaw = (eye: V3, deg: number) =>
    camAt(eye, [eye[0] - Math.sin(deg * DEG), eye[1], eye[2] - Math.cos(deg * DEG)]);
  const r4 = (a: readonly number[]) => a.map((v) => +v.toFixed(4) + 0);

  it('a Pilot gesture through 180 continues to 200 (not -160); undo restores the stored degrees', () => {
    const { store, pilot } = setup();
    setEntityValue(store, 'vc', ['transform', 'r'], [0, 170, 0]);
    startPilot(pilot, 'vc');
    navPilot(pilot, 'press');
    for (let y = 172; y <= 200; y += 2) framePilot(pilot, camYaw([0, 1, 4], y));
    expect(r4(tOf(store, 'vc').r)).toEqual([0, 200, 0]);
    navPilot(pilot, 'release');
    framePilot(pilot, camYaw([0, 1, 4], 200));
    expect(editorSceneBusy(store)).toBe(false);
    expect(r4(tOf(store, 'vc').r)).toEqual([0, 200, 0]);
    undoEditorScene(store);
    expect(tOf(store, 'vc').r).toEqual([0, 170, 0]);
    vi.useRealTimers();
  });

  it('a piloted child is written in its parent space, continuing past 180 there', () => {
    const { store, pilot } = setup();
    // the parent 'p' is turned 90 deg about +y: a child yaw of 170 looks along world yaw 260
    setEntityValue(store, 'child', ['transform', 'r'], [0, 170, 0]);
    startPilot(pilot, 'child');
    navPilot(pilot, 'press');
    const eye: V3 = [3, 0, 0]; // the child's world position: (2, 0, 0) + R(90 y) (0, 0, 1)
    for (let y = 262; y <= 290; y += 2) framePilot(pilot, camYaw(eye, y));
    expect(r4(tOf(store, 'child').r)).toEqual([0, 200, 0]);
    navPilot(pilot, 'release');
    vi.advanceTimersByTime(600);
    expect(r4(tOf(store, 'child').r)).toEqual([0, 200, 0]);
    vi.useRealTimers();
  });

  it('a second Align to View starts from the value the first one stored (370 -> 380)', () => {
    const { store } = setup();
    setEntityValue(store, 'cube', ['transform', 'r'], [0, 350, 0]);
    expect(alignToView(store, appSceneRegistry, 'cube', camYaw([1, 2, 3], 10))).toBe(true);
    expect(alignToView(store, appSceneRegistry, 'cube', camYaw([1, 2, 3], 20))).toBe(true);
    expect(r4(tOf(store, 'cube').r)).toEqual([0, 380, 0]);
    undoEditorScene(store);
    expect(r4(tOf(store, 'cube').r)).toEqual([0, 370, 0]);
    vi.useRealTimers();
  });

  it('Align to View writes the triple nearest the stored one (350 -> 370 for a yaw of 10)', () => {
    const { store } = setup();
    setEntityValue(store, 'cube', ['transform', 'r'], [0, 350, 0]);
    expect(alignToView(store, appSceneRegistry, 'cube', camYaw([1, 2, 3], 10))).toBe(true);
    expect(r4(tOf(store, 'cube').r)).toEqual([0, 370, 0]);
    undoEditorScene(store);
    expect(tOf(store, 'cube').r).toEqual([0, 350, 0]);
    vi.useRealTimers();
  });
});

describe('Main Camera Live lock (C402)', () => {
  it('Live names a shot: no Pilot / Align to View on the Main Camera (the note); Live empty: both work', () => {
    const { store, pilot } = setup();
    const main = ent(
      'main',
      roleSpec('camera', undefined, data('camera', undefined, { live: 'vc' })),
    );
    // the rendering Camera first in hierarchy order
    store.doc.scene = { ...store.doc.scene, entities: [main, ...store.doc.scene.entities] };
    const sc = () => store.doc.scene;
    const note = 'Live: vc drives the camera';
    expect(pilotTargetOf(sc(), appSceneRegistry, 'main')).toEqual({ ok: false, reason: note });
    expect(startPilot(pilot, 'main')).toBe(false);
    expect(alignToView(store, appSceneRegistry, 'main', camAt([1, 2, 3], [1, 2, 0]))).toBe(false);
    expect(pilotTargetOf(sc(), appSceneRegistry, 'vc').ok).toBe(true); // the shot itself moves
    // Live cleared: Pilot looks through the Main Camera (its lens), Align moves it
    setEntityValue(store, 'main', rolePathOf('camera', 'live'), null);
    expect(pilotTargetOf(sc(), appSceneRegistry, 'main')).toEqual({ ok: true, fov: 40 });
    expect(startPilot(pilot, 'main')).toBe(true);
    // Live set while piloting: the pilot leaves (the camera is the shot's now)
    setEntityValue(store, 'main', rolePathOf('camera', 'live'), 'vc');
    scenePilot(pilot);
    expect(pilot.id).toBeNull();
    setEntityValue(store, 'main', rolePathOf('camera', 'live'), null);
    expect(alignToView(store, appSceneRegistry, 'main', camAt([1, 2, 3], [1, 2, 0]))).toBe(true);
    expect(r6(tOf(store, 'main').t)).toEqual([1, 2, 3]);
    vi.useRealTimers();
  });
});

describe('rotate gizmo on the document (G401)', () => {
  it('dragging the Y ring turns a directional light about world Y: one undo step; cancel restores', () => {
    const sun: Entity = {
      ...ent('sun', roleSpec('light', 'directional', data('light', 'directional'))),
      transform: { t: [0, 0, 0], r: rotationFromZ([0, 0, 1]), s: [1, 1, 1] },
    };
    const store = createEditorScene('main', scene(sun));
    const view = invert(lookAtCameraToWorld([0.001, 6, 0], [0, 0, 0]));
    const proj = composeTRS([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    // a real perspective: 40 deg, 16:9
    const f = 1 / Math.tan((20 * Math.PI) / 180);
    const p = Array.from(proj);
    p[0] = f / (16 / 9);
    p[5] = f;
    p[10] = -1;
    p[11] = -1;
    p[14] = -0.1;
    p[15] = 0;
    const vc = createViewCamera(
      { view: Array.from(view), proj: p, width: 800, height: 450 },
      800,
      450,
    )!;
    const worlds = sceneWorlds(store.doc.scene, store.doc.runtime);
    const t = gizmoTargetOf(store.doc.scene, worlds, 'sun', 'world')!;
    const g = rotateLayout(vc, t.position, WORLD_BASIS)!;
    const ry = g.rings.find((r) => r.handle === 'ry')!;
    const R = g.worldRadius;
    const ptAt = (a: number) => {
      const s = createViewCamera(
        { view: Array.from(view), proj: p, width: 800, height: 450 },
        800,
        450,
      )!;
      const w: V3 = [R * Math.sin(a), 0, R * Math.cos(a)];
      const c = (() => {
        const m = s.viewProj;
        const x = m[0]! * w[0] + m[4]! * w[1] + m[8]! * w[2] + m[12]!;
        const y = m[1]! * w[0] + m[5]! * w[1] + m[9]! * w[2] + m[13]!;
        const ww = m[3]! * w[0] + m[7]! * w[1] + m[11]! * w[2] + m[15]!;
        return { x: ((x / ww + 1) / 2) * 800, y: ((1 - y / ww) / 2) * 450 };
      })();
      return c;
    };
    const undo0 = store.doc.undo.length;
    const a0 = ptAt(0);
    const m = beginGizmoRotate(store, t, ry, vc, screenRay(vc, a0.x, a0.y)!, a0, worlds)!;
    for (let a = 0.1; a <= Math.PI / 2 + 1e-9; a += 0.1) {
      const q = ptAt(a);
      m.update(screenRay(vc, q.x, q.y)!, null, q);
    }
    const q = ptAt(Math.PI / 2);
    m.update(screenRay(vc, q.x, q.y)!, { step: 0.25, space: 'world' }, q); // snap: 90 = 6 x 15
    m.end();
    expect(store.doc.undo.length).toBe(undo0 + 1);
    const w = sceneWorlds(store.doc.scene, store.doc.runtime).get('sun')!;
    // +Z turned 90 deg about +Y = +X; the light now shines along -X
    expect(r6(actorLook(w)!.forward)).toEqual([-1, 0, 0]);
    expect(tOf(store as never, 'sun').t).toEqual([0, 0, 0]);
    undoEditorScene(store);
    expect(r6(tOf(store as never, 'sun').r)).toEqual(r6(rotationFromZ([0, 0, 1])));
    // Escape: cancel restores, nothing recorded
    const grab = ringGrabPoint(ry)!;
    const m2 = beginGizmoRotate(store, t, ry, vc, screenRay(vc, grab.x, grab.y)!, grab, worlds)!;
    const to = { x: grab.x + ROTATE.radiusPx, y: grab.y };
    m2.update(screenRay(vc, to.x, to.y)!, null, to);
    m2.cancel();
    expect(r6(tOf(store as never, 'sun').r)).toEqual(r6(rotationFromZ([0, 0, 1])));
    expect(store.doc.undo.length).toBe(undo0);
  });
});

describe('Pilot follows the timeline hold (RR2 L1, 0031 U9 a)', () => {
  it('the timeline takes the camera mid-Pilot: the Pilot stops and keeps the reason; a restart clears it', () => {
    let held: { id: string; fields: string[] }[] | undefined;
    const { store, pilot } = setup({ timelineHeld: () => held });
    expect(startPilot(pilot, 'vc')).toBe(true);
    expect(pilot.stopReason).toBeNull();
    held = [{ id: 'vc', fields: ['transform.t'] }];
    scenePilot(pilot);
    expect(pilot.id).toBeNull();
    expect(pilot.stopReason).toBe('Driven by timeline: position');
    expect(startPilot(pilot, 'vc')).toBe(false);
    held = undefined;
    expect(startPilot(pilot, 'vc')).toBe(true);
    expect(pilot.stopReason).toBeNull();
    // mid-gesture: committed, then stopped
    navPilot(pilot, 'press');
    framePilot(pilot, camAt([0.5, 1, 4], [0.5, 1, 0]));
    held = [{ id: 'vc', fields: ['transform.t'] }];
    scenePilot(pilot);
    expect(pilot.id).toBeNull();
    expect(editorSceneBusy(store)).toBe(false);
    vi.useRealTimers();
  });
});
