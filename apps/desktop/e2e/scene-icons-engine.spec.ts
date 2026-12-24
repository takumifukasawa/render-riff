// SV02c (decision 0018 addendum "SV02 look and rollout", SV02-Q2.3; the default since SV02f): the
// actor icons are drawn by the engine as constant-size,
// camera-facing quads from the icon atlas, in the Scene view only:
//  - each icon sits where the editor hit-tests it (the editor's icon layout -> the Scene view's
//    `encoded` target), at the overlay's size; the selected one in the selection colour;
//  - the game view (= Game view tab and output) never shows them;
//  - the toolbar's Gizmos toggle hides them;
//  - a click on the drawn icon still selects it (hit-testing stays in the editor).
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rgbaOf } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, giveSceneViewRoom, toLayout, withSettings } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Rgb = readonly [number, number, number];

const SELECTION = rgbaOf('selection').slice(0, 3) as unknown as Rgb;
const ICON = rgbaOf('icon').slice(0, 3) as unknown as Rgb;
const ABSENT = 0.2;
const TOL = 0.08;

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

type Found = {
  /** Smallest max-channel distance to the colour in the box. */
  best: number;
  /** Centroid (render px) of the texels within the tolerance, null: none. */
  at: { x: number; y: number } | null;
  /** Farthest such texel from the box centre (render px). */
  reach: number;
};

/** Looks for `rgb` in a (2r+1)^2 box of `view`'s `encoded` around the render px (cx, cy). */
async function find(
  page: Page,
  view: 'game' | 'scene',
  cx: number,
  cy: number,
  r: number,
  rgb: Rgb,
  tol = TOL,
): Promise<Found | null> {
  return page.evaluate(
    async ([view, cx, cy, r, rgb, tol]) => {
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
      const w = x1 - x0 + 1;
      let best = Infinity;
      let sx = 0;
      let sy = 0;
      let n = 0;
      let reach = 0;
      for (let i = 0, k = 0; i < box.data.length; i += box.channels, k++) {
        const d = Math.max(
          Math.abs(box.data[i + c0]! - rgb[0]),
          Math.abs(box.data[i + 1]! - rgb[1]),
          Math.abs(box.data[i + c2]! - rgb[2]),
        );
        best = Math.min(best, d);
        if (d < tol) {
          const x = x0 + (k % w) + 0.5;
          const y = y0 + Math.floor(k / w) + 0.5;
          sx += x;
          sy += y;
          n++;
          reach = Math.max(reach, Math.hypot(x - cx, y - cy));
        }
      }
      return { best, at: n ? { x: sx / n, y: sy / n } : null, reach };
    },
    [view, cx, cy, r, rgb, tol] as const,
  );
}

test('SV02c: engine-drawn icons at the editor layout, Scene view only, Gizmos toggle', async () => {
  test.setTimeout(240_000);
  const app = await launchApp();
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await toLayout(editor, 'production');
    await giveSceneViewRoom(editor);
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect(editor.getByTestId('scene-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });
    await withSettings(editor, () => editor.getByTestId('monitor-scene-rate-1').click());

    // two empties (an icon, no helper), apart; A selected
    const a: Vec3 = [0.6, 1.2, 0.3];
    const b: Vec3 = [-0.6, 1.2, -0.3];
    const empty = (id: string, t: Vec3): Entity =>
      testEntity({
        id,
        name: id,
        parent: null,
        transform: { t, r: rot(), s: [1, 1, 1] },
        role: 'empty',
        data: {},
        components: [],
      });
    await apply(editor, [{ op: 'add', entities: [empty('sv02c-a', a), empty('sv02c-b', b)] }]);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sv02c-a').click();
    await activateTab(editor, 'Scene view');
    const look = { target: [0, 1.2, 0] as Vec3, yaw: 0.4, pitch: 0.35, distance: 5 };
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
    // the output computed the icons for its frames (from the editor's state)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.icons.find(
            (i) => i.id === 'sv02c-a',
          )?.selected ?? false,
        { timeout: 15_000 },
      )
      .toBe(true);
    // SV02d: the engine also draws the transform gizmo on A, over its icon (the move tool's origin
    // ball and screen circle sit on the icon); the Rotate tool's rings leave the icon clear
    await editor.getByTestId('scene-view-tool-rotate').click();
    await expect(editor.getByTestId('scene-view-tool-rotate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.waitForTimeout(500);

    // where the editor hit-tests the icons (client px) -> render px of the Scene view
    const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
    const size = await page.evaluate(
      () =>
        window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize,
    );
    const k = size.width / box.width;
    console.log(`[sv02c] render ${size.width}x${size.height}, css ${box.width}, k ${k}`);
    const iconsNow = () => editor.evaluate(() => window.__renderRiffSceneTab!.icons());
    type Icons = Awaited<ReturnType<typeof iconsNow>>;
    const renderAt = (icons: Icons, id: string) => ({
      x: (icons[id]!.x - box.x) * k,
      y: (icons[id]!.y - box.y) * k,
    });
    let hit = await iconsNow();
    expect(hit['sv02c-a']).toBeDefined();
    expect(hit['sv02c-b']).toBeDefined();
    // the icon's box: 22 CSS px disc + ring (+ a margin for the AA edge)
    const r = Math.ceil(16 * k);
    // The icon's lines are about one px wide at k = 1: centred between two rows of pixels no texel has
    // the full colour (0.14 off instead of 0.05), and the height of the view decides which it is. So
    // move the camera by about half a px at a time until a row is hit; the tolerance stays.
    for (const dy of [0.004, 0.008, 0.012, 0.016]) {
      const at = renderAt(hit, 'sv02c-b');
      if ((await find(page, 'scene', at.x, at.y, r, ICON))!.best < TOL) break;
      const target: Vec3 = [0, look.target[1] + dy, 0];
      await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), {
        ...look,
        target,
      });
      await page.waitForTimeout(400);
      hit = await iconsNow();
    }
    const pa = renderAt(hit, 'sv02c-a');
    const pb = renderAt(hit, 'sv02c-b');

    // --- the Scene view: A in the selection colour, centred on the editor's hit point, icon size ---
    const selA = await find(page, 'scene', pa.x, pa.y, r, SELECTION);
    console.log(`[sv02c] A selection ${JSON.stringify(selA)} at ${JSON.stringify(pa)}`);
    expect(selA!.best).toBeLessThan(TOL);
    expect(Math.hypot(selA!.at!.x - pa.x, selA!.at!.y - pa.y)).toBeLessThan(2 * k + 1);
    expect(selA!.reach).toBeLessThan(13 * k + 1.5);
    expect(selA!.reach).toBeGreaterThan(9 * k);
    // B: the plain icon colour, not the selection colour
    const iconB = await find(page, 'scene', pb.x, pb.y, r, ICON);
    const selB = await find(page, 'scene', pb.x, pb.y, r, SELECTION);
    console.log(`[sv02c] B icon ${JSON.stringify(iconB)} selection ${selB?.best}`);
    expect(iconB!.best).toBeLessThan(TOL);
    // where it is: from every texel its lines mostly cover (with TOL, one side of the drawing alone can
    // have full-colour texels, and the centre moves there)
    const shapeB = await find(page, 'scene', pb.x, pb.y, r, ICON, 0.3);
    expect(Math.hypot(shapeB!.at!.x - pb.x, shapeB!.at!.y - pb.y)).toBeLessThan(2 * k + 1);
    console.log(`[sv02c] B shape ${JSON.stringify(shapeB)} at ${JSON.stringify(pb)}`);
    expect(selB!.best).toBeGreaterThan(ABSENT);

    // --- the game view (Game view tab / output): no icons -----------------------------------------
    const game = await page.evaluate(([a]) => window.__renderRiffStage3!.project(a, 'game'), [
      a,
    ] as const);
    const gameSize = await page.evaluate(
      () => window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'game')!.renderSize,
    );
    if (game && game.distance > 0) {
      const g = await find(
        page,
        'game',
        game.u * gameSize.width,
        game.v * gameSize.height,
        r,
        SELECTION,
      );
      console.log(`[sv02c] game ${JSON.stringify(g)}`);
      if (g) expect(g.best).toBeGreaterThan(ABSENT);
    }

    // --- a click on B's drawn icon selects B (hit-testing stays in the editor) --------------------
    await editor.mouse.click(hit['sv02c-b']!.x, hit['sv02c-b']!.y);
    await expect
      .poll(async () => (await find(page, 'scene', pb.x, pb.y, r, SELECTION))!.best, {
        timeout: 15_000,
      })
      .toBeLessThan(TOL);
    await expect
      .poll(async () => (await find(page, 'scene', pa.x, pa.y, r, SELECTION))!.best, {
        timeout: 15_000,
      })
      .toBeGreaterThan(ABSENT);

    // --- the Gizmos toggle hides them ------------------------------------------------------------
    const toggle = editor.getByTestId('scene-view-gizmos');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => (await find(page, 'scene', pb.x, pb.y, r, SELECTION))!.best, {
        timeout: 15_000,
      })
      .toBeGreaterThan(ABSENT);
    await expect
      .poll(async () => (await find(page, 'scene', pa.x, pa.y, r, ICON))!.best, {
        timeout: 15_000,
      })
      .toBeGreaterThan(ABSENT);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
  }
});
