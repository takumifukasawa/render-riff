// SV02d (decision 0018 addendum "SV02 look and rollout", SV02-Q2.1): with the development flag
// RENDER_RIFF_ENGINE_GIZMOS=1 the transform gizmo is drawn by the engine as solid unlit meshes in
// the Scene view only:
//  - each handle is drawn where the editor hit-tests it (the editor's handle points -> the Scene
//    view's `encoded` target), X / Y / Z red / green / blue, the hovered one yellow; the 2D
//    overlay no longer draws it;
//  - the Rotate tool's rings likewise (+ the light-grey view ring);
//  - SV02g: the Scale tool's cube-tipped axis handles and centre cube likewise (the cube tips at
//    the hit-tested axis ends, hovered yellow), and an axis drag scales that axis only, one undo
//    step;
//  - SV02i: the Rotate tool's faint free-rotate disc inside the rings (yellower when hovered); a
//    drag on it rotates, one undo step;
//  - the game view (= Game view tab and output) never shows it;
//  - during a drag the gizmo and the object are in the same frame (one read of the picture: the
//    gizmo's origin ball stays on the cube's centre while both move).
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rgbaOf, type PaletteKey } from '../src/renderer/src/stage3/view/editor-palette';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';

type Vec3 = [number, number, number];
type Rgb = readonly [number, number, number];
type Pt = { x: number; y: number };

const colour = (k: PaletteKey) => rgbaOf(k).slice(0, 3) as unknown as Rgb;
const ABSENT = 0.2;
const TOL = 0.08;

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());

/** Smallest max-channel distance to `rgb` in a (2r+1)^2 box of `view`'s `encoded` (render px). */
async function nearest(
  page: Page,
  view: 'game' | 'scene',
  c: Pt,
  r: number,
  rgb: Rgb,
): Promise<number | null> {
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
      let best = Infinity;
      for (let i = 0; i < box.data.length; i += box.channels) {
        const d = Math.max(
          Math.abs(box.data[i + c0]! - rgb[0]),
          Math.abs(box.data[i + 1]! - rgb[1]),
          Math.abs(box.data[i + c2]! - rgb[2]),
        );
        best = Math.min(best, d);
      }
      return best;
    },
    [view, c.x, c.y, r, rgb] as const,
  );
}

/**
 * One read of the Scene view picture around `c`: the centroid of the gizmo's white origin ball and
 * the middle of the magenta cube's silhouette on the rows through it.
 */
async function cubeAndBall(page: Page, c: Pt, r: number) {
  return page.evaluate(
    async ([cx, cy, r]) => {
      const t = window.__renderRiffTest!;
      const size = t.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize;
      const x0 = Math.max(0, Math.round(cx - r));
      const y0 = Math.max(0, Math.round(cy - r));
      const x1 = Math.min(size.width - 1, Math.round(cx + r));
      const y1 = Math.min(size.height - 1, Math.round(cy + r));
      const w = x1 - x0 + 1;
      const box = await t.graph.read('scene', 'encoded', {
        x: x0,
        y: y0,
        width: w,
        height: y1 - y0 + 1,
      });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      const at = (x: number, y: number) => {
        const i = (y * w + x) * box.channels;
        return [box.data[i + c0]!, box.data[i + 1]!, box.data[i + c2]!] as const;
      };
      // the cube's faces (the pink frustum lines' anti-aliased pixels and the gizmo are not)
      const magenta = (x: number, y: number) => {
        const [R, G, B] = at(x, y);
        return R > 0.15 && B > 0.15 && Math.abs(R - B) < 0.1 && G < 0.35 * Math.min(R, B);
      };
      const h = y1 - y0 + 1;
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const [R, G, B] = at(x, y);
          // pure white: the origin ball (the icons and the screen circle are #f2f2f2)
          if (R > 0.985 && G > 0.985 && B > 0.985) {
            sx += x;
            sy += y;
            n++;
          }
        }
      if (!n) return { cube: null, ball: null };
      const ball = { x: x0 + sx / n + 0.5, y: y0 + sy / n + 0.5, n };
      // the cube's silhouette on the rows through the ball, scanned from outside in (what the
      // gizmo draws over the cube does not matter)
      const row = Math.round(sy / n);
      let mid = 0;
      let rows = 0;
      for (let y = Math.max(0, row - 2); y <= Math.min(h - 1, row + 2); y++) {
        let l = 0;
        while (l < w && !magenta(l, y)) l++;
        let r = w - 1;
        while (r > l && !magenta(r, y)) r--;
        if (r <= l) continue;
        mid += (l + r + 1) / 2;
        rows++;
      }
      return { cube: rows ? { x: x0 + mid / rows, y: ball.y } : null, ball };
    },
    [c.x, c.y, r] as const,
  );
}

/** RGBA of the 2D overlay canvas at a client point. */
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

test('SV02d: engine-drawn solid gizmo where the editor hit-tests, Scene view only, same frame as the object (flag on)', async () => {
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

    // a magenta cube (no gizmo colour), selected
    const at: Vec3 = [0, 1.2, 0];
    const cube: Entity = {
      id: 'sv02d-cube',
      name: 'sv02d-cube',
      parent: null,
      transform: { t: at, r: [0, 0, 0, 1], s: [1.2, 1.2, 1.2] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0, 1] } },
      components: {},
    };
    await apply(editor, [{ op: 'add', entities: [cube] }]);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sv02d-cube').click();
    await activateTab(editor, 'Scene view');
    const look = { target: at, yaw: 0.5, pitch: 0.3, distance: 6 };
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
    // the output computed the gizmo for its frames (the flag sent the editor's state)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.gizmo
            ?.target ?? null,
        { timeout: 15_000 },
      )
      .toBe('sv02d-cube');
    await expect.poll(async () => (await gizmo(editor)).handles?.x ?? null).not.toBeNull();
    await page.waitForTimeout(500);

    const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
    const size = await page.evaluate(
      () =>
        window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize,
    );
    const k = size.width / box.width;
    const toRender = (p: Pt): Pt => ({ x: (p.x - box.x) * k, y: (p.y - box.y) * k });
    const r = Math.ceil(2 * k);
    console.log(`[sv02d] render ${size.width}x${size.height}, css ${box.width}, k ${k}`);

    // --- move tool: each arrow drawn in its colour at the editor's hit point; not in the 2D overlay
    let h = (await gizmo(editor)).handles!;
    for (const [handle, key] of [
      ['x', 'x'],
      ['y', 'y'],
      ['z', 'z'],
    ] as const) {
      const pt = h[handle]!;
      const d = await nearest(page, 'scene', toRender(pt), r, colour(key));
      console.log(`[sv02d] ${handle} at ${JSON.stringify(pt)}: ${d}`);
      expect(d!).toBeLessThan(TOL);
      expect((await overlayPx(editor, pt))[3]).toBe(0);
    }
    // the origin ball (white) on the screen-plane handle
    expect((await nearest(page, 'scene', toRender(h.screen!), r, [1, 1, 1]))!).toBeLessThan(TOL);

    // --- hover: the hovered arrow turns yellow (the editor's hover reaches the engine) ---------
    await editor.mouse.move(h.y!.x, h.y!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('y');
    await expect
      .poll(async () => (await nearest(page, 'scene', toRender(h.y!), r, colour('active')))!, {
        timeout: 15_000,
      })
      .toBeLessThan(TOL);
    expect((await nearest(page, 'scene', toRender(h.x!), r, colour('x')))!).toBeLessThan(TOL);

    // --- the game view (Game view tab / output): no gizmo ---------------------------------------
    const game = await page.evaluate(([a]) => window.__renderRiffStage3!.project(a, 'game'), [
      at,
    ] as const);
    const gameSize = await page.evaluate(
      () => window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'game')!.renderSize,
    );
    if (game && game.distance > 0) {
      const c = { x: game.u * gameSize.width, y: game.v * gameSize.height };
      for (const key of ['x', 'y', 'z', 'active'] as const) {
        const d = await nearest(page, 'game', c, Math.ceil(110 * k), colour(key));
        console.log(`[sv02d] game ${key}: ${d}`);
        if (d !== null) expect(d).toBeGreaterThan(ABSENT);
      }
    }

    // --- during a drag the gizmo and the cube are in the same frame ---------------------------
    await editor.mouse.move(box.x + 8, box.y + 8);
    await expect.poll(async () => (await gizmo(editor)).hover).toBeNull();
    h = (await gizmo(editor)).handles!;
    const origin0 = toRender(h.screen!);
    const reach = Math.ceil(200 * k);
    const base = await cubeAndBall(page, origin0, reach);
    console.log(`[sv02d] before drag ${JSON.stringify(base)}`);
    expect(base.cube).not.toBeNull();
    expect(base.ball).not.toBeNull();
    const off0 = { x: base.ball!.x - base.cube!.x, y: base.ball!.y - base.cube!.y };
    // the cube's lit top face is not counted, so its box centre sits a little low: only the change
    // of this offset during the drag matters
    expect(Math.hypot(off0.x, off0.y)).toBeLessThan(40 * k);
    const grab = h.x!;
    const dir = { x: grab.x - h.screen!.x, y: grab.y - h.screen!.y };
    const len = Math.hypot(dir.x, dir.y);
    await editor.mouse.move(grab.x, grab.y);
    await editor.mouse.down();
    let moved = 0;
    for (let i = 1; i <= 5; i++) {
      const step = (35 * i) / len;
      await editor.mouse.move(grab.x + dir.x * step, grab.y + dir.y * step);
      // no wait: whatever frame is on screen now
      const c = { x: origin0.x + dir.x * step * k, y: origin0.y + dir.y * step * k };
      const m = await cubeAndBall(page, c, reach);
      console.log(`[sv02d] drag ${i}: ${JSON.stringify(m)}`);
      if (!m.cube || !m.ball) continue;
      const off = { x: m.ball.x - m.cube.x, y: m.ball.y - m.cube.y };
      // a frame apart would put them a whole 35 px step apart; the cube's visible faces (and the
      // lines over it) shift its centroid a few px as it moves
      expect(Math.hypot(off.x - off0.x, off.y - off0.y)).toBeLessThan(12 * k);
      moved = Math.max(moved, Math.hypot(m.cube.x - base.cube!.x, m.cube.y - base.cube!.y));
    }
    await editor.mouse.up();
    // the cube really moved on screen while the samples were taken
    expect(moved).toBeGreaterThan(40 * k);

    // --- rotate tool: the rings in their colours where the editor grabs them, view ring grey ----
    await editor.getByTestId('scene-view-tool-rotate').click();
    await expect.poll(async () => (await gizmo(editor)).handles?.ry ?? null).not.toBeNull();
    await page.waitForTimeout(500);
    h = (await gizmo(editor)).handles!;
    for (const [handle, key] of [
      ['rx', 'x'],
      ['ry', 'y'],
      ['rz', 'z'],
      ['rv', 'screen'],
    ] as const) {
      const pt = h[handle]!;
      const d = await nearest(page, 'scene', toRender(pt), r, colour(key));
      console.log(`[sv02d] ${handle} at ${JSON.stringify(pt)}: ${d}`);
      expect(d!).toBeLessThan(TOL);
      expect((await overlayPx(editor, pt))[3]).toBe(0);
    }

    // --- SV02i free rotate: the faint disc inside the rings, yellower when hovered; a drag on it
    // rotates (one undo step) -----------------------------------------------------------------------
    const rf = h.rf!;
    expect((await overlayPx(editor, rf))[3]).toBe(0);
    await editor.mouse.move(rf.x + 400, rf.y + 250);
    await expect.poll(async () => (await gizmo(editor)).hover).toBeNull();
    await page.waitForTimeout(500);
    const cold = (await nearest(page, 'scene', toRender(rf), r, colour('active')))!;
    await editor.mouse.move(rf.x, rf.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('rf');
    await expect
      .poll(async () => (await nearest(page, 'scene', toRender(rf), r, colour('active')))!, {
        timeout: 15_000,
      })
      .toBeLessThan(cold - 0.02);
    console.log(`[sv02i] disc yellow distance cold ${cold}`);
    const rOf = async () =>
      (await sceneState(editor))!.scene.entities.find((e) => e.id === 'sv02d-cube')!.transform.r;
    const rStart = await rOf();
    const rDepth = (await sceneState(editor))!.undoDepth!;
    await editor.mouse.down();
    for (let i = 1; i <= 6; i++) await editor.mouse.move(rf.x + 6 * i, rf.y + 5 * i);
    await editor.mouse.up();
    await expect.poll(rOf).not.toEqual(rStart);
    console.log(`[sv02i] r after the free drag ${JSON.stringify(await rOf())}`);
    expect((await sceneState(editor))!.undoDepth).toBe(rDepth + 1);
    expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    await expect.poll(rOf).toEqual(rStart);

    // --- SV02g scale tool: cube tips + centre cube where the editor hit-tests them --------------
    await editor.getByTestId('scene-view-tool-scale').click();
    await expect(editor.getByTestId('scene-view-tool-scale')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(async () => (await gizmo(editor)).handles?.su ?? null).not.toBeNull();
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.gizmo
            ?.tool ?? null,
        { timeout: 15_000 },
      )
      .toBe('scale');
    await page.waitForTimeout(500);
    h = (await gizmo(editor)).handles!;
    for (const [handle, key] of [
      ['sx', 'x'],
      ['sy', 'y'],
      ['sz', 'z'],
      ['su', 'screen'],
    ] as const) {
      const pt = h[handle]!;
      const d = await nearest(page, 'scene', toRender(pt), r, colour(key));
      console.log(`[sv02g] ${handle} at ${JSON.stringify(pt)}: ${d}`);
      expect(d!).toBeLessThan(TOL);
      expect((await overlayPx(editor, pt))[3]).toBe(0);
      if (handle === 'su') continue;
      // the cube tip on the hit-tested axis end (the grab point is 75 % along the shaft)
      const end = {
        x: h.su!.x + (pt.x - h.su!.x) / 0.75,
        y: h.su!.y + (pt.y - h.su!.y) / 0.75,
      };
      const e = await nearest(page, 'scene', toRender(end), r, colour(key));
      console.log(`[sv02g] ${handle} tip at ${JSON.stringify(end)}: ${e}`);
      expect(e!).toBeLessThan(TOL);
    }
    // hover: the hovered cube handle turns yellow
    await editor.mouse.move(h.sy!.x, h.sy!.y);
    await expect.poll(async () => (await gizmo(editor)).hover).toBe('sy');
    await expect
      .poll(async () => (await nearest(page, 'scene', toRender(h.sy!), r, colour('active')))!, {
        timeout: 15_000,
      })
      .toBeLessThan(TOL);
    // drag the X handle outwards: s.x grows, y / z kept, one undo step (undo restores)
    const depth0 = (await sceneState(editor))!.undoDepth!;
    const sOf = async () =>
      (await sceneState(editor))!.scene.entities.find((e) => e.id === 'sv02d-cube')!.transform.s;
    const sg = h.sx!;
    const sd = { x: sg.x - h.su!.x, y: sg.y - h.su!.y };
    const sl = Math.hypot(sd.x, sd.y);
    await editor.mouse.move(sg.x, sg.y);
    await editor.mouse.down();
    for (let i = 1; i <= 6; i++)
      await editor.mouse.move(sg.x + (sd.x / sl) * 8 * i, sg.y + (sd.y / sl) * 8 * i);
    await editor.mouse.up();
    await expect.poll(async () => (await sOf())[0]).toBeGreaterThan(1.5);
    const s1 = await sOf();
    console.log(`[sv02g] scale after the X drag ${JSON.stringify(s1)}`);
    expect(s1.slice(1)).toEqual([1.2, 1.2]);
    expect((await sceneState(editor))!.undoDepth).toBe(depth0 + 1);
    expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    await expect.poll(sOf).toEqual([1.2, 1.2, 1.2]);
    await editor.getByTestId('scene-view-tool-move').click();
  } finally {
    await app.close();
  }
});
