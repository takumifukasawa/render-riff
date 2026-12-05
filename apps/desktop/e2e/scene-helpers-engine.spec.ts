// SV02b (decision 0018 addendum "SV02 look and rollout"): with the development flag
// RENDER_RIFF_ENGINE_GIZMOS=1 the light / camera helpers are drawn by the engine's anti-aliased
// line renderer in the Scene view only:
//  - a selected point light's range circles are in the Scene view's `encoded` target at the
//    selection colour (computed in the output from its scene mirror + the editor's state, with
//    the camera the frame is drawn with);
//  - the game view (= Game view tab and output) never plans the helper pass;
//  - a real object in front hides them (depth test against the view's depth);
//  - the toolbar's Gizmos toggle hides them.
// SV02h: a camera frustum's near / far planes get a faint fill (in the Scene view's `encoded`,
// hidden behind a real object: depth-tested), the far side capped by the Scene view's distance.
import type { Page } from '@playwright/test';
import { actorDefaultData, sceneRegistry, type Entity, type SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rgbaOf } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';

type Vec3 = [number, number, number];
type Rgb = readonly [number, number, number];

const SELECTION = rgbaOf('selection').slice(0, 3) as unknown as Rgb;
const ABSENT = 0.2;
const TOL = 0.06;

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

/** Smallest max-channel distance to `rgb` in a (2r+1)^2 box of `view`'s `encoded` around `world`. */
async function nearest(
  page: Page,
  view: 'game' | 'scene',
  world: Vec3,
  rgb: Rgb,
  r = 3,
): Promise<number | null> {
  return page.evaluate(
    async ([view, world, rgb, r]) => {
      const t = window.__renderRiffTest!;
      const p = window.__renderRiffStage3!.project(world, view);
      const size = t.graph.json()!.views.find((v) => v.name === view)?.renderSize;
      if (!p || !size || p.distance <= 0) return null;
      const cx = Math.round(p.u * size.width);
      const cy = Math.round(p.v * size.height);
      if (cx < r || cy < r || cx >= size.width - r || cy >= size.height - r) return null;
      const box = await t.graph.read(view, 'encoded', {
        x: cx - r,
        y: cy - r,
        width: 2 * r + 1,
        height: 2 * r + 1,
      });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      let best = Infinity;
      for (let i = 0; i < box.data.length; i += box.channels)
        best = Math.min(
          best,
          Math.max(
            Math.abs(box.data[i + c0]! - rgb[0]),
            Math.abs(box.data[i + 1]! - rgb[1]),
            Math.abs(box.data[i + c2]! - rgb[2]),
          ),
        );
      return best;
    },
    [view, world, rgb, r] as const,
  );
}

/** The best distance over points of the bulb's range circles (null: none on screen). */
async function circles(page: Page, view: 'game' | 'scene', at: Vec3, r: number) {
  const pts: Vec3[] = [
    [at[0] + r, at[1], at[2]],
    [at[0] - r, at[1], at[2]],
    [at[0], at[1], at[2] + r],
    [at[0], at[1], at[2] - r],
    [at[0], at[1] + r, at[2]],
  ];
  let best: number | null = null;
  let seen = 0;
  for (const p of pts) {
    const d = await nearest(page, view, p, SELECTION);
    if (d === null) continue;
    seen++;
    best = best === null ? d : Math.min(best, d);
  }
  return { best, seen };
}

test('SV02b: engine-drawn light helpers in the Scene view only, depth-tested, Gizmos toggle (flag on)', async () => {
  test.setTimeout(240_000);
  const app = await launchApp({ env: { RENDER_RIFF_ENGINE_GIZMOS: '1' } });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect(editor.getByTestId('scene-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });
    await editor.getByTestId('monitor-scene-rate-1').click();

    // a point light with a 1 m range, selected (its range circles are drawn only when selected)
    const at: Vec3 = [0.4, 0.6, 0.4];
    const bulb: Entity = {
      id: 'sv02b-bulb',
      name: 'SV02b bulb',
      parent: null,
      transform: { t: at, r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'light', sub: 'point', data: { color: [1, 1, 1], intensity: 1, range: 1 } },
      components: {},
    };
    await apply(editor, [{ op: 'add', entities: [bulb] }]);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sv02b-bulb').click();
    await activateTab(editor, 'Scene view');
    // the output computed the editor parts for its frames (the flag sent the editor's state)
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts)
          )?.lines.filter((l) => l.color === 'lightSelected').length ?? 0,
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);

    // the scene view looks at the bulb from above / the side
    const look = { target: at, yaw: 0.6, pitch: 0.7, distance: 4 };
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
    await page.waitForTimeout(500);

    // --- the scene view: the circles at the selection colour ------------------------------------
    const scene = await circles(page, 'scene', at, 1);
    console.log(`[sv02b] scene circles ${JSON.stringify(scene)}`);
    expect(scene.seen).toBeGreaterThan(0);
    expect(scene.best!).toBeLessThan(TOL);

    // --- the game view (Game view tab / output): the pass is not planned there ------------------
    const plans = await page.evaluate(() =>
      window.__renderRiffTest!.graph.json()!.views.map((v) => [v.name, v.passes] as const),
    );
    const passesOf = (n: string) => plans.find(([name]) => name === n)?.[1] ?? [];
    expect(passesOf('scene')).toContain('scene-helpers');
    expect(passesOf('game')).not.toContain('scene-helpers');
    const game = await circles(page, 'game', at, 1);
    console.log(`[sv02b] game circles ${JSON.stringify(game)}`);
    if (game.best !== null) expect(game.best).toBeGreaterThan(ABSENT);

    // --- depth test: a real object in front of a circle point hides it ---------------------------
    const front: Vec3 = [at[0] + 1, at[1], at[2]];
    const before = await nearest(page, 'scene', front, SELECTION);
    console.log(`[sv02b] +x point before the cube ${before}`);
    expect(before).not.toBeNull();
    expect(before!).toBeLessThan(TOL);
    const cube: Entity = {
      id: 'sv02b-cube',
      name: 'SV02b cube',
      parent: null,
      transform: { t: front, r: [0, 0, 0, 1], s: [0.5, 0.5, 0.5] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [0, 0, 1] } },
      components: {},
    };
    await apply(editor, [{ op: 'add', entities: [cube] }]);
    await expect
      .poll(async () => await nearest(page, 'scene', front, SELECTION, 2), { timeout: 15_000 })
      .toBeGreaterThan(ABSENT);
    await apply(editor, [{ op: 'remove', id: 'sv02b-cube' }]);
    await expect
      .poll(async () => await nearest(page, 'scene', front, SELECTION), { timeout: 15_000 })
      .toBeLessThan(TOL);

    // --- the Gizmos toggle hides them ------------------------------------------------------------
    const toggle = editor.getByTestId('scene-view-gizmos');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => (await circles(page, 'scene', at, 1)).best, { timeout: 15_000 })
      .toBeGreaterThan(ABSENT);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
  }
});

/** The mean colour of a (2r+1)^2 box of the Scene view's `encoded` around `world` (null: off). */
async function meanAt(page: Page, world: Vec3, r = 2): Promise<Rgb | null> {
  return page.evaluate(
    async ([world, r]) => {
      const t = window.__renderRiffTest!;
      const p = window.__renderRiffStage3!.project(world, 'scene');
      const size = t.graph.json()!.views.find((v) => v.name === 'scene')?.renderSize;
      if (!p || !size || p.distance <= 0) return null;
      const cx = Math.round(p.u * size.width);
      const cy = Math.round(p.v * size.height);
      if (cx < r || cy < r || cx >= size.width - r || cy >= size.height - r) return null;
      const box = await t.graph.read('scene', 'encoded', {
        x: cx - r,
        y: cy - r,
        width: 2 * r + 1,
        height: 2 * r + 1,
      });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      const sum: [number, number, number] = [0, 0, 0];
      const n = box.data.length / box.channels;
      for (let i = 0; i < box.data.length; i += box.channels) {
        sum[0] += box.data[i + c0]!;
        sum[1] += box.data[i + 1]!;
        sum[2] += box.data[i + c2]!;
      }
      return [sum[0] / n, sum[1] / n, sum[2] / n] as const;
    },
    [world, r] as const,
  );
}
const diff = (a: Rgb, b: Rgb) => Math.max(...a.map((v, k) => Math.abs(v - b[k]!)));

test('SV02h: engine-drawn frustum plane fills, far side capped, depth-tested (flag on)', async () => {
  test.setTimeout(240_000);
  const app = await launchApp({ env: { RENDER_RIFF_ENGINE_GIZMOS: '1' } });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect(editor.getByTestId('scene-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });
    await editor.getByTestId('monitor-scene-rate-1').click();

    // the Scene view behind and above a virtual camera that looks down -Z with a 500 m far clip
    const camAt: Vec3 = [0, 3, 0];
    const look = { target: [0, 3, -4] as Vec3, yaw: 0, pitch: 0.35, distance: 9 };
    const eye: Vec3 = [
      look.target[0] + look.distance * Math.cos(look.pitch) * Math.sin(look.yaw),
      look.target[1] + look.distance * Math.sin(look.pitch),
      look.target[2] + look.distance * Math.cos(look.pitch) * Math.cos(look.yaw),
    ];
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
    const vcam: Entity = {
      id: 'sv02h-vcam',
      name: 'SV02h camera',
      parent: null,
      transform: { t: camAt, r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: {
        type: 'virtualCamera',
        data: {
          ...actorDefaultData(sceneRegistry, 'virtualCamera', undefined),
          fov: 50,
          near: 0.3,
          far: 500,
        } as Entity['actor']['data'],
      },
      components: {},
    };
    await apply(editor, [{ op: 'add', entities: [vcam] }]);
    // the output's parts: the camera's near / far fills, the far one capped at 1.5 x the distance
    const CAP = 1.5 * Math.hypot(eye[0] - camAt[0], eye[1] - camAt[1], eye[2] - camAt[2]);
    const farCentre: Vec3 = [camAt[0], camAt[1], camAt[2] - CAP];
    const vcamFills = async () =>
      (
        (await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.fills ?? []
      ).filter((f) => f.color === 'camera');
    await expect
      .poll(
        async () =>
          (await vcamFills()).some((f) =>
            f.points.every((q) => Math.abs(q[2] - farCentre[2]) < 1e-2),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    await page.waitForTimeout(500);

    // --- the far plane's fill is in the picture: brighter than without the camera --------------
    const withCam = await meanAt(page, farCentre);
    expect(withCam).not.toBeNull();
    await apply(editor, [{ op: 'remove', id: 'sv02h-vcam' }]);
    await expect.poll(async () => (await vcamFills()).length, { timeout: 15_000 }).toBe(0);
    await page.waitForTimeout(500);
    const without = (await meanAt(page, farCentre))!;
    console.log(
      `[sv02h] far centre with ${JSON.stringify(withCam)} without ${JSON.stringify(without)}`,
    );
    expect(diff(withCam!, without)).toBeGreaterThan(0.025);
    expect(diff(withCam!, without)).toBeLessThan(0.2); // faint, not opaque

    // --- depth test: a real object between the Scene view and the fill hides it ----------------
    // (behind the camera, on the ray from the Scene view eye to the far centre: no frustum there)
    const t = (eye[2] - 0.5) / (eye[2] - farCentre[2]);
    const blocker: Vec3 = [
      eye[0] + (farCentre[0] - eye[0]) * t,
      eye[1] + (farCentre[1] - eye[1]) * t,
      eye[2] + (farCentre[2] - eye[2]) * t,
    ];
    const cube: Entity = {
      id: 'sv02h-cube',
      name: 'SV02h cube',
      parent: null,
      transform: { t: blocker, r: [0, 0, 0, 1], s: [0.6, 0.6, 0.6] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [0.2, 0.2, 0.8] } },
      components: {},
    };
    await apply(editor, [{ op: 'add', entities: [cube] }]);
    await page.waitForTimeout(800);
    const cubeOnly = (await meanAt(page, farCentre))!;
    await apply(editor, [{ op: 'add', entities: [vcam] }]);
    await expect.poll(async () => (await vcamFills()).length, { timeout: 15_000 }).toBe(2);
    await page.waitForTimeout(800);
    const cubeAndCam = (await meanAt(page, farCentre))!;
    console.log(
      `[sv02h] behind the cube: without ${JSON.stringify(cubeOnly)} with ${JSON.stringify(cubeAndCam)}`,
    );
    expect(diff(cubeAndCam, cubeOnly)).toBeLessThan(0.01);
  } finally {
    await app.close();
  }
});
