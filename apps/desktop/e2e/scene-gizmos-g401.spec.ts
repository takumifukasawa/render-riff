// G401 (decision 0015 "Lights in the Scene view", "Rotate gizmo", addendum Q69): with the real
// mouse in the editor's Scene view tab:
//  - a click on a light's icon selects it (Gizmos off hides the icons);
//  - E = Rotate tool; dragging the Y ring of a directional light (Cmd held: 15 deg snap) turns it
//    about world Y, changes the lit picture, and ONE undo step restores both; Escape mid-drag
//    restores and records nothing;
//  - a selected spot light draws its cone (outer solid, inner dashed); (C402) the Main Camera's frustum
//    is drawn;
//  - Pilot a Virtual Camera: the Scene view looks through it, an orbit drag / a wheel run moves it
//    (one undo step per gesture), Escape leaves; the iPhone Camera cannot be piloted;
//  - Align to View puts the selected actor at the Scene view camera (one undo step).
//  - V606: a ring drag that crosses 180 is stored past 180 (190, not -170); the inspector shows
//    and writes the stored degrees, and 720 typed there is kept and lights the scene like 0.
import type { Page } from '@playwright/test';
import {
  componentDefaultData,
  eulerDegToQuat,
  rotationFromZ,
  sceneRegistry,
  type Entity,
  type SceneOp,
} from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, addIphone, toLayout } from './ui';
import {
  roleSpec,
  type RoleSpec,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';
import type { JsonObject } from '@render-riff/scene';

type Vec3 = [number, number, number];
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
const sceneCam = (p: Page) => p.evaluate(() => window.__renderRiffStage3!.sceneCamera());
const undoDepth = async (p: Page) => (await state(p))!.undoDepth!;
const undo = (p: Page) => p.evaluate(() => window.__renderRiffTest!.scene!.undo!());

/** Light / camera forward (local -Z) of a stored rotation (V605: Euler degrees). */
function forwardOf(r: readonly number[]): Vec3 {
  const [x, y, z, w] = eulerDegToQuat(r);
  // R * (0, 0, 1) = the third column
  const c: Vec3 = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  return [-c[0], -c[1], -c[2]];
}
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Mean sRGB of the Scene view tab's picture around the projection of `w`. */
async function litAt(editor: Page, output: Page, w: Vec3): Promise<number> {
  const p = await output.evaluate((x) => window.__renderRiffStage3!.project(x, 'scene'), w);
  expect(p).not.toBeNull();
  const v = await editor.evaluate(({ u, v }) => window.__renderRiffSceneTab!.sample(u, v, 7), {
    u: p!.u,
    v: p!.v,
  });
  expect(v).not.toBeNull();
  return (v!.rgb[0] + v!.rgb[1] + v!.rgb[2]) / 3;
}

/** A point of the picture at least 40 px from every icon and gizmo handle. */
async function emptyPoint(editor: Page): Promise<Pt> {
  const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
  const busy = [
    ...Object.values(await icons(editor)),
    ...Object.values((await gizmo(editor)).handles ?? {}),
  ];
  for (const fy of [0.85, 0.7, 0.55])
    for (const fx of [0.85, 0.7, 0.3, 0.15]) {
      const p = { x: box.x + box.width * fx, y: box.y + box.height * fy };
      if (busy.every((b) => Math.hypot(b.x - p.x, b.y - p.y) > 40)) return p;
    }
  throw new Error('no empty point in the picture');
}

async function drag(p: Page, from: Pt, to: Pt, o: { escape?: boolean; steps?: number } = {}) {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  const n = o.steps ?? 12;
  for (let i = 1; i <= n; i++)
    await p.mouse.move(from.x + ((to.x - from.x) * i) / n, from.y + ((to.y - from.y) * i) / n);
  if (o.escape) await p.keyboard.press('Escape');
  await p.mouse.up();
}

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

test.describe.configure({ mode: 'serial' });

test('G401: icons select, rotate gizmo on a light (one undo step), spot cone, Pilot, Align to View', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, page: output } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');

    // a cube lit only by our directional light (ambient off), the scene camera fixed on it
    const d0 = norm([0, -0.5, -1]); // shines onto the cube's +Z face (the camera sees it)
    await apply(editor, [
      { op: 'remove', id: 'sun' },
      {
        op: 'add',
        entities: [
          {
            ...entity('g-cube', roleSpec('mesh', 'cube', data('mesh', 'cube')), [0, 0.75, 0]),
            transform: { t: [0, 0.75, 0], r: rot(), s: [1.5, 1.5, 1.5] },
          },
          entity(
            'g-sun',
            roleSpec('light', 'directional', data('light', 'directional')),
            [-1.6, 2.2, 0.6],
            rotationFromZ([-d0[0], -d0[1], -d0[2]]),
          ),
        ],
      },
    ]);
    await output.evaluate(() => {
      window.__renderRiffStage3!.setLighting({ ambient: 0 });
      // SV02g: aimed a little higher than before (0.6) so the sun's icon stays below the tab's
      // toolbar, which wraps to a second row in this 700 px tab since the Scale button was added
      window.__renderRiffStage3!.setViewCamera('scene', {
        target: [0, 1, 0],
        yaw: 0.6,
        pitch: 0.35,
        distance: 6,
      });
    });
    await expect.poll(async () => (await icons(editor))['g-sun'] ?? null).not.toBeNull();

    // --- icons: one per non-mesh actor, none for the cube; Gizmos off hides them ---------------
    const ic = await icons(editor);
    expect(ic['g-cube']).toBeUndefined();
    expect(ic['grid']).toBeDefined();
    await editor.getByTestId('scene-view-gizmos').click();
    await expect.poll(async () => Object.keys(await icons(editor)).length).toBe(0);
    await editor.getByTestId('scene-view-gizmos').click();
    await expect.poll(async () => (await icons(editor))['g-sun'] ?? null).not.toBeNull();

    // --- click the light's icon: selects it (the gizmo is on it) --------------------------------
    const sunIcon = (await icons(editor))['g-sun']!;
    // not under the toolbar (a click there would press a button, not the icon)
    const bar = (await editor.getByTestId('scene-view-toolbar').boundingBox())!;
    expect(sunIcon.y > bar.y + bar.height + 8 || sunIcon.x > bar.x + bar.width + 8).toBe(true);
    await editor.mouse.click(sunIcon.x, sunIcon.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('g-sun');
    await expect(editor.getByTestId('scene-view')).toBeFocused();

    // --- E = Rotate tool (W back), rings drawn ---------------------------------------------------
    await editor.keyboard.press('e');
    await expect(editor.getByTestId('scene-view-tool-rotate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(async () => (await gizmo(editor)).handles?.ry ?? null).not.toBeNull();
    expect((await gizmo(editor)).tool).toBe('rotate');

    // --- Y ring drag with Cmd held: about world Y, 15 deg steps, the picture changes ------------
    const face: Vec3 = [0, 0.75, 0.76];
    const lit0 = await litAt(editor, output, face);
    const r0 = (await entityOf(output, 'g-sun'))!.transform.r;
    const depth0 = await undoDepth(editor);
    const ry = (await gizmo(editor)).handles!.ry!;
    await editor.keyboard.down('ControlOrMeta');
    await drag(editor, ry, { x: ry.x + 140, y: ry.y + 10 }, { steps: 14 });
    await editor.keyboard.up('ControlOrMeta');
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).not.toEqual(r0);
    const r1 = (await entityOf(output, 'g-sun'))!.transform.r;
    const f0 = forwardOf(r0);
    const f1 = forwardOf(r1);
    console.log(`[g401] ry drag forward ${JSON.stringify(f0)} -> ${JSON.stringify(f1)}`);
    expect(f1[1]).toBeCloseTo(f0[1], 5); // about world Y: the height of the direction is kept
    const turn = (Math.atan2(f1[0], f1[2]) - Math.atan2(f0[0], f0[2])) * (180 / Math.PI);
    const steps = turn / 15;
    expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-3);
    expect(Math.round(steps)).not.toBe(0);
    expect(await undoDepth(editor)).toBe(depth0 + 1);
    expect((await entityOf(output, 'g-sun'))!.transform.t).toEqual([-1.6, 2.2, 0.6]);
    await expect
      .poll(async () => Math.abs((await litAt(editor, output, face)) - lit0), { timeout: 10_000 })
      .toBeGreaterThan(8);
    // one undo step: rotation and picture back
    expect(await undo(editor)).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).toEqual(r0);
    await expect
      .poll(async () => Math.abs((await litAt(editor, output, face)) - lit0), { timeout: 10_000 })
      .toBeLessThan(3);
    expect(await undoDepth(editor)).toBe(depth0);

    // --- Escape mid-drag: back to where it was, nothing recorded --------------------------------
    const ry2 = (await gizmo(editor)).handles!.ry!;
    await editor.mouse.move(ry2.x, ry2.y);
    await editor.mouse.down();
    for (let i = 1; i <= 8; i++) await editor.mouse.move(ry2.x + i * 12, ry2.y + i);
    await expect.poll(async () => (await entityOf(editor, 'g-sun'))!.transform.r).not.toEqual(r0);
    expect((await gizmo(editor)).active).toBe('ry');
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).toEqual(r0);
    expect(await undoDepth(editor)).toBe(depth0);
    // --- V606: a drag through 180 continues past it (the triple nearest the last one written) -----
    // the same drag turns the yaw by `turn` again (world Y ring: Ry(t) * Ry(y) Rx Rz = yaw + t);
    // start 5 deg short of 180 on the side the drag goes, so it crosses 180
    const side = Math.sign(turn);
    const rStart: Vec3 = [r0[0]!, side * 175, r0[2]!];
    await apply(editor, [{ op: 'set', id: 'g-sun', path: ['transform', 'r'], value: rStart }]);
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).toEqual(rStart);
    const depth1 = await undoDepth(editor);
    const ry3 = (await gizmo(editor)).handles!.ry!;
    await editor.keyboard.down('ControlOrMeta');
    await drag(editor, ry3, { x: ry3.x + 140, y: ry3.y + 10 }, { steps: 14 });
    await editor.keyboard.up('ControlOrMeta');
    await expect
      .poll(async () => (await entityOf(output, 'g-sun'))!.transform.r)
      .not.toEqual(rStart);
    const rPast = (await entityOf(output, 'g-sun'))!.transform.r;
    console.log(`[g401] drag through 180: ${JSON.stringify(rStart)} -> ${JSON.stringify(rPast)}`);
    // e.g. 175 + 15 = 190, not -170: written on the same side, past 180
    expect(rPast[1]! * side).toBeGreaterThan(180);
    expect(rPast[1]!).toBeCloseTo(side * 175 + turn, 3);
    expect(rPast[0]!).toBeCloseTo(rStart[0], 3);
    expect(rPast[2]!).toBeCloseTo(rStart[2], 3);
    expect(await undoDepth(editor)).toBe(depth1 + 1);
    // undo restores the stored degrees exactly; then the set itself
    expect(await undo(editor)).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).toEqual(rStart);
    expect(await undo(editor)).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'g-sun'))!.transform.r).toEqual(r0);

    // W = back to the Move tool
    await editor.keyboard.press('w');
    await expect(editor.getByTestId('scene-view-tool-move')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(async () => (await gizmo(editor)).handles?.x ?? null).not.toBeNull();

    // --- spot light: the cone is drawn when it is selected ---------------------------------------
    await apply(editor, [
      {
        op: 'add',
        entities: [
          entity(
            'g-spot',
            roleSpec('light', 'spot', data('light', 'spot', { range: 3 })),
            [1.6, 2.4, 0.8],
            rotationFromZ([0, 1, 0]),
          ),
        ],
      },
    ]);
    await expect.poll(async () => (await icons(editor))['g-spot'] ?? null).not.toBeNull();
    expect((await helpers(editor)).dashed).toBe(4); // G402: the Main Camera frustum's far plane
    const spotIcon = (await icons(editor))['g-spot']!;
    await editor.mouse.click(spotIcon.x, spotIcon.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('g-spot');
    const hs = await helpers(editor);
    console.log(`[g401] helpers with the spot selected ${JSON.stringify(hs)}`);
    expect(hs.dashed).toBe(64 + 4 + 4); // the inner cone + the Main Camera frustum's far plane
    expect(hs.lightSelected).toBeGreaterThanOrEqual(2 * (64 + 4)); // outer + inner (+ its arrow)
    // C402: the default scene has no shot (Live empty): no live frustum; the Main Camera's is drawn
    expect(hs.cameraLive).toBe(0);
    expect(hs.cameraMain).toBe(14);

    // --- Pilot a Virtual Camera --------------------------------------------------------------------
    const pvcAt: Vec3 = [-1, 1.6, 1];
    await apply(editor, [
      {
        op: 'add',
        entities: [
          entity(
            'g-vcam',
            roleSpec('virtualCamera', undefined, data('virtualCamera', undefined, { fov: 50 })),
            pvcAt,
            rotationFromZ(norm([pvcAt[0], pvcAt[1] - 0.6, pvcAt[2]])),
          ),
        ],
      },
    ]);
    await expect.poll(async () => (await icons(editor))['g-vcam'] ?? null).not.toBeNull();
    const vIcon = (await icons(editor))['g-vcam']!;
    await editor.mouse.click(vIcon.x, vIcon.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('g-vcam');
    await expect(editor.getByTestId('scene-view-pilot')).toBeEnabled();
    await editor.getByTestId('scene-view-pilot').click();
    await expect.poll(() => pilotId(editor)).toBe('g-vcam');
    await expect(editor.getByTestId('scene-view-pilot')).toHaveAttribute('aria-pressed', 'true');
    // the Scene view looks through it: its eye at the camera
    await expect
      .poll(async () => {
        const c = (await sceneCam(output))!;
        return Math.hypot(c[12]! - pvcAt[0], c[13]! - pvcAt[1], c[14]! - pvcAt[2]);
      })
      .toBeLessThan(1e-3);
    // the piloted camera has no gizmo / icon of its own
    await expect.poll(async () => (await icons(editor))['g-vcam'] ?? null).toBeNull();
    expect((await gizmo(editor)).target).toBeNull();

    // an orbit drag moves it: ONE undo step for the whole drag
    const pd0 = await undoDepth(editor);
    const authoredR = (await entityOf(output, 'g-vcam'))!.transform.r;
    const e0 = await emptyPoint(editor);
    await editor.getByTestId('scene-view').focus();
    await drag(editor, e0, { x: e0.x - 90, y: e0.y - 20 }, { steps: 15 });
    await expect.poll(() => undoDepth(editor), { timeout: 5_000 }).toBe(pd0 + 1);
    // G402: a drag looks in place (rotation changes, the position stays); the wheel dollies
    const moved = (await entityOf(output, 'g-vcam'))!.transform.t;
    const turned = (await entityOf(output, 'g-vcam'))!.transform.r;
    console.log(`[g401] pilot drag ${JSON.stringify(pvcAt)} -> ${JSON.stringify(moved)}`);
    expect(
      Math.hypot(moved[0]! - pvcAt[0], moved[1]! - pvcAt[1], moved[2]! - pvcAt[2]),
    ).toBeLessThan(1e-4);
    expect(forwardOf(turned).some((v, i) => Math.abs(v - forwardOf(authoredR)[i]!) > 0.05)).toBe(
      true,
    );
    // its transform is where the Scene view camera is
    const c1 = (await sceneCam(output))!;
    expect(Math.hypot(c1[12]! - moved[0]!, c1[13]! - moved[1]!, c1[14]! - moved[2]!)).toBeLessThan(
      1e-3,
    );
    // a run of wheel steps = one more step
    await editor.mouse.move(e0.x, e0.y);
    for (let i = 0; i < 4; i++) {
      await editor.mouse.wheel(0, -60);
      await editor.waitForTimeout(40);
    }
    await expect.poll(() => undoDepth(editor), { timeout: 5_000 }).toBe(pd0 + 2);
    await editor.waitForTimeout(600);
    expect(await undoDepth(editor)).toBe(pd0 + 2);
    // undo the wheel run, then the drag: back where it was authored (the view follows)
    expect(await undo(editor)).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'g-vcam'))!.transform.t).toEqual(moved);
    expect(await undo(editor)).toBe(true);
    await expect.poll(async () => (await entityOf(output, 'g-vcam'))!.transform.t).toEqual(pvcAt);
    await expect
      .poll(async () => {
        const c = (await sceneCam(output))!;
        return Math.hypot(c[12]! - pvcAt[0], c[13]! - pvcAt[1], c[14]! - pvcAt[2]);
      })
      .toBeLessThan(1e-3);
    // Escape leaves
    await editor.getByTestId('scene-view').focus();
    await editor.keyboard.press('Escape');
    await expect.poll(() => pilotId(editor)).toBeNull();
    await expect(editor.getByTestId('scene-view-pilot')).toHaveAttribute('aria-pressed', 'false');

    // --- the iPhone Camera cannot be piloted (runtime-driven) --------------------------------------
    // S401: the default scene has no iPhone Camera: add it
    await addIphone(editor, output);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-iphone-camera').click();
    await activateTab(editor, 'Scene view');
    await expect(editor.getByTestId('scene-view-pilot')).toBeDisabled();
    await expect(editor.getByTestId('scene-view-pilot')).toHaveAttribute(
      'data-tip',
      /iPhone Camera/,
    );
    await expect(editor.getByTestId('scene-view-align')).toBeDisabled();

    // --- Align to View: the cube goes to the Scene view camera (one undo step) ---------------------
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-g-cube').click();
    await activateTab(editor, 'Scene view');
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'))
      .toBe('live');
    const ad0 = await undoDepth(editor);
    const cam = (await sceneCam(output))!;
    await editor.getByTestId('scene-view-align').click();
    await expect.poll(() => undoDepth(editor)).toBe(ad0 + 1);
    const cube = (await entityOf(output, 'g-cube'))!.transform;
    expect(
      Math.hypot(cube.t[0]! - cam[12]!, cube.t[1]! - cam[13]!, cube.t[2]! - cam[14]!),
    ).toBeLessThan(1e-3);
    expect(cube.s).toEqual([1.5, 1.5, 1.5]);
    expect(await undo(editor)).toBe(true);
    await expect
      .poll(async () => (await entityOf(output, 'g-cube'))!.transform.t)
      .toEqual([0, 0.75, 0]);

    // --- V606: the inspector shows and writes the stored degrees; 720 renders like 0 -----------
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-g-sun').click();
    const typeRotY = async (v: string) => {
      const f = editor.getByTestId('inspector-transform-rotation-y');
      await f.click();
      await expect(f).toHaveAttribute('data-typing', 'true');
      await editor.keyboard.type(v);
      await editor.keyboard.press('Enter');
      await expect(f).not.toHaveAttribute('data-typing', 'true');
    };
    const lightData = async () =>
      (await output.evaluate(() => window.__renderRiffStage3!.lights())).data;
    const sunR = async () => (await entityOf(output, 'g-sun'))!.transform.r;
    const id0 = await undoDepth(editor);
    const close4 = (a: readonly number[], b: readonly number[]) =>
      a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 1e-4);
    await typeRotY('30');
    await expect.poll(sunR).toEqual([r0[0], 30, r0[2]]);
    await output.waitForTimeout(300);
    const at30 = await lightData();
    await typeRotY('0');
    await expect.poll(sunR).toEqual([r0[0], 0, r0[2]]);
    await expect.poll(async () => close4(await lightData(), at30)).toBe(false);
    await output.waitForTimeout(300);
    const at0 = await lightData();
    await typeRotY('720');
    await expect.poll(sunR).toEqual([r0[0], 720, r0[2]]);
    await expect(editor.getByTestId('inspector-transform-rotation-y')).toHaveAttribute(
      'aria-valuenow',
      '720',
    );
    expect(await undoDepth(editor)).toBe(id0 + 3);
    await output.waitForTimeout(300);
    const at720 = await lightData();
    console.log(`[g401] light at 0: ${JSON.stringify(at0)}; at 720: ${JSON.stringify(at720)}`);
    expect(close4(at720, at0)).toBe(true);
    // undo restores the stored degrees exactly
    expect(await undo(editor)).toBe(true);
    await expect.poll(sunR).toEqual([r0[0], 0, r0[2]]);
    expect(await undo(editor)).toBe(true);
    await expect.poll(sunR).toEqual([r0[0], 30, r0[2]]);
    expect(await undo(editor)).toBe(true);
    await expect.poll(sunR).toEqual(r0);
  } finally {
    await app.close();
  }
});
