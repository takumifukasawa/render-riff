// SV02i: free (trackball) rotate in the editor's Scene view tab, with the real mouse (SV02f: the
// engine draws the hint in the Scene view picture):
//  - with the Rotate tool a faint disc fills the sphere inside the axis rings (translucent in the
//    picture where the editor hit-tests `rf`), yellower when hovered; the rings keep priority (a
//    ring's grab point still hovers that ring);
//  - dragging on the disc rotates the actor freely (the OUTPUT's scene state: position and scale
//    kept, the rotation changes about more than one axis for a diagonal drag), one Cmd/Ctrl+Z
//    restores it;
//  - Escape mid-drag restores the rotation and records nothing.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';
import { paletteRgb, rgbDistance, scenePxColor, scenePxDistance } from './scene-pixels';
import { quatOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Pt = { x: number; y: number };

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const entityOf = async (p: Page, id: string) =>
  (await state(p))?.scene.entities.find((e) => e.id === id) ?? null;
const rotOf = async (p: Page, id: string) => (await entityOf(p, id))?.transform.r ?? null;
const undoDepth = async (p: Page) => (await state(p))!.undoDepth!;
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());
const clientPoint = (p: Page, w: Vec3) =>
  p.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), w);
const sceneCam = (p: Page) => p.evaluate(() => window.__renderRiffStage3!.sceneCamera());

/** 3 m along the camera's forward axis (-Z column of cameraToWorld). */
const ahead = (c2w: number[], d = 3): Vec3 => [
  c2w[12]! - d * c2w[8]!,
  c2w[13]! - d * c2w[9]!,
  c2w[14]! - d * c2w[10]!,
];

/** Press at `from`, move in steps to `to` (optionally Escape before releasing), release. */
async function drag(p: Page, from: Pt, to: Pt, o: { escape?: boolean } = {}) {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  const n = 12;
  for (let i = 1; i <= n; i++)
    await p.mouse.move(from.x + ((to.x - from.x) * i) / n, from.y + ((to.y - from.y) * i) / n);
  if (o.escape) await p.keyboard.press('Escape');
  await p.mouse.up();
}

test('SV02i: free rotate: faint sphere disc, ring priority, trackball drag with undo, Escape', async () => {
  test.setTimeout(240_000);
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

    const cam0 = (await sceneCam(output))!;
    const at = ahead(cam0);
    const s0: Vec3 = [0.6, 0.5, 0.4];
    const r0 = rot();
    const cube: Entity = testEntity({
      id: 'free-cube',
      name: 'Free cube',
      parent: null,
      transform: { t: at, r: r0, s: s0 },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.8, 0.8, 0.8] },
      components: [],
    });
    await editor.evaluate(
      (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
      cube,
    );
    await expect.poll(() => rotOf(output, 'free-cube')).toEqual(r0);

    // --- pick it, E = Rotate tool -------------------------------------------------------------------
    const centre = (await clientPoint(editor, at))!;
    await editor.mouse.click(centre.x - 14, centre.y + 14);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('free-cube');
    await editor.keyboard.press('e');
    await expect.poll(async () => (await gizmo(editor)).handles?.rf ?? null).not.toBeNull();
    let g = await gizmo(editor);
    const rf = g.handles!.rf!;

    // --- the faint disc in the picture where `rf` hits; yellower when hovered ----------------------
    // faint = the picture under it changes, but by less than the old overlay's alpha bound (80 / 255)
    await editor.mouse.move(centre.x + 300, centre.y + 200);
    await expect.poll(async () => (await gizmo(editor)).hover).toBeNull();
    await output.waitForTimeout(500);
    const withDisc = (await scenePxColor(editor, output, rf))!;
    const toggle = editor.getByTestId('scene-view-gizmos');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await output.waitForTimeout(800);
    const noDisc = (await scenePxColor(editor, output, rf))!;
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await gizmo(editor)).handles?.rf ?? null).not.toBeNull();
    const a0 = rgbDistance(withDisc, noDisc);
    console.log(
      `[sv02i] disc ${JSON.stringify(withDisc)} vs none ${JSON.stringify(noDisc)}: ${a0}`,
    );
    expect(a0).toBeGreaterThan(0);
    expect(a0).toBeLessThan(80 / 255);
    await output.waitForTimeout(500);
    const cold = (await scenePxDistance(editor, output, rf, paletteRgb('active'), 0))!;
    await editor.mouse.move(rf.x, rf.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('rf');
    await expect
      .poll(async () => (await scenePxDistance(editor, output, rf, paletteRgb('active'), 0))!)
      .toBeLessThan(cold);
    // the rings keep priority
    await editor.mouse.move(g.handles!.ry!.x, g.handles!.ry!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('ry');

    // --- diagonal drag on the disc: a free rotation, position / scale kept, one undo step ----------
    const depth0 = await undoDepth(editor);
    await drag(editor, rf, { x: rf.x + 40, y: rf.y + 30 });
    await expect.poll(async () => (await rotOf(output, 'free-cube')) ?? r0).not.toEqual(r0);
    const e1 = (await entityOf(output, 'free-cube'))!;
    console.log(`[sv02i] free drag -> r ${JSON.stringify(e1.transform.r)}`);
    const [qx, qy, qz] = quatOf(e1.transform);
    // a diagonal drag tumbles about an axis that is neither the view direction nor one screen axis
    expect([qx, qy, qz].filter((v) => Math.abs(v) > 0.02).length).toBeGreaterThanOrEqual(2);
    expect(e1.transform.t).toEqual(at);
    expect(e1.transform.s).toEqual(s0);
    expect(await undoDepth(editor)).toBe(depth0 + 1);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => rotOf(output, 'free-cube')).toEqual(r0);

    // --- Escape mid-drag: back to where it was, nothing recorded -----------------------------------
    g = await gizmo(editor);
    await drag(
      editor,
      g.handles!.rf!,
      { x: g.handles!.rf!.x - 30, y: g.handles!.rf!.y + 20 },
      {
        escape: true,
      },
    );
    await expect.poll(() => rotOf(output, 'free-cube')).toEqual(r0);
    expect(await undoDepth(editor)).toBe(depth0);
  } finally {
    await app.close();
  }
});
