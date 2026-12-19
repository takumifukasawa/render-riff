// SC04 (decision 0014): the move gizmo in the editor's Scene view tab, with the real mouse.
//  - click on a cube in the picture selects it (pick against the frame's camera), a click on
//    empty space clears the selection (Unity);
//  - dragging the X arrow moves the cube in x only (the OUTPUT's scene state: y / z exactly
//    unchanged), one Cmd/Ctrl+Z restores it; the XZ plane square moves x and z, not y;
//  - Escape mid-drag restores the position and records nothing;
//  - Cmd/Ctrl held while dragging snaps to the 0.25 grid; Cmd+Z mid-drag is ignored (R412): the
//    release records exactly one undo step;
//  - a drag on empty space still orbits the scene camera (and keeps the selection);
//  - keys: plain W is the Move tool (the camera does not move), W with the right button held
//    flies; X toggles world / local.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { paletteRgb, scenePxDistance, type Rgb } from './scene-pixels';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Pt = { x: number; y: number };

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const posOf = async (p: Page, id: string): Promise<Vec3 | null> =>
  ((await state(p))?.scene.entities.find((e) => e.id === id)?.transform.t as Vec3) ?? null;
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());
const clientPoint = (p: Page, w: Vec3) =>
  p.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), w);
const sceneCam = (p: Page) => p.evaluate(() => window.__renderRiffStage3!.sceneCamera());

/** The scene camera once it stopped changing (the orbit's last inputs reached the output). */
async function stableCam(p: Page): Promise<number[] | null> {
  let last = await sceneCam(p);
  for (;;) {
    await p.waitForTimeout(250);
    const now = await sceneCam(p);
    if (JSON.stringify(now) === JSON.stringify(last)) return now;
    last = now;
  }
}

/** 3 m along the camera's forward axis (-Z column of cameraToWorld). */
const ahead = (c2w: number[], d = 3): Vec3 => [
  c2w[12]! - d * c2w[8]!,
  c2w[13]! - d * c2w[9]!,
  c2w[14]! - d * c2w[10]!,
];

/** Press at `from`, move in steps to `to` (optionally Escape before releasing), release. */
async function drag(
  p: Page,
  from: Pt,
  to: Pt,
  o: { escape?: boolean; steps?: number; hover?: string } = {},
) {
  await p.mouse.move(from.x, from.y);
  // the press only grabs a handle the tab has already hit-tested under the pointer
  if (o.hover) await expect.poll(async () => (await gizmo(p)).hover).toBe(o.hover);
  await p.mouse.down();
  const n = o.steps ?? 12;
  for (let i = 1; i <= n; i++)
    await p.mouse.move(from.x + ((to.x - from.x) * i) / n, from.y + ((to.y - from.y) * i) / n);
  if (o.escape) await p.keyboard.press('Escape');
  await p.mouse.up();
}

/**
 * The tab's gizmo once its X handle is back at `ref` (the cube is at its start again and the
 * camera has not moved). After an undo the editor's scene is restored first and the tab's handles
 * follow a view-state round trip later; a press on the stale handle position grabs nothing.
 */
async function handlesAt(p: Page, ref: Pt) {
  await expect
    .poll(async () => {
      const x = (await gizmo(p)).handles?.x;
      return x ? Math.hypot(x.x - ref.x, x.y - ref.y) < 1 : false;
    })
    .toBe(true);
  return gizmo(p);
}

/** `to` = `from` pushed `px` along the screen direction from the gizmo origin to `handle`. */
function along(origin: Pt, handle: Pt, px: number): Pt {
  const dx = handle.x - origin.x;
  const dy = handle.y - origin.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: handle.x + (dx / l) * px, y: handle.y + (dy / l) * px };
}

test.describe.configure({ mode: 'serial' });

test('SC04: move gizmo: pick, axis / plane drag with undo, Escape, snap, orbit, keys', async () => {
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

    // a cube 3 m in front of the scene camera (y / z are checked for exact equality later)
    const cam0 = (await sceneCam(output))!;
    const at = ahead(cam0);
    const cube: Entity = testEntity({
      id: 'gizmo-cube',
      name: 'Gizmo cube',
      parent: null,
      transform: { t: at, r: rot(), s: [0.6, 0.6, 0.6] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.8, 0.8, 0.8] },
      components: [],
    });
    await editor.evaluate(
      (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
      cube,
    );
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)

    // --- click to pick: the cube's centre in the picture selects it, the gizmo appears ---------
    const centre = (await clientPoint(editor, at))!;
    expect(centre).not.toBeNull();
    // nudge off the gizmo origin: the pick ray still hits the cube (it is 0.6 m wide)
    const pickAt = { x: centre.x - 14, y: centre.y + 14 };
    await editor.mouse.click(pickAt.x, pickAt.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('gizmo-cube');
    await expect(editor.getByTestId('scene-view')).toBeFocused();
    await expect.poll(async () => (await gizmo(editor)).handles?.x ?? null).not.toBeNull();

    // --- hover highlight --------------------------------------------------------------------------
    let g = await gizmo(editor);
    const g0 = g.handles!.x!; // before any drag: the cube is at `at`, the camera has not moved
    await editor.mouse.move(g.handles!.x!.x, g.handles!.x!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('x');
    // SV02f: drawn by the engine in the Scene view picture: the hovered X arrow in the active
    // yellow, the Y arrow green. G403: against the shared palette; the unlit solid shaft is drawn
    // as the palette colour, so within 0.02 (~5 / 255: the encode's rounding) in the 3 x 3 CSS px
    // around the shaft point (the shaft's edge pixels are anti-aliased)
    const PX_TOL = 0.02;
    const hasColor = async (pt: Pt, rgb: Rgb) =>
      ((await scenePxDistance(editor, output, pt, rgb)) ?? Infinity) < PX_TOL;
    const shaft = (h: Pt): Pt => ({
      x: gOrigin.x + ((h.x - gOrigin.x) * 0.6) / 0.75,
      y: gOrigin.y + ((h.y - gOrigin.y) * 0.6) / 0.75,
    });
    const gOrigin = (await clientPoint(editor, at))!;
    await expect.poll(() => hasColor(shaft(g.handles!.x!), paletteRgb('active'))).toBe(true);
    expect(await hasColor(shaft(g.handles!.y!), paletteRgb('y'))).toBe(true);

    // --- X arrow drag: x changes, y / z exactly unchanged; one Cmd+Z restores -----------------
    const originPt = (await clientPoint(editor, at))!;
    await drag(editor, g.handles!.x!, along(originPt, g.handles!.x!, 60), {
      hover: 'x',
    });
    await expect.poll(async () => (await posOf(output, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    const moved = (await posOf(output, 'gizmo-cube'))!;
    console.log(`[sc04] x drag ${JSON.stringify(at)} -> ${JSON.stringify(moved)}`);
    expect(Math.abs(moved[0] - at[0])).toBeGreaterThan(0.05);
    expect(moved[1]).toBe(at[1]);
    expect(moved[2]).toBe(at[2]);
    expect(await posOf(editor, 'gizmo-cube')).toEqual(moved);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)

    // --- XZ plane drag: x and z change, y does not ------------------------------------------------
    g = await handlesAt(editor, g0);
    expect(g.handles!.xz).toBeTruthy();
    await drag(
      editor,
      g.handles!.xz!,
      { x: g.handles!.xz!.x + 40, y: g.handles!.xz!.y + 25 },
      {
        hover: 'xz',
      },
    );
    await expect.poll(async () => (await posOf(output, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    const onPlane = (await posOf(output, 'gizmo-cube'))!;
    console.log(`[sc04] xz drag -> ${JSON.stringify(onPlane)}`);
    expect(onPlane[1]).toBe(at[1]);
    expect(onPlane[2]).not.toBe(at[2]);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)
    const undoable = (await state(editor))!.canRedo;
    expect(undoable).toBe(true);

    // --- G403: the screen-plane circle on the origin: hover, then a drag moves in the view plane --
    g = await handlesAt(editor, g0);
    const sc = g.handles!.screen!;
    await editor.mouse.move(sc.x, sc.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('screen');
    await drag(editor, sc, { x: sc.x + 45, y: sc.y - 30 }, { hover: 'screen' });
    await expect.poll(async () => (await posOf(output, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    const onScreen = (await posOf(output, 'gizmo-cube'))!;
    console.log(`[g403] screen drag -> ${JSON.stringify(onScreen)}`);
    // in the plane facing the camera: it moved along x and (right + up) y, z follows the view
    expect(onScreen[1]).toBeGreaterThan(at[1]);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)

    // --- Escape mid-drag: live while dragging, restored after, nothing recorded -------------------
    g = await handlesAt(editor, g0);
    const h = g.handles!.x!;
    const to = along(originPt, h, 50);
    await editor.mouse.move(h.x, h.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('x');
    await editor.mouse.down();
    for (let i = 1; i <= 10; i++)
      await editor.mouse.move(h.x + ((to.x - h.x) * i) / 10, h.y + ((to.y - h.y) * i) / 10);
    await expect.poll(async () => (await posOf(editor, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    expect((await gizmo(editor)).active).toBe('x');
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)
    expect(await posOf(editor, 'gizmo-cube')).toEqual(at);
    // the redo of the plane drag is still there: the cancelled drag recorded nothing
    expect((await state(editor))!.canRedo).toBe(true);

    // --- Cmd/Ctrl held: the moved coordinate lands on the 0.25 grid ------------------------------
    // R412: Z pressed mid-drag (Cmd is held for the snap, so it is Cmd+Z) is ignored: the drag
    // goes on, its release records exactly ONE undo step, and one Cmd+Z restores
    g = await handlesAt(editor, g0);
    const depth0 = (await state(editor))!.undoDepth!;
    const sh = g.handles!.x!;
    const sto = along(originPt, sh, 70);
    await editor.keyboard.down('ControlOrMeta');
    await editor.mouse.move(sh.x, sh.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('x');
    await editor.mouse.down();
    for (let i = 1; i <= 6; i++)
      await editor.mouse.move(sh.x + ((sto.x - sh.x) * i) / 12, sh.y + ((sto.y - sh.y) * i) / 12);
    await expect.poll(async () => (await posOf(editor, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    await editor.keyboard.press('z');
    expect((await posOf(editor, 'gizmo-cube'))![0]).not.toBe(at[0]); // not undone
    expect((await gizmo(editor)).active).toBe('x');
    for (let i = 7; i <= 12; i++)
      await editor.mouse.move(sh.x + ((sto.x - sh.x) * i) / 12, sh.y + ((sto.y - sh.y) * i) / 12);
    expect((await state(editor))!.undoDepth).toBe(depth0); // the moves recorded nothing yet
    await editor.mouse.up();
    await editor.keyboard.up('ControlOrMeta');
    await expect.poll(async () => (await posOf(output, 'gizmo-cube'))?.[0]).not.toBe(at[0]);
    const snapped = (await posOf(output, 'gizmo-cube'))!;
    console.log(`[sc04] snapped x drag -> ${JSON.stringify(snapped)}`);
    expect(Math.abs(snapped[0] / 0.25 - Math.round(snapped[0] / 0.25))).toBeLessThan(1e-9);
    expect(snapped.slice(1)).toEqual(at.slice(1));
    expect((await state(editor))!.undoDepth).toBe(depth0 + 1);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => posOf(output, 'gizmo-cube')).toEqual(at);
    await expect.poll(() => posOf(editor, 'gizmo-cube')).toEqual(at); // the editor's own copy (its gizmo handles follow it)
    expect((await state(editor))!.undoDepth).toBe(depth0);

    // --- drag on empty space orbits the camera and keeps the selection ----------------------------
    const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
    const empty = { x: box.x + box.width * 0.9, y: box.y + box.height * 0.85 };
    const camA = await sceneCam(output);
    await drag(editor, empty, { x: empty.x - 80, y: empty.y - 10 });
    await expect.poll(() => sceneCam(output)).not.toEqual(camA);
    expect((await gizmo(editor)).target).toBe('gizmo-cube');
    expect(await posOf(output, 'gizmo-cube')).toEqual(at);

    // --- keys: plain W = Move tool (no camera move); W with the right button held flies -----------
    await editor.mouse.move(empty.x, empty.y);
    const camB = await stableCam(output);
    await editor.keyboard.press('w');
    await editor.waitForTimeout(300);
    expect(await sceneCam(output)).toEqual(camB);
    await editor.mouse.down({ button: 'right' });
    await editor.keyboard.press('w');
    await editor.mouse.up({ button: 'right' });
    await expect.poll(() => sceneCam(output)).not.toEqual(camB);
    // X: world <-> local
    expect((await gizmo(editor)).space).toBe('world');
    await editor.keyboard.press('x');
    await expect(editor.getByTestId('scene-view-space')).toHaveText('Local');
    await editor.keyboard.press('x');
    await expect(editor.getByTestId('scene-view-space')).toHaveText('World');

    // --- click on empty space clears the selection (Unity) ----------------------------------------
    const emptyNow = { x: box.x + box.width * 0.06, y: box.y + box.height * 0.9 };
    await editor.mouse.click(emptyNow.x, emptyNow.y);
    await expect.poll(async () => (await gizmo(editor)).target).toBeNull();
    // and picking it again works from the new camera
    const c2 = (await clientPoint(editor, at))!;
    await editor.mouse.click(c2.x - 10, c2.y + 10);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('gizmo-cube');
  } finally {
    await app.close();
  }
});
