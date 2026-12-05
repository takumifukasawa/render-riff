// SV02g: the Scale tool in the editor's Scene view tab, with the real mouse (development flag off:
// the 2D overlay draws the handles):
//  - R (in the focused tab) = Scale tool (the toolbar's Scale is pressed); W / E switch back;
//  - the overlay draws the X / Y / Z cube-tipped handles in red / green / blue and the centre
//    cube in light grey where the editor hit-tests them; the hovered handle turns yellow;
//  - dragging the Y handle outwards scales y only (the OUTPUT's scene state: x / z exactly
//    unchanged, position kept), one Cmd/Ctrl+Z restores it;
//  - dragging the centre cube up / right scales all three by the same factor;
//  - Escape mid-drag restores the scale and records nothing.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { EDITOR_PALETTE, hexBytes } from '../src/renderer/src/stage3/view/editor-palette';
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
const scaleOf = async (p: Page, id: string) => (await entityOf(p, id))?.transform.s ?? null;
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

/** A pixel of the 3 x 3 around `pt` on the overlay is exactly `hex` (opaque). */
async function hasColor(p: Page, pt: Pt, hex: string): Promise<boolean> {
  for (const dx of [0, 1, -1])
    for (const dy of [0, 1, -1]) {
      const px = await overlayPx(p, { x: pt.x + dx, y: pt.y + dy });
      if (px[3] === 255 && px.slice(0, 3).join() === hexBytes(hex).join()) return true;
    }
  return false;
}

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

/** `handle` pushed `px` along the screen direction from `origin` to it. */
function along(origin: Pt, handle: Pt, px: number): Pt {
  const dx = handle.x - origin.x;
  const dy = handle.y - origin.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: handle.x + (dx / l) * px, y: handle.y + (dy / l) * px };
}

test('SV02g: Scale tool: R, cube handles on the overlay, axis / uniform drag with undo, Escape', async () => {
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

    // a cube 3 m in front of the scene camera, rotated 30 deg about y (the handles follow it)
    const cam0 = (await sceneCam(output))!;
    const at = ahead(cam0);
    const s0: Vec3 = [0.6, 0.5, 0.4];
    const h30 = Math.PI / 12;
    const r0: [number, number, number, number] = [0, Math.sin(h30), 0, Math.cos(h30)];
    const cube: Entity = {
      id: 'scale-cube',
      name: 'Scale cube',
      parent: null,
      transform: { t: at, r: r0, s: s0 },
      actor: { type: 'mesh', sub: 'cube', data: { color: [0.8, 0.8, 0.8] } },
      components: {},
    };
    await editor.evaluate(
      (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
      cube,
    );
    await expect.poll(() => scaleOf(output, 'scale-cube')).toEqual(s0);

    // --- pick it, then R = Scale tool -------------------------------------------------------------
    const centre = (await clientPoint(editor, at))!;
    await editor.mouse.click(centre.x - 14, centre.y + 14);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('scale-cube');
    await expect(editor.getByTestId('scene-view')).toBeFocused();
    await editor.keyboard.press('r');
    await expect(editor.getByTestId('scene-view-tool-scale')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(async () => (await gizmo(editor)).tool).toBe('scale');
    await expect.poll(async () => (await gizmo(editor)).handles?.sy ?? null).not.toBeNull();

    // --- drawn on the overlay where it hit-tests: X / Y / Z in their colours, the centre grey ----
    let g = await gizmo(editor);
    const o = (await clientPoint(editor, at))!;
    const shaft = (h: Pt): Pt => ({
      x: o.x + ((h.x - o.x) * 0.6) / 0.75,
      y: o.y + ((h.y - o.y) * 0.6) / 0.75,
    });
    const tip = (h: Pt): Pt => ({ x: o.x + (h.x - o.x) / 0.75, y: o.y + (h.y - o.y) / 0.75 });
    for (const [h, hex] of [
      ['sx', EDITOR_PALETTE.x],
      ['sy', EDITOR_PALETTE.y],
      ['sz', EDITOR_PALETTE.z],
    ] as const) {
      const pt = g.handles![h];
      if (!pt) continue; // seen end-on: not drawn, not hit
      expect(await hasColor(editor, shaft(pt), hex), `${h} shaft`).toBe(true);
      expect(await hasColor(editor, tip(pt), hex), `${h} cube tip`).toBe(true);
    }
    expect(await hasColor(editor, g.handles!.su!, EDITOR_PALETTE.screen)).toBe(true);
    // hover: the Y handle turns yellow
    await editor.mouse.move(g.handles!.sy!.x, g.handles!.sy!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('sy');
    await expect
      .poll(() => hasColor(editor, tip(g.handles!.sy!), EDITOR_PALETTE.active))
      .toBe(true);

    // --- Y handle drag outwards: y grows, x / z exactly unchanged, position kept; one undo step --
    const depth0 = await undoDepth(editor);
    await drag(editor, g.handles!.sy!, along(o, g.handles!.sy!, 50));
    await expect.poll(async () => (await scaleOf(output, 'scale-cube'))?.[1]).not.toBe(s0[1]);
    const sY = (await scaleOf(output, 'scale-cube'))!;
    console.log(`[sv02g] y drag ${JSON.stringify(s0)} -> ${JSON.stringify(sY)}`);
    expect(sY[1]).toBeGreaterThan(s0[1] * 1.2);
    expect(sY[0]).toBe(s0[0]);
    expect(sY[2]).toBe(s0[2]);
    const e1 = (await entityOf(output, 'scale-cube'))!;
    expect(e1.transform.t).toEqual(at);
    expect(e1.transform.r).toEqual(r0);
    expect(await undoDepth(editor)).toBe(depth0 + 1);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => scaleOf(output, 'scale-cube')).toEqual(s0);

    // --- centre cube drag up / right: all three by the same factor --------------------------------
    g = await gizmo(editor);
    const su = g.handles!.su!;
    await editor.mouse.move(su.x, su.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('su');
    await drag(editor, su, { x: su.x + 30, y: su.y - 30 });
    await expect.poll(async () => (await scaleOf(output, 'scale-cube'))?.[0]).not.toBe(s0[0]);
    const sU = (await scaleOf(output, 'scale-cube'))!;
    console.log(`[sv02g] uniform drag -> ${JSON.stringify(sU)}`);
    const f = sU[0] / s0[0];
    expect(f).toBeGreaterThan(1.2);
    expect(sU[1] / s0[1]).toBeCloseTo(f, 9);
    expect(sU[2] / s0[2]).toBeCloseTo(f, 9);
    expect(await undoDepth(editor)).toBe(depth0 + 1);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => scaleOf(output, 'scale-cube')).toEqual(s0);

    // --- Escape mid-drag: back to where it was, nothing recorded ----------------------------------
    g = await gizmo(editor);
    const sx = g.handles!.sx ?? g.handles!.sz!;
    await drag(editor, sx, along(o, sx, 60), { escape: true });
    await expect.poll(() => scaleOf(output, 'scale-cube')).toEqual(s0);
    expect(await undoDepth(editor)).toBe(depth0);

    // --- W / E switch back (the move arrows / rotate rings come back) -----------------------------
    await editor.keyboard.press('e');
    await expect.poll(async () => (await gizmo(editor)).handles?.ry ?? null).not.toBeNull();
    await editor.keyboard.press('w');
    await expect.poll(async () => (await gizmo(editor)).handles?.x ?? null).not.toBeNull();
    expect((await gizmo(editor)).handles?.su).toBeUndefined();
  } finally {
    await app.close();
  }
});
