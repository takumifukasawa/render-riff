// SV02i: free (trackball) rotate in the editor's Scene view tab, with the real mouse (development
// flag off: the 2D overlay draws the hint):
//  - with the Rotate tool a faint disc fills the sphere inside the axis rings (translucent on the
//    overlay where the editor hit-tests `rf`), brighter (yellow) when hovered; the rings keep
//    priority (a ring's grab point still hovers that ring);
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

/** RGBA of the gizmo overlay canvas at a client point. */
const overlayPx = (p: Page, pt: Pt) =>
  p.evaluate(({ x, y }) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="scene-view-overlay"]')!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const d = c
      .getContext('2d')!
      .getImageData(Math.round((x - r.left) * k), Math.round((y - r.top) * k), 1, 1).data;
    return [...d];
  }, pt);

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
    const r0: [number, number, number, number] = [0, 0, 0, 1];
    const cube: Entity = {
      id: 'free-cube',
      name: 'Free cube',
      parent: null,
      transform: { t: at, r: r0, s: s0 },
      actor: { type: 'mesh', sub: 'cube', data: { color: [0.8, 0.8, 0.8] } },
      components: {},
    };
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

    // --- the faint disc on the overlay where `rf` hit-tests; brighter when hovered -------------------
    await editor.mouse.move(centre.x + 300, centre.y + 200);
    await expect.poll(async () => (await gizmo(editor)).hover).toBeNull();
    const a0 = (await overlayPx(editor, rf))[3]!;
    console.log(`[sv02i] disc alpha ${a0}`);
    expect(a0).toBeGreaterThan(0);
    expect(a0).toBeLessThan(80);
    await editor.mouse.move(rf.x, rf.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('rf');
    await expect.poll(async () => (await overlayPx(editor, rf))[3]!).toBeGreaterThan(a0);
    // the rings keep priority
    await editor.mouse.move(g.handles!.ry!.x, g.handles!.ry!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('ry');

    // --- diagonal drag on the disc: a free rotation, position / scale kept, one undo step ----------
    const depth0 = await undoDepth(editor);
    await drag(editor, rf, { x: rf.x + 40, y: rf.y + 30 });
    await expect.poll(async () => (await rotOf(output, 'free-cube'))?.[3]).not.toBe(1);
    const e1 = (await entityOf(output, 'free-cube'))!;
    console.log(`[sv02i] free drag -> r ${JSON.stringify(e1.transform.r)}`);
    const [qx, qy, qz] = e1.transform.r;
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
