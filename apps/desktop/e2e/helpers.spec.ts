// V401 (decision 0015 Q40): editor-only helpers (world axes, capture frustum, helper grid) are
// drawn only in the Scene view, after post and encode:
//  - the game view's `encoded` target has no axis / frustum colour where the helpers would be;
//  - the scene view's `encoded` target has them at their line colours although bloom is at its
//    maximum (nothing before the helpers is allowed to touch them), and a real object in front
//    hides them (depth test against the scene);
//  - the toolbar's Gizmos toggle hides them (and shows them again).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rgbaOf, type PaletteKey } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, addIphone, play, toLayout, withSettings } from './ui';
import { rolePathOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Rgb = readonly [number, number, number];

/** G403: sRGB of the shared editor palette: world axes X / Z and the capture frustum (alpha 1). */
const rgbOf = (key: PaletteKey): Rgb => rgbaOf(key).slice(0, 3) as unknown as Rgb;
const AXIS_X: Rgb = rgbOf('x');
const AXIS_Z: Rgb = rgbOf('z');
const FRUSTUM: Rgb = rgbOf('capture');
const ABSENT = 0.2; // the picture's own colours come no closer than ~0.3
const TOL = 0.06; // 1/16: the 8-bit target, nothing else

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
/**
 * C401: the Main Camera's Live (a scene edit in the editor): the iPhone Camera, or (C402) none =
 * the Main Camera's own view (its Orbit: the old free camera).
 */
async function setLive(editor: Page, output: Page, mode: 'phone' | 'free'): Promise<void> {
  const live = mode === 'phone' ? 'iphone-camera' : null;
  await apply(editor, [
    { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: live },
  ]);
  await expect
    .poll(async () => (await output.evaluate(() => window.__renderRiffStage3!.cameras())).live, {
      timeout: 15_000,
    })
    .toBe(live);
}

/**
 * Smallest max-channel distance between `rgb` and any texel of the `encoded` target of `view` in
 * a (2r+1)^2 box around the projection of `world`; null when the point is not on screen.
 */
async function nearest(
  page: Page,
  view: 'game' | 'scene',
  world: Vec3,
  rgb: Rgb,
  r = 4,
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
      // `encoded` has the canvas format: bgra8unorm texels come back as b, g, r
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

/** Along-axis sample points (metres from the origin) that are on screen: the best distance. */
async function nearestAlong(
  page: Page,
  view: 'game' | 'scene',
  dir: Vec3,
  rgb: Rgb,
): Promise<{ best: number | null; seen: number }> {
  let best: number | null = null;
  let seen = 0;
  for (const t of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    const d = await nearest(page, view, [dir[0] * t, dir[1] * t, dir[2] * t], rgb);
    if (d === null) continue;
    seen++;
    best = best === null ? d : Math.min(best, d);
  }
  return { best, seen };
}

/**
 * A point of the capture frustum (stage3/view/geometry.ts `addFrustum`): image (u, v) (0..1,
 * top-left) at `depth` m in front of the camera, from the game view's camera-to-world and
 * viewProj while it renders through the iPhone Camera (blend 1). SV02R2: the frustum is sampled
 * here, not at its apex: since SV02f the engine draws the actor icons over the lines
 * (helper-pass.ts "the actor icons over the lines"), and the iPhone Camera's icon sits on the apex.
 */
function capturePoint(
  pose: number[],
  viewProj: number[],
  u: number,
  v: number,
  depth: number,
): Vec3 {
  // camera -> clip (column-major)
  const P = Array.from({ length: 16 }, (_, i) => {
    const c = Math.floor(i / 4);
    const r = i % 4;
    let v = 0;
    for (let k = 0; k < 4; k++) v += viewProj[k * 4 + r]! * pose[c * 4 + k]!;
    return v;
  });
  const z = -depth; // the camera looks down -Z
  const nx = 2 * u - 1;
  const ny = 1 - 2 * v; // image v (top-left, down) -> NDC y (up)
  // rows: clip.x - nx * clip.w = 0, clip.y - ny * clip.w = 0, linear in (x, y)
  const row = (r: number, n: number) => [
    P[r]! - n * P[3]!,
    P[4 + r]! - n * P[7]!,
    -((P[8 + r]! - n * P[11]!) * z + (P[12 + r]! - n * P[15]!)),
  ];
  const [a, b, e] = row(0, nx);
  const [c, d, f] = row(1, ny);
  const det = a! * d! - b! * c!;
  const x = (e! * d! - b! * f!) / det;
  const y = (a! * f! - e! * c!) / det;
  return [
    pose[0]! * x + pose[4]! * y + pose[8]! * z + pose[12]!,
    pose[1]! * x + pose[5]! * y + pose[9]! * z + pose[13]!,
    pose[2]! * x + pose[6]! * y + pose[10]! * z + pose[14]!,
  ];
}

test.describe.configure({ mode: 'serial' });

test('V401: helpers only in the scene view, after post (bloom does not touch them), depth-tested, Gizmos toggle', async () => {
  test.setTimeout(300_000);
  // a short looping recording: there is a capture pose, so the frustum exists
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-helpers-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  const app = await launchApp({ userData });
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
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__renderRiffStage3!.sceneCamera()))?.length,
      )
      .toBe(16);
    // P404: the iPhone Camera follows the capture pose only in Play (Edit: its authored pose)
    await play(app.hook);
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.state())).lastFrameId)
      .toBeGreaterThan(5);
    // every frame, at the tab's own size (the scene view otherwise skips every other frame)
    await withSettings(editor, () => editor.getByTestId('monitor-scene-rate-1').click());
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views.some(
          (v) => v.name === 'scene',
        ),
      )
      .toBe(true);
    // bloom at its strongest: every pixel blooms
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({
        'bloom.enabled': true,
        'bloom.threshold': 0,
        'bloom.intensity': 4,
      } as never),
    );
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => ({
      game: window.__renderRiffStage3!.project([0.5, 0, 0], 'game'),
      scene: window.__renderRiffStage3!.project([0.5, 0, 0], 'scene'),
      sizes: window.__renderRiffTest!.graph.json()!.views.map((v) => [v.name, v.renderSize]),
    }));
    console.log(`[v401] ${JSON.stringify(info)}`);

    // the pictures really are bloomed (else "bloom does not touch the helpers" proves nothing)
    const meanGame = (): Promise<number> =>
      page.evaluate(async () => {
        const m = (await window.__renderRiffTest!.graph.sample('game', 'encoded')).mean;
        return m[0] + m[1] + m[2];
      });
    const bloomed = await meanGame();
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false } as never),
    );
    await page.waitForTimeout(300);
    const plain = await meanGame();
    console.log(`[v401] game mean with bloom ${bloomed.toFixed(4)} without ${plain.toFixed(4)}`);
    expect(bloomed).toBeGreaterThan(plain * 1.05);
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({
        'bloom.enabled': true,
        'bloom.threshold': 0,
        'bloom.intensity': 4,
      } as never),
    );
    await page.waitForTimeout(300);

    // both views look at the origin area (the clip's pose is elsewhere)
    const look = { target: [0.4, 0, 0.4] as Vec3, yaw: 0.6, pitch: 0.9, distance: 4 };
    await page.evaluate((s) => {
      window.__renderRiffStage3!.setViewCamera('scene', s);
      window.__renderRiffStage3!.setViewCamera('game', s);
    }, look);
    await page.waitForTimeout(500);
    // the capture pose (game view on the iPhone Camera): the frustum's apex (S401: add the iPhone)
    await addIphone(editor, page);
    await setLive(editor, page, 'phone');
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.cameras())).blend)
      .toBe(1);
    const pose = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const apex: Vec3 = [pose[12]!, pose[13]!, pose[14]!];
    const vp = (await page.evaluate(() => window.__renderRiffStage3!.gameViewProj()))!;
    // the middle of the far rectangle's bottom side: only the capture frustum has a line there
    const farBottom = capturePoint(pose, vp, 0.5, 1, 0.35);
    const alongX: Vec3 = [1, 0, 0];
    const alongZ: Vec3 = [0, 0, 1];

    // --- the scene view: axes + frustum at their line colours although bloom is at its maximum --
    const sx = await nearestAlong(page, 'scene', alongX, AXIS_X);
    const sz = await nearestAlong(page, 'scene', alongZ, AXIS_Z);
    const sf = await nearest(page, 'scene', farBottom, FRUSTUM, 8);
    console.log(`[v401] scene x ${JSON.stringify(sx)} z ${JSON.stringify(sz)} frustum ${sf}`);
    expect(sx.seen).toBeGreaterThan(0);
    expect(sx.best!).toBeLessThan(TOL);
    expect(sz.best!).toBeLessThan(TOL);
    expect(sf).not.toBeNull();
    expect(sf!).toBeLessThan(TOL);

    // --- the game view: none of them, in the phone view and in the free view -------------------
    for (const mode of ['phone', 'free'] as const) {
      await setLive(editor, page, mode);
      // the free view blends in over a couple of seconds: wait until the axes are on screen
      if (mode === 'free')
        await expect
          .poll(async () => (await nearestAlong(page, 'game', alongX, AXIS_X)).seen, {
            timeout: 15_000,
          })
          .toBeGreaterThan(0);
      else await page.waitForTimeout(400);
      const gx = await nearestAlong(page, 'game', alongX, AXIS_X);
      const gz = await nearestAlong(page, 'game', alongZ, AXIS_Z);
      const gf = await nearest(page, 'game', apex, FRUSTUM, 8);
      console.log(
        `[v401] game ${mode} x ${JSON.stringify(gx)} z ${JSON.stringify(gz)} frustum ${gf}`,
      );
      if (mode === 'free')
        expect(gx.seen + gz.seen, 'axes on screen to look at').toBeGreaterThan(0);
      if (gx.best !== null) expect(gx.best).toBeGreaterThan(ABSENT);
      if (gz.best !== null) expect(gz.best).toBeGreaterThan(ABSENT);
      if (gf !== null) expect(gf).toBeGreaterThan(ABSENT);
    }
    await setLive(editor, page, 'phone');

    // --- depth test: a real object in front of the axis hides it in the scene view -------------
    const cube: Entity = testEntity({
      id: 'helper-cube',
      name: 'Helper cube',
      parent: null,
      transform: { t: [0.5, 0, 0], r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0, 0, 1] },
      components: [],
    });
    await apply(editor, [{ op: 'add', entities: [cube] }]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);
    await expect
      .poll(async () => await nearest(page, 'scene', [0.5, 0, 0], AXIS_X, 3), { timeout: 15_000 })
      .toBeGreaterThan(ABSENT);
    await apply(editor, [{ op: 'remove', id: 'helper-cube' }]);
    await expect
      .poll(async () => await nearest(page, 'scene', [0.5, 0, 0], AXIS_X, 3), { timeout: 15_000 })
      .toBeLessThan(TOL);

    // --- the Gizmos toggle: off hides the helpers (and the transform gizmo), on brings them back
    const toggle = editor.getByTestId('scene-view-gizmos');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true'); // on by default
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => (await nearestAlong(page, 'scene', alongX, AXIS_X)).best, {
        timeout: 15_000,
      })
      .toBeGreaterThan(ABSENT);
    expect(
      JSON.parse(await editor.evaluate(() => localStorage.getItem('rr.sceneView') ?? '{}')).gizmos,
    ).toBe(false);
    expect((await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target).toBeNull();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await nearestAlong(page, 'scene', alongX, AXIS_X)).best, {
        timeout: 15_000,
      })
      .toBeLessThan(TOL);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
