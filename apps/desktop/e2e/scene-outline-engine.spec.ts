// SV02e (decision 0018 addendum "SV02 look and rollout", SV02-Q3; the default since SV02f): the
// selection is a shape-following orange outline drawn by the engine in the Scene view only:
//  - a selected mesh gets the selection colour around its silhouette (no 2D bounds box);
//  - nothing selected = no outline; the Game view (= Game view tab and output) never shows it;
//  - the part hidden behind other geometry is drawn faint (no full-strength orange then).
// (SV02f removed the flag-off case: there is no flag and no 2D bounds box any more.)
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rgbaOf } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, clearSelection, toLayout, withSettings } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Pt = { x: number; y: number };

const ORANGE = rgbaOf('selection').slice(0, 3);

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const cubeEntity = (id: string, t: Vec3, s: number, color: Vec3): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [s, s, s] },
    role: 'mesh',
    sub: 'cube',
    data: { color },
    components: [],
  });

/**
 * Pixels of `view`'s `encoded` in a (2r+1)^2 box around `c` (render px): `strong` = the selection
 * colour, `tint` = an orange tint that is not full strength (the faint, hidden part).
 */
async function orange(page: Page, view: 'game' | 'scene', c: Pt, r: number) {
  return page.evaluate(
    async ([view, cx, cy, r, rgb]) => {
      const t = window.__renderRiffTest!;
      const size = t.graph.json()!.views.find((v) => v.name === view)?.renderSize;
      if (!size) return null;
      const x0 = Math.max(0, Math.round(cx - r));
      const y0 = Math.max(0, Math.round(cy - r));
      const x1 = Math.min(size.width - 1, Math.round(cx + r));
      const y1 = Math.min(size.height - 1, Math.round(cy + r));
      if (x1 <= x0 || y1 <= y0) return null;
      const box = await t.graph.read(view, 'encoded', {
        x: x0,
        y: y0,
        width: x1 - x0 + 1,
        height: y1 - y0 + 1,
      });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      let strong = 0;
      let tint = 0;
      for (let i = 0; i < box.data.length; i += box.channels) {
        const R = box.data[i + c0]!;
        const G = box.data[i + 1]!;
        const B = box.data[i + c2]!;
        const d = Math.max(Math.abs(R - rgb[0]!), Math.abs(G - rgb[1]!), Math.abs(B - rgb[2]!));
        if (d < 0.1) strong++;
        else if (R - B > 0.15 && R - G > 0.06) tint++;
      }
      return { strong, tint };
    },
    [view, c.x, c.y, r, ORANGE] as const,
  );
}

async function openScene() {
  const app = await launchApp();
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
  await withSettings(editor, () => editor.getByTestId('monitor-scene-rate-1').click());
  return app;
}

const AT: Vec3 = [0, 1.2, 0];
// camera on +Z of the cube (free-camera: position = target + d (cos p sin y, sin p, cos p cos y))
const LOOK = { target: AT, yaw: 0, pitch: 0.15, distance: 6 };

async function selectCube(app: Awaited<ReturnType<typeof launchApp>>, id: string) {
  const { editor, page } = app.hook;
  await apply(editor, [{ op: 'add', entities: [cubeEntity(id, AT, 1.2, [1, 0, 1])] }]);
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId(`hierarchy-row-${id}`).click();
  await activateTab(editor, 'Scene view');
  await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), LOOK);
}

async function centre(page: Page, view: 'game' | 'scene'): Promise<Pt | null> {
  const p = await page.evaluate(([a, v]) => window.__renderRiffStage3!.project(a, v), [
    AT,
    view,
  ] as const);
  const size = await page.evaluate(
    (v) => window.__renderRiffTest!.graph.json()!.views.find((x) => x.name === v)!.renderSize,
    view,
  );
  if (!p || p.distance <= 0) return null;
  return { x: p.u * size.width, y: p.v * size.height };
}

test('SV02e: engine-drawn selection outline follows the selected mesh, Scene view only, faint when hidden', async () => {
  test.setTimeout(240_000);
  const app = await openScene();
  try {
    const { editor, page } = app.hook;
    await selectCube(app, 'sv02e-cube');
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.selected ??
          [],
        { timeout: 15_000 },
      )
      .toEqual(['sv02e-cube']);
    const size = await page.evaluate(
      () =>
        window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize,
    );
    // the cube (1.2 m at 6 m) spans ~1/5 of the picture height; the box covers it with margin
    const r = Math.round(size.height * 0.22);
    const c = (await centre(page, 'scene'))!;
    expect(c).not.toBeNull();

    // --- selected: full-strength orange around the cube --------------------------------------
    let sel = { strong: 0, tint: 0 };
    await expect
      .poll(
        async () => {
          sel = (await orange(page, 'scene', c, r))!;
          return sel.strong;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(40);
    console.log(`[sv02e] selected: ${JSON.stringify(sel)} (render ${size.width}x${size.height})`);

    // --- the game view (Game view tab / output): no outline -----------------------------------
    const g = await centre(page, 'game');
    if (g) {
      const gameSize = await page.evaluate(
        () =>
          window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'game')!.renderSize,
      );
      const game = (await orange(page, 'game', g, Math.round(gameSize.height * 0.3)))!;
      console.log(`[sv02e] game: ${JSON.stringify(game)}`);
      expect(game.strong).toBe(0);
    }

    // --- hidden behind a big grey cube: no full-strength outline, a faint tint instead ------------
    await apply(editor, [
      { op: 'add', entities: [cubeEntity('sv02e-wall', [0, 1.2, 2.5], 2.6, [0.5, 0.5, 0.5])] },
    ]);
    let hidden = { strong: 0, tint: 0 };
    await expect
      .poll(
        async () => {
          hidden = (await orange(page, 'scene', c, r))!;
          return hidden.strong;
        },
        { timeout: 15_000 },
      )
      .toBeLessThan(5);
    console.log(`[sv02e] hidden: ${JSON.stringify(hidden)}`);

    // --- nothing selected: no outline (the faint tint goes too) --------------------------------
    await apply(editor, [{ op: 'remove', id: 'sv02e-wall' }]);
    await clearSelection(editor);
    await activateTab(editor, 'Scene view');
    let none = { strong: 0, tint: 0 };
    await expect
      .poll(
        async () => {
          none = (await orange(page, 'scene', c, r))!;
          return none.strong;
        },
        { timeout: 15_000 },
      )
      .toBe(0);
    console.log(`[sv02e] none selected: ${JSON.stringify(none)}`);
    expect(hidden.tint).toBeGreaterThan(none.tint + 20);

    // --- an SDF sphere: outlined along its surface, not its proxy box ---------------------------
    await apply(editor, [
      { op: 'remove', id: 'sv02e-cube' },
      {
        op: 'add',
        entities: [
          testEntity({
            id: 'sv02e-sdf',
            name: 'sv02e-sdf',
            parent: null,
            transform: { t: AT, r: rot(), s: [2.4, 2.4, 2.4] },
            role: 'sdf',
            data: { map: 'sphere.glsl', size: [0.5, 0.5, 0.5], color: [0.2, 0.4, 0.9] },
            components: [],
          }),
        ],
      },
    ]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.sdf())).drawn, {
        timeout: 30_000,
      })
      .toBe(1);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sv02e-sdf').click();
    await activateTab(editor, 'Scene view');
    let sphere = { strong: 0, tint: 0 };
    await expect
      .poll(
        async () => {
          sphere = (await orange(page, 'scene', c, r * 2))!;
          return sphere.strong;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(40);
    // the proxy box's corner (half extent 1.2 m) lies outside the sphere (radius 1.2 m)
    const edge = await page.evaluate(([a]) => window.__renderRiffStage3!.project(a, 'scene'), [
      [AT[0] + 1.2, AT[1], AT[2]] as Vec3,
    ] as const);
    const rpx = Math.abs(edge!.u * size.width - c.x);
    const corner = { x: c.x + 0.92 * rpx, y: c.y - 0.92 * rpx };
    const atCorner = (await orange(page, 'scene', corner, 2))!;
    console.log(
      `[sv02e] sdf: ${JSON.stringify(sphere)}, radius ${rpx}, corner ${JSON.stringify(atCorner)}`,
    );
    expect(atCorner.strong).toBe(0);

    // --- M1a: a sphere mesh of the same size: its own outline, not the unit cube's ---------------
    const ball = cubeEntity('m1a-ball', AT, 2.4, [0.2, 0.4, 0.9]);
    for (const k of ball.components) k.data['kind'] = 'sphere';
    await apply(editor, [
      { op: 'remove', id: 'sv02e-sdf' },
      { op: 'add', entities: [ball] },
    ]);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-m1a-ball').click();
    await activateTab(editor, 'Scene view');
    let mesh = { strong: 0, tint: 0 };
    await expect
      .poll(
        async () => {
          mesh = (await orange(page, 'scene', c, r * 2))!;
          return mesh.strong;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(40);
    const ballCorner = (await orange(page, 'scene', corner, 2))!;
    console.log(`[m1a] sphere: ${JSON.stringify(mesh)}, corner ${JSON.stringify(ballCorner)}`);
    expect(ballCorner.strong).toBe(0);
    // the same ring as the SDF sphere's (both follow the round silhouette)
    expect(Math.abs(mesh.strong - sphere.strong)).toBeLessThan(0.25 * sphere.strong);
  } finally {
    await app.close();
  }
});
