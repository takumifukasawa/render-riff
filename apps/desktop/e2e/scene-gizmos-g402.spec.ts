// G402 (decision 0015 "Implemented (G402)", addendum Q78-Q80):
//  - Point light Range: the inspector Range row (Point), the lighting falloff (readback beyond
//    the range is 0, with 0 = no limit it is lit again) and the Scene view range sphere
//    (solid at the range, dashed hint at 0);
//  - Pilot navigates in place: RMB drag = look about the actor's own axes (a rolled Virtual
//    Camera keeps its roll, a straight-down light stays straight down after a small yaw), keys
//    move along its axes, one undo step per gesture;
//  - the Main Camera frustum: near / far plane corners where the pose + lens put them, far plane
//    dashed, hidden with Gizmos off; SV02h: with the Scene view close, the far side is drawn at
//    1.5 x the Scene view's distance to the camera (corners on the real edges).
import type { Page } from '@playwright/test';
import {
  componentDefaultData,
  rotationFromQuat,
  eulerDegToQuat,
  rotationFromZ,
  sceneRegistry,
  type Entity,
  type SceneOp,
} from '@render-riff/scene';
import { srgbToLinear } from '@render-riff/gpu-pass';
import { directRadiance, pointFalloff } from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  type RoleSpec,
  roleSubOf,
  roleTypeOf,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';
import type { JsonObject } from '@render-riff/scene';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];
type Pt = { x: number; y: number };

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const entityOf = async (p: Page, id: string) =>
  (await state(p))?.scene.entities.find((e) => e.id === id) ?? null;
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());
const icons = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.icons());
const helpers = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.helpers());
const pilotId = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.pilot());
const undoDepth = async (p: Page) => (await state(p))!.undoDepth!;

const entity = (
  id: string,
  actor: RoleSpec,
  t: Vec3,
  r: Entity['transform']['r'] = rot(),
): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r, s: [1, 1, 1] },
    role: actor,
    components: [],
  });
const data = (type: string, sub?: string, extra: Record<string, unknown> = {}) =>
  ({ ...componentDefaultData(sceneRegistry, type, sub), ...extra }) as JsonObject;

/** The rotation matrix columns of a stored rotation (V605: Euler degrees): right (+X), up (+Y). */
function axesOf(r: readonly number[]): { right: Vec3; up: Vec3; forward: Vec3 } {
  const [x, y, z, w] = eulerDegToQuat(r);
  return {
    right: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    up: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    forward: [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))],
  };
}
const near = (a: readonly number[], b: readonly number[], eps = 1e-4) =>
  a.every((v, i) => Math.abs(v - b[i]!) < eps);

async function openScene(app: Awaited<ReturnType<typeof launchApp>>) {
  const { editor, page: output } = app.hook;
  await expect.poll(async () => (await state(editor))?.origin, { timeout: 30_000 }).toBe('created');
  await toLayout(editor, 'production');
  await activateTab(editor, 'Scene view');
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await expect
    .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
    .toBe('live');
  return { editor, output };
}

async function rmbDrag(p: Page, from: Pt, to: Pt, keys: string[] = []) {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down({ button: 'right' });
  const n = 10;
  for (let i = 1; i <= n; i++)
    await p.mouse.move(from.x + ((to.x - from.x) * i) / n, from.y + ((to.y - from.y) * i) / n);
  for (const k of keys) {
    await p.keyboard.press(k);
    await p.waitForTimeout(30);
  }
  await p.mouse.up({ button: 'right' });
}

test.describe.configure({ mode: 'serial' });

test('G402: Point light Range (inspector, falloff readback, range sphere)', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, output } = await openScene(app);
    const LIGHT = { intensity: 6, height: 1, range: 1.5 };
    const FLOOR: Vec3 = [0.8, 0.7, 0.6];
    await apply(editor, [
      { op: 'remove', id: 'sun' },
      { op: 'remove', id: 'grid' },
      {
        op: 'add',
        entities: [
          {
            ...entity('floor', roleSpec('mesh', 'cube', { color: FLOOR }), [0, -0.05, 0]),
            transform: { t: [0, -0.05, 0], r: rot(), s: [12, 0.1, 12] },
          },
          entity(
            'pt',
            roleSpec(
              'light',
              'point',
              data('light', 'point', {
                intensity: LIGHT.intensity,
                range: LIGHT.range,
              }),
            ),
            [0, LIGHT.height, 0],
          ),
        ],
      },
    ]);
    await output.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 0 }));
    await expect
      .poll(async () => (await output.evaluate(() => window.__renderRiffStage3!.lights())).count)
      .toBe(1);
    await expect
      .poll(async () => (await output.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);
    expect((await output.evaluate(() => window.__renderRiffStage3!.lights())).data[7]).toBe(1.5);
    const c2w = (await output.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];
    const sample = async (w: Vec3) =>
      output.evaluate(
        async ([w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', 'scene', { x, y, width: 5, height: 5 })).mean;
        },
        [w] as const,
      );
    const reference = (p: Vec3, range: number): number => {
      const toL: Vec3 = [-p[0], LIGHT.height - p[1], -p[2]];
      const d = Math.hypot(...toL);
      const l: Vec3 = [toL[0] / d, toL[1] / d, toL[2] / d];
      const k = LIGHT.intensity * pointFalloff(d, range);
      const v: Vec3 = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]];
      return directRadiance(
        { albedo: FLOOR.map(srgbToLinear) as unknown as Vec3, roughness: 0.5, metallic: 0 },
        [0, 1, 0],
        v,
        { l, e: [k, k, k] },
      )[0];
    };
    await output.waitForTimeout(300);
    const inside: Vec3 = [0.4, 0, 0]; // d = 1.08 < 1.5
    const beyond: Vec3 = [1.6, 0, 0]; // d = 1.89 > 1.5
    const [sIn, sOut] = [(await sample(inside))[0]!, (await sample(beyond))[0]!];
    const [rIn, rOut] = [reference(inside, 1.5), reference(beyond, 1.5)];
    console.log(`[g402] range 1.5: inside ${sIn} ref ${rIn}; beyond ${sOut} ref ${rOut}`);
    expect(rOut).toBe(0);
    expect(Math.abs(sIn - rIn) / rIn).toBeLessThan(0.04);
    expect(sOut).toBeLessThan(rIn * 0.01); // readback beyond the range is 0

    // Scene view: the selected point light draws a SOLID sphere (3 circles of 64 segments)
    await expect.poll(async () => (await icons(editor))['pt'] ?? null).not.toBeNull();
    const ic = (await icons(editor))['pt']!;
    await editor.mouse.click(ic.x, ic.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('pt');
    let hs = await helpers(editor);
    expect(hs.lightSelected).toBe(3 * 64);
    expect(hs.dashed).toBe(4); // only the Main Camera frustum's far plane

    // inspector: Range row for Point; edit it to 0 (= no limit): lit beyond again, hint dashed
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-pt').click();
    const range = editor.getByTestId('inspector-light-range');
    await expect(range).toBeVisible();
    const d0 = await undoDepth(editor);
    await range.click();
    await editor.keyboard.type('0');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => roleDataOf(await entityOf(editor, 'pt'))['range']).toBe(0);
    expect(await undoDepth(editor)).toBe(d0 + 1);
    await expect
      .poll(async () => (await output.evaluate(() => window.__renderRiffStage3!.lights())).data[7])
      .toBe(0);
    await output.waitForTimeout(300);
    const sOut0 = (await sample(beyond))[0]!;
    const rOut0 = reference(beyond, 0);
    console.log(`[g402] range 0: beyond ${sOut0} ref ${rOut0}`);
    expect(rOut0).toBeGreaterThan(0);
    expect(Math.abs(sOut0 - rOut0) / rOut0).toBeLessThan(0.05);
    await activateTab(editor, 'Scene view');
    await expect.poll(async () => (await helpers(editor)).dashed).toBe(3 * 64 + 4);
    hs = await helpers(editor);
    expect(hs.lightSelected).toBe(3 * 64);

    // a new Point light defaults to 10 m
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-add').click();
    await editor.getByTestId('hierarchy-add-point-light').click();
    await expect
      .poll(
        async () =>
          (await state(editor))!.scene.entities.filter(
            (e) => roleTypeOf(e) === 'light' && roleSubOf(e) === 'point',
          ).length,
      )
      .toBe(2);
    const added = (await state(editor))!.scene.entities.find(
      (e) => roleSubOf(e) === 'point' && e.id !== 'pt',
    )!;
    expect(roleDataOf(added)['range']).toBe(10);
  } finally {
    await app.close();
  }
});

test('G402: Pilot looks in place and keeps the roll (rolled camera, straight-down light)', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, output } = await openScene(app);
    const roll = (30 * Math.PI) / 180;
    const rolledQ: Quat = [0, 0, Math.sin(roll / 2), Math.cos(roll / 2)];
    const at: Vec3 = [-0.8, 1.2, 1.5];
    await apply(editor, [
      {
        op: 'add',
        entities: [
          entity(
            'r-vcam',
            roleSpec('virtualCamera', undefined, data('virtualCamera', undefined, { fov: 50 })),
            at,
            rotationFromQuat(rolledQ),
          ),
          entity(
            'r-down',
            roleSpec('light', 'directional', data('light', 'directional')),
            [1.2, 2, 0],
            rotationFromZ([0, 1, 0]),
          ),
        ],
      },
    ]);
    await output.evaluate(() =>
      window.__renderRiffStage3!.setViewCamera('scene', {
        target: [0, 0.6, 0],
        yaw: 0.6,
        pitch: 0.35,
        distance: 8,
      }),
    );
    await expect.poll(async () => (await icons(editor))['r-vcam'] ?? null).not.toBeNull();
    await editor.waitForTimeout(600); // the icons follow the moved Scene view camera
    const vIcon = (await icons(editor))['r-vcam']!;
    await editor.mouse.click(vIcon.x, vIcon.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('r-vcam');
    await editor.getByTestId('scene-view-pilot').click();
    await expect.poll(() => pilotId(editor)).toBe('r-vcam');
    // the Scene view camera IS the actor: its right vector (matrix column 0) carries the roll
    await expect
      .poll(async () => {
        const c = (await output.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
        return near([c[0]!, c[1]!, c[2]!], axesOf(rotationFromQuat(rolledQ)).right, 1e-3);
      })
      .toBe(true);
    const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
    const mid: Pt = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.6 };
    await editor.getByTestId('scene-view').focus();

    // RMB drag up / down = pitch about the own right axis: the right vector is exactly kept
    const d0 = await undoDepth(editor);
    const r0 = axesOf((await entityOf(editor, 'r-vcam'))!.transform.r);
    await rmbDrag(editor, mid, { x: mid.x, y: mid.y - 70 });
    await expect.poll(() => undoDepth(editor), { timeout: 5_000 }).toBe(d0 + 1);
    const t1 = (await entityOf(output, 'r-vcam'))!.transform;
    const a1 = axesOf(t1.r);
    console.log(
      `[g402] pitch drag forward ${JSON.stringify(r0.forward)} -> ${JSON.stringify(a1.forward)}`,
    );
    expect(near(a1.right, r0.right)).toBe(true);
    expect(near(a1.forward, r0.forward, 0.05)).toBe(false); // it did look up
    expect(Math.abs(Math.asin(a1.right[1]) - roll)).toBeLessThan(1e-4); // roll still 30 deg
    expect(near(t1.t, at, 1e-4)).toBe(true); // looking does not move it (float32 round trip)

    // yaw + keys (W forward, D right) while RMB is held: the up vector is kept (pure yaw), moved
    await rmbDrag(editor, mid, { x: mid.x + 40, y: mid.y }, ['w', 'w', 'd']);
    await expect.poll(() => undoDepth(editor), { timeout: 5_000 }).toBe(d0 + 2);
    const t2 = (await entityOf(output, 'r-vcam'))!.transform;
    const a2 = axesOf(t2.r);
    expect(near(a2.up, a1.up, 5e-3)).toBe(true); // wasd moves do not rotate; yaw keeps up
    const moved = Math.hypot(t2.t[0]! - at[0], t2.t[1]! - at[1], t2.t[2]! - at[2]);
    expect(moved).toBeGreaterThan(0.2);
    // the Scene view eye is the actor's position
    await expect
      .poll(async () => {
        const c = (await output.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
        return Math.hypot(c[12]! - t2.t[0]!, c[13]! - t2.t[1]!, c[14]! - t2.t[2]!);
      })
      .toBeLessThan(1e-3);
    // undo both gestures: the authored pose is back
    expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'r-vcam'))!.transform.t).toEqual(at);
    await editor.getByTestId('scene-view').focus();
    await editor.keyboard.press('Escape');
    await expect.poll(() => pilotId(editor)).toBeNull();

    // a straight-down light: a small yaw leaves it (nearly) straight down, not levelled to 85 deg
    await output.evaluate(() =>
      window.__renderRiffStage3!.setViewCamera('scene', {
        target: [0, 0.6, 0],
        yaw: 0.6,
        pitch: 0.35,
        distance: 8,
      }),
    );
    await expect.poll(async () => (await icons(editor))['r-down'] ?? null).not.toBeNull();
    await editor.waitForTimeout(600);
    const dIcon = (await icons(editor))['r-down']!;
    await editor.mouse.click(dIcon.x, dIcon.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('r-down');
    await editor.getByTestId('scene-view-pilot').click();
    await expect.poll(() => pilotId(editor)).toBe('r-down');
    await editor.getByTestId('scene-view').focus();
    await rmbDrag(editor, mid, { x: mid.x + 5, y: mid.y }); // 5 px = 0.02 rad
    await expect
      .poll(async () => axesOf((await entityOf(output, 'r-down'))!.transform.r).forward[1])
      .toBeLessThan(-0.99);
    const down = axesOf((await entityOf(output, 'r-down'))!.transform.r).forward;
    console.log(`[g402] straight-down light after a small yaw: forward ${JSON.stringify(down)}`);
    expect(down[1]).toBeGreaterThan(-1.0001);
    expect(Math.abs(down[1])).toBeGreaterThan(Math.cos(0.05)); // within 3 deg, not 5 deg off
    await editor.keyboard.press('Escape');
    await expect.poll(() => pilotId(editor)).toBeNull();
  } finally {
    await app.close();
  }
});

test('G402: the Main Camera frustum (near / far plane corners, dashed far, SV02h far cap, Gizmos off hides)', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, output } = await openScene(app);
    const eye: Vec3 = [0, 2, 6];
    const LENS = { fov: 50, near: 0.5, far: 20 };
    await apply(editor, [
      {
        op: 'add',
        entities: [
          entity(
            'f-vcam',
            roleSpec(
              'virtualCamera',
              undefined,
              data('virtualCamera', undefined, { ...LENS, blendIn: 0 }),
            ),
            eye,
          ),
        ],
      },
      { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: 'f-vcam' },
    ]);
    await expect
      .poll(async () => {
        const c = await output.evaluate(() => window.__renderRiffStage3!.gameCamera());
        return c ? Math.hypot(c[12]! - eye[0], c[13]! - eye[1], c[14]! - eye[2]) : 99;
      })
      .toBeLessThan(1e-3);
    await expect.poll(async () => (await helpers(editor)).cameraMain, { timeout: 15_000 }).toBe(14);
    // SV02h: the drawn far side is capped by the Scene view's distance to the camera (1.5 x it);
    // from 40 m away the cap (60 m) is past the real far, so the real planes are drawn
    await output.evaluate(
      (t) =>
        window.__renderRiffStage3!.setViewCamera('scene', {
          target: t,
          yaw: 0.8,
          pitch: 0.4,
          distance: 40,
        }),
      eye,
    );
    const aspect = await output.evaluate(() => {
      const s = window
        .__renderRiffTest!.graph.json()!
        .views.find((v) => v.name === 'game')!.renderSize;
      return s.width / s.height;
    });
    const th = Math.tan((LENS.fov * Math.PI) / 360);
    const corners = (z: number, dist: number): Vec3[] =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([sx, sy]) => [sx! * dist * th * aspect, eye[1] + sy! * dist * th, z]);
    const readLines = () =>
      editor.evaluate(() => window.__renderRiffSceneTab!.helperLines('cameraMain'));
    // the frame that carries the new lens may arrive a moment after the pose
    await expect
      .poll(async () =>
        (await readLines()).some((l) => Math.abs(l.a[2] - (eye[2] - LENS.far)) < 1e-2),
      )
      .toBe(true);
    const lines = await readLines();
    const has = (p: readonly number[]) =>
      lines.some((l) => near(l.a, p, 2e-3) || near(l.b, p, 2e-3));
    const nearC = corners(eye[2] - LENS.near, LENS.near);
    const farC = corners(eye[2] - LENS.far, LENS.far);
    for (const c of [...nearC, ...farC]) expect(has(c), JSON.stringify(c)).toBe(true);
    // the far rectangle (4 lines on the far plane) is dashed, the near one and the edges are not
    const onFar = lines.filter(
      (l) =>
        Math.abs(l.a[2] - (eye[2] - LENS.far)) < 1e-3 &&
        Math.abs(l.b[2] - (eye[2] - LENS.far)) < 1e-3,
    );
    expect(onFar).toHaveLength(4);
    expect(onFar.every((l) => l.dashed)).toBe(true);
    expect(lines.filter((l) => l.dashed)).toHaveLength(4);
    // projected into the Scene view picture: the near corners are on screen points, the frustum
    // is drawn from the pose the Game view renders (not the Camera actor's own transform)
    const p = await editor.evaluate((w) => window.__renderRiffSceneTab!.clientPoint(w), nearC[0]!);
    expect(p).not.toBeNull();

    // a lens edit moves the planes (far 20 -> 8)
    await apply(editor, [
      { op: 'set', id: 'f-vcam', path: rolePathOf('virtualCamera', 'far'), value: 8 },
    ]);
    await expect
      .poll(async () =>
        (await editor.evaluate(() => window.__renderRiffSceneTab!.helperLines('cameraMain'))).some(
          (l) => Math.abs(l.a[2] - (eye[2] - 8)) < 1e-3,
        ),
      )
      .toBe(true);

    // SV02h: the Scene view 4 m from the camera: the far side is drawn at 1.5 x 4 = 6 m, its
    // corners on the real edges, still dashed; the near plane stays the real one
    await output.evaluate(
      (t) =>
        window.__renderRiffStage3!.setViewCamera('scene', {
          target: t,
          yaw: 0.8,
          pitch: 0.4,
          distance: 4,
        }),
      eye,
    );
    const CAP = 1.5 * 4;
    await expect
      .poll(async () => (await readLines()).some((l) => Math.abs(l.a[2] - (eye[2] - CAP)) < 1e-2))
      .toBe(true);
    const capped = await readLines();
    const hasC = (p: readonly number[]) =>
      capped.some((l) => near(l.a, p, 2e-3) || near(l.b, p, 2e-3));
    for (const c of [...nearC, ...corners(eye[2] - CAP, CAP)])
      expect(hasC(c), JSON.stringify(c)).toBe(true);
    expect(capped.filter((l) => l.dashed)).toHaveLength(4);

    // Gizmos off hides it
    await editor.getByTestId('scene-view-gizmos').click();
    await expect.poll(async () => (await helpers(editor)).cameraMain).toBe(0);
    await editor.getByTestId('scene-view-gizmos').click();
    await expect.poll(async () => (await helpers(editor)).cameraMain).toBe(14);
  } finally {
    await app.close();
  }
});
