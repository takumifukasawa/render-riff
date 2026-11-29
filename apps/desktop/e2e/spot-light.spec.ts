// A402 (decision 0015 "Implemented (A402)"): the Light sub-type Spot.
//  - a spot light aimed at a floor lights the pixels inside its cone and not outside it; the
//    readback (`graph.sample` of `scene`, ambient off) matches the CPU reference (render-graph
//    `directRadiance` x `pointFalloff` x `spotConeFactor`) at the cone's centre and in the
//    penumbra;
//  - the inspector sub-type dropdown switches Spot <-> Directional / Point (one undo step each,
//    shared values kept, the rest reset) and the Add menu has Light > Spot;
//  - a spot light survives an app restart.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { rotationFromZ, type Entity, type SceneOp } from '@render-riff/scene';
import { srgbToLinear } from '@render-riff/gpu-pass';
import { directRadiance, pointFalloff, spotConeFactor } from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';

type Vec3 = [number, number, number];
type Rgba = [number, number, number, number];

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const FLOOR_COLOR: Vec3 = [0.8, 0.7, 0.6];
const SPOT = {
  color: [1, 1, 1] as Vec3,
  intensity: 12,
  range: 10,
  innerAngle: 0.3,
  outerAngle: 0.6,
};
const SPOT_HEIGHT = 2;

const floor = (): Entity => ({
  id: 'floor',
  name: 'floor',
  parent: null,
  // top face at y = 0 (a 12 x 0.1 x 12 slab; the cube is unit-sized before scaling)
  transform: { t: [0, -0.05, 0], r: [0, 0, 0, 1], s: [12, 0.1, 12] },
  actor: { type: 'mesh', sub: 'cube', data: { color: FLOOR_COLOR } },
  components: {},
});

const spotEntity = (id: string, t: Vec3): Entity => ({
  id,
  name: id,
  parent: null,
  // shines along local -Z: the +Z axis points to the light, so aim +Z up to shine down
  transform: { t, r: rotationFromZ([0, 1, 0]), s: [1, 1, 1] },
  actor: { type: 'light', sub: 'spot', data: { ...SPOT, castShadows: false } },
  components: {},
});

test.describe.configure({ mode: 'serial' });

test('A402: a spot light lights the floor inside its cone (CPU reference) and not outside; sub-type round trip', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // only the spot lights the floor: no sun, no ground grid, no ambient
    await apply(editor, [
      { op: 'remove', id: 'sun' },
      { op: 'remove', id: 'grid' },
      { op: 'add', entities: [floor(), spotEntity('spot', [0, SPOT_HEIGHT, 0])] },
    ]);
    await page.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 0 }));
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.lights())).count)
      .toBe(1);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);
    const light = await page.evaluate(() => window.__renderRiffStage3!.lights());
    expect(light.data[3]).toBe(2); // LIGHT_KIND_SPOT
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];

    /** Mean of a 5x5 box of `scene` in the game view at the projection of `w`. */
    const sample = async (w: Vec3): Promise<Rgba> =>
      page.evaluate(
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
    /** CPU reference of the floor point `p` (y = 0) lit by the spot. */
    const reference = (p: Vec3): Vec3 => {
      const toL: Vec3 = [-p[0], SPOT_HEIGHT - p[1], -p[2]];
      const d = Math.hypot(...toL);
      const l: Vec3 = [toL[0] / d, toL[1] / d, toL[2] / d];
      const k = SPOT.intensity * pointFalloff(d, SPOT.range) * spotConeFactor(l[1], 0.3, 0.6);
      const v: Vec3 = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]];
      return directRadiance(
        { albedo: FLOOR_COLOR.map(srgbToLinear) as unknown as Vec3, roughness: 0.5, metallic: 0 },
        [0, 1, 0],
        v,
        { l, e: [k, k, k] },
      );
    };
    await page.waitForTimeout(300);

    // cone centre, mid penumbra (atan(r / 2) = 0.45 -> r = 1.0), outside (atan(r / 2) = 0.9)
    const inside: Vec3 = [0, 0, 0];
    const penumbra: Vec3 = [0.6, 0, -0.8]; // r = 1.0
    const outside: Vec3 = [1.6, 0, -1.6]; // r = 2.26 > outer reach 1.37
    const [sIn, sPen, sOut] = [await sample(inside), await sample(penumbra), await sample(outside)];
    const [rIn, rPen, rOut] = [reference(inside), reference(penumbra), reference(outside)];
    console.log(`[a402] inside ${sIn} ref ${rIn}; penumbra ${sPen} ref ${rPen}; outside ${sOut}`);
    expect(rOut[0]).toBe(0);
    expect(rPen[0]).toBeGreaterThan(0);
    expect(rPen[0]).toBeLessThan(rIn[0]);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sIn[i]! - rIn[i]!) / rIn[i]!).toBeLessThan(0.03);
      expect(Math.abs(sPen[i]! - rPen[i]!) / rPen[i]!).toBeLessThan(0.04);
      expect(sOut[i]!).toBeLessThan(rIn[i]! * 0.01); // no light outside the cone (ambient off)
    }
    expect(sPen[0]).toBeLessThan(sIn[0]);

    // --- inspector: sub-type dropdown + Spot rows ------------------------------------------------
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-spot').click();
    await expect(editor.getByTestId('inspector-actor-sub')).toHaveValue('spot');
    await expect(editor.getByTestId('inspector-light-range')).toBeVisible();
    await expect(editor.getByTestId('inspector-light-outer-angle')).toBeVisible();
    const actor = async () =>
      (await sceneState(page))?.scene.entities.find((e) => e.id === 'spot')?.actor;
    await editor.getByTestId('inspector-actor-sub').selectOption('directional');
    await expect.poll(async () => (await actor())?.sub).toBe('directional');
    expect((await actor())?.data['intensity']).toBe(SPOT.intensity); // shared value kept
    expect((await actor())?.data['range']).toBeUndefined(); // the rest reset
    await expect(editor.getByTestId('inspector-light-range')).toHaveCount(0);
    await editor.getByTestId('inspector-actor-sub').selectOption('spot');
    await expect.poll(async () => (await actor())?.sub).toBe('spot');
    expect((await actor())?.data['intensity']).toBe(SPOT.intensity);
    expect((await actor())?.data['range']).toBe(10); // default
    await editor.getByTestId('inspector-actor-sub').selectOption('point');
    await expect.poll(async () => (await actor())?.sub).toBe('point');
    // three switches = three undo steps back to the authored spot
    for (let i = 0; i < 3; i++)
      expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    await expect.poll(async () => (await actor())?.data['range']).toBe(10);
    expect((await actor())?.sub).toBe('spot');
    expect((await actor())?.data['outerAngle']).toBe(SPOT.outerAngle);

    // Add menu: Light > Spot
    await editor.getByTestId('hierarchy-add').click();
    await editor.getByTestId('hierarchy-add-spot-light').click();
    await expect
      .poll(
        async () =>
          (await sceneState(editor))!.scene.entities.filter(
            (e) => e.actor.type === 'light' && e.actor.sub === 'spot',
          ).length,
      )
      .toBe(2);
  } finally {
    await app.close();
  }
});

test('A402: a spot light survives a restart', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-a402-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-a402-sk-')));
  let saved: SceneStateView['scene'] | undefined;
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor } = app.hook;
      await expect
        .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await apply(editor, [{ op: 'add', entities: [spotEntity('spot', [1, 3, 0])] }]);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
      saved = (await sceneState(editor))!.scene;
    } finally {
      await app.close();
    }
    const again = await launchApp({ userData, sketchRoot });
    try {
      await expect
        .poll(async () => (await sceneState(again.hook.editor))?.origin, { timeout: 30_000 })
        .toBe('file');
      const scene = (await sceneState(again.hook.editor))!.scene;
      expect(scene).toEqual(saved);
      expect(scene.entities.find((e) => e.id === 'spot')?.actor).toEqual({
        type: 'light',
        sub: 'spot',
        data: { ...SPOT, castShadows: false },
      });
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
