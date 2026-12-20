// C401 / C402 (decision 0015 "Cameras", Q87 "Main Camera is the camera"): the Game view renders
// from the Main Camera's own pose / lens while its Live is empty; a Live shot (Virtual Camera /
// iPhone Camera) takes over with a blend.
//  - C402: a fresh scene is the Main Camera + its Orbit, Live empty, no Orbit Camera actor. The
//    Game view mouse drag writes the Main Camera's Orbit params.
//  - C403: the Orbit pivots on the world origin (Q90). SA06 / 0023: Orbit is a script (a core
//    module component on the runner): in Play the Orbit-driven Main Camera has one pose (no
//    ghost), its gizmo move tool is locked ("Driven by script: position") and a drag changes
//    nothing.
//  - Live = the iPhone Camera with a clip playing: the Main Camera blends to the phone pose,
//    composited (background 1); its gizmo is greyed, not draggable, with the note "Live: iPhone
//    Camera drives the camera" (inspector: the note + Clear Live; Pilot disabled with it). Clear
//    Live blends back to its own view over its blend time.
//  - "capture off after a clip left the camera frozen" (0015 finding 2): play, stop, disable the
//    iPhone Source -> the game camera is the Main Camera's own view (C402: not the next virtual
//    camera) within its blend time, the background fades out; the authored Live is unchanged.
//  - commands: Mod+Shift+V (camera.next) cycles [none, shots] as a scene edit (undoable);
//  - cameras persist: an added Virtual Camera, the Live and a moved Main Camera survive a restart.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { DEFAULT_ORBIT, type SceneOp } from '@render-riff/scene';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, addIphone, giveSceneViewRoom, play, toLayout } from './ui';
import { roleDataOf, rolePathOf, roleTypeOf } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Pt = { x: number; y: number };

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const cameras = (p: Page) => p.evaluate(() => window.__renderRiffStage3!.cameras());
const gameCamera = async (p: Page) =>
  (await p.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
const gameEye = async (p: Page): Promise<Vec3> => {
  const c = await gameCamera(p);
  return [c[12]!, c[13]!, c[14]!];
};
const mainCamera = async (editor: Page) =>
  (await sceneState(editor))!.scene.entities.find((e) => e.id === 'main-camera')!;
const live = async (editor: Page) => roleDataOf(await mainCamera(editor))['live'];
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());
const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

/** The default Orbit's eye (params at their defaults: yaw / pitch degrees) around `pivot`. */
function orbitEye(pivot: Vec3 = [0, 0, 0]): Vec3 {
  const y = (DEFAULT_ORBIT.yaw * Math.PI) / 180;
  const p = (DEFAULT_ORBIT.pitch * Math.PI) / 180;
  const d = DEFAULT_ORBIT.distance;
  return [
    pivot[0] + d * Math.cos(p) * Math.sin(y),
    pivot[1] + d * Math.sin(p),
    pivot[2] + d * Math.cos(p) * Math.cos(y),
  ];
}

/** Press at `from`, move in steps to `to`, release (the real mouse). */
async function drag(p: Page, from: Pt, to: Pt, steps = 12) {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  for (let i = 1; i <= steps; i++)
    await p.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
  await p.mouse.up();
}

/** Select an entity by its Hierarchy row, then show the Scene view again (same dock group). */
async function selectInHierarchy(editor: Page, id: string) {
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId(`hierarchy-row-${id}`).click();
  await activateTab(editor, 'Scene view');
}

async function withClip(prefix: string): Promise<string> {
  const userData = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  return userData;
}

test.describe.configure({ mode: 'serial' });

test('C402: capture off after a clip falls back to the Main Camera own view; camera.next cycles none + shots', async () => {
  test.setTimeout(300_000);
  const userData = await withClip('rr-e2e-c401-');
  const app = await launchApp({ userData });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // C402: the default scene: Live empty, no Orbit Camera, no iPhone anywhere
    expect(await live(editor)).toBeNull();
    const ids = (await sceneState(editor))!.scene.entities.map((e) => e.id);
    expect(ids).not.toContain('orbit-camera');
    expect(ids).not.toContain('iphone-camera');
    // adding the iPhone (Add > Input > iPhone) does not change Live
    await addIphone(editor, page);
    expect(await live(editor)).toBeNull();
    await apply(editor, [
      { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: 'iphone-camera' },
    ]);
    // no capture yet: the Main Camera's own view (its Orbit around the origin), no real image
    await expect.poll(async () => (await cameras(page)).blend, { timeout: 15_000 }).toBe(1);
    expect((await cameras(page)).live).toBeNull();
    expect(dist(await gameEye(page), orbitEye())).toBeLessThan(1e-3);
    expect(await live(editor)).toBe('iphone-camera');

    // a clip plays: the iPhone Camera is usable, the Main Camera blends to it (0.5 s)
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.state())).lastFrameId)
      .toBeGreaterThan(5);
    await expect
      .poll(async () => {
        const c = await cameras(page);
        return [c.live, c.mode, c.background];
      })
      .toEqual(['iphone-camera', 'phone', 1]);

    // stop the clip, switch the iPhone Source off: within the Main Camera's 1 s blend (+ the 1 s
    // staleness and some slack) the game camera is its own view, the real image is gone
    await page.evaluate(() => window.api!.capture.stopPlayback());
    await apply(editor, [
      {
        op: 'set',
        id: 'capture-source',
        path: rolePathOf('iphoneSource', 'enabled'),
        value: false,
      },
    ]);
    const t0 = Date.now();
    await expect
      .poll(
        async () => {
          const c = await cameras(page);
          return [c.live, c.mode, c.blend, c.background];
        },
        { timeout: 6_000 },
      )
      .toEqual([null, 'free', 1, 0]);
    console.log(`[c402] fallback after ${Date.now() - t0} ms`);
    expect(dist(await gameEye(page), orbitEye())).toBeLessThan(1e-3);
    // the authored Live is unchanged (the fallback is the output's, not a scene edit)
    expect(await live(editor)).toBe('iphone-camera');

    // camera.next (Mod+Shift+V in the editor): [none, iPhone Camera] -> none (a scene edit)
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.keyboard.press('ControlOrMeta+Shift+V');
    await expect.poll(() => live(editor)).toBeNull();
    await editor.keyboard.press('ControlOrMeta+Shift+V');
    await expect.poll(() => live(editor)).toBe('iphone-camera');
    await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => live(editor)).toBeNull();

    // RV04 (0015 C401 "buttons"): the Main Camera inspector's Next / Previous run the same commands
    await editor.getByTestId('hierarchy-row-main-camera').click();
    await editor.getByTestId('inspector-camera-next').click();
    await expect.poll(() => live(editor)).toBe('iphone-camera');
    await editor.getByTestId('inspector-camera-previous').click();
    await expect.poll(() => live(editor)).toBeNull();
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('C402 / C403: the Main Camera is the camera: Game view drag, gizmo on the ghost, Live iPhone lock, Clear Live', async () => {
  test.setTimeout(300_000);
  const userData = await withClip('rr-e2e-c402-');
  const app = await launchApp({ userData });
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
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');
    const main0 = await mainCamera(editor);
    expect(roleDataOf(main0)['live']).toBeNull();
    expect(main0.components.map((c) => c.type)).toEqual(['camera', 'orbit']);
    // P404: the behaviours (the Orbit) run in Play; Standalone keeps the Scene view tab in front
    await play(app.hook);
    await expect.poll(async () => dist(await gameEye(page), orbitEye())).toBeLessThan(1e-3);

    // --- Game view mouse drag: the Main Camera's Orbit params (yaw), distance kept ----------------
    const canvas = (await page.locator('canvas').first().boundingBox())!;
    const c0 = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    // right after the view opens (before the output's first HUD tick): F407, the UI used to drop
    // it as if the camera were the phone's
    await drag(page, c0, { x: c0.x + 120, y: c0.y });
    await expect
      .poll(async () => dist(await gameEye(page), orbitEye()), {
        message:
          'the Game view drag did not move the Main Camera (dropped by the output UI? stage3-shell useStage3Input mode)',
      })
      .toBeGreaterThan(0.1);
    expect(Math.hypot(...(await gameEye(page)))).toBeCloseTo(DEFAULT_ORBIT.distance, 3);
    const dragged = await gameEye(page);

    // --- SA06 / 0023: the Orbit is a script: one pose, no ghost, the driven transform read-only --
    await page.evaluate(() =>
      window.__renderRiffStage3!.setViewCamera('scene', {
        target: [0, 0, 0],
        yaw: 0.5,
        pitch: 0.35,
        distance: 6,
      }),
    );
    await editor.waitForTimeout(600);
    await selectInHierarchy(editor, 'main-camera');
    await expect.poll(async () => (await gizmo(editor)).target).toBe('main-camera');
    await expect.poll(async () => (await gizmo(editor)).handles?.x ?? null).not.toBeNull();
    // the Orbit writes the transform: the move tool is locked, one pose
    await expect.poll(async () => (await gizmo(editor)).locked).toBe('Driven by script: position');
    const liveIcons = () => editor.evaluate(() => window.__renderRiffSceneTab!.icons());
    const at = (w: Vec3) => editor.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), w);
    const t0 = main0.transform.t as Vec3;
    const px = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
    // the icon where the Game view renders from (the effective pose)
    await expect
      .poll(async () => px((await liveIcons())['main-camera']!, (await at(await gameEye(page)))!))
      .toBeLessThan(2);
    // a drag of the locked handle changes nothing: no authored edit, the Game view stays
    const origin = (await editor.evaluate(
      (w) => window.__renderRiffSceneTab!.clientPoint(w),
      await gameEye(page),
    ))!;
    const hx = (await gizmo(editor)).handles!.x!;
    const l = Math.hypot(hx.x - origin.x, hx.y - origin.y) || 1;
    const pushX = (h: Pt): Pt => ({
      x: h.x + ((hx.x - origin.x) / l) * 80,
      y: h.y + ((hx.y - origin.y) / l) * 80,
    });
    await drag(editor, hx, pushX(hx));
    await editor.waitForTimeout(300);
    expect((await mainCamera(editor)).transform.t).toEqual(t0);
    expect((await mainCamera(editor)).transform).toEqual(main0.transform);
    expect((await gizmo(editor)).active).toBeNull();
    expect(dist(await gameEye(page), dragged)).toBeLessThan(1e-3);

    // --- Live = the iPhone Camera, a clip plays: the Main Camera blends to the phone ------------
    await addIphone(editor, page);
    await apply(editor, [
      { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: 'iphone-camera' },
    ]);
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect
      .poll(
        async () => {
          const c = await cameras(page);
          return [c.live, c.mode, c.background, c.blend];
        },
        { timeout: 15_000 },
      )
      .toEqual(['iphone-camera', 'phone', 1, 1]);
    // the gizmo is greyed with the note and not draggable; Pilot is disabled with the same reason
    await selectInHierarchy(editor, 'main-camera');
    const note = 'Live: iPhone Camera drives the camera';
    await expect.poll(async () => (await gizmo(editor)).locked).toBe(note);
    // SV02f: the engine draws the greyed gizmo; the note is editor UI text under its origin
    const lockNote = editor.getByTestId('scene-view-live-lock');
    await expect(lockNote).toHaveText(note);
    await expect(lockNote).not.toHaveAttribute('hidden');
    // C403: a Main Camera driven by a Live shot keeps the C402 lock
    const before = (await mainCamera(editor)).transform.t;
    // aim the Scene view at the phone-driven pose, so the handle is inside the view whatever the
    // panel sizes (K1: with 18 px chrome the view's aspect changed and the handle fell off its left
    // edge, onto the Hierarchy, which the drag then selected)
    await page.evaluate(
      (target) =>
        window.__renderRiffStage3!.setViewCamera('scene', {
          target,
          yaw: 0.5,
          pitch: 0.35,
          distance: 6,
        }),
      before as Vec3,
    );
    await editor.waitForTimeout(600);
    const hx2 = (await gizmo(editor)).handles!.x!;
    const view = (await editor.getByTestId('scene-view').boundingBox())!;
    for (const p of [hx2, pushX(hx2)]) {
      expect(p.x).toBeGreaterThan(view.x);
      expect(p.x).toBeLessThan(view.x + view.width);
      expect(p.y).toBeGreaterThan(view.y);
      expect(p.y).toBeLessThan(view.y + view.height);
    }
    await drag(editor, hx2, pushX(hx2));
    await editor.waitForTimeout(300);
    expect((await mainCamera(editor)).transform.t).toEqual(before);
    expect((await gizmo(editor)).active).toBeNull();
    await expect(editor.getByTestId('scene-view-pilot')).toBeDisabled();
    await expect(editor.getByTestId('scene-view-pilot')).toHaveAttribute('data-tip', note);
    await expect(editor.getByTestId('scene-view-align')).toBeDisabled();

    // --- inspector: the note + Clear Live; clearing blends back over the Camera blend (1 s) ------
    await activateTab(editor, 'Inspector');
    await expect(editor.getByTestId('inspector-transform-live-lock')).toHaveText(note);
    await editor.getByTestId('inspector-clear-live').click();
    await expect.poll(() => live(editor)).toBeNull();
    await expect
      .poll(async () => {
        const c = await cameras(page);
        return [c.live, c.mode];
      })
      .toEqual([null, 'free']);
    await expect.poll(async () => (await cameras(page)).blend, { timeout: 5_000 }).toBe(1);
    expect((await cameras(page)).background).toBe(0);
    const back = await gameEye(page);
    expect(dist(back, dragged)).toBeLessThan(1e-3); // the Orbit around the origin again
    await expect(editor.getByTestId('inspector-transform-live-lock')).toHaveCount(0);
    // the Live lock is gone (the Orbit script still drives the transform in Play: SA06)
    await activateTab(editor, 'Scene view');
    await expect.poll(async () => (await gizmo(editor)).locked).toBe('Driven by script: position');
    await expect(editor.getByTestId('scene-view-live-lock')).toHaveText(
      'Driven by script: position',
    );
    await expect(editor.getByTestId('scene-view-pilot')).toBeEnabled();
    // one undo step brings the Live back
    await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => live(editor)).toBe('iphone-camera');
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('cameras persist: an added Virtual Camera, the Live and a moved Main Camera survive a restart', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-c401-persist-'));
  // launchApp seeds the sketch root only when it owns it: seed it the same way here
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-c401-persist-sk-')));
  let saved: SceneStateView['scene'] | undefined;
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = app.hook;
      await expect
        .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-virtual-camera').click();
      await expect
        .poll(async () =>
          (await sceneState(editor))!.scene.entities.some(
            (e) => roleTypeOf(e) === 'virtualCamera' && e.name === 'Virtual Camera',
          ),
        )
        .toBe(true);
      const vc = (await sceneState(editor))!.scene.entities.find(
        (e) => e.name === 'Virtual Camera',
      )!;
      await apply(editor, [
        { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: vc.id },
      ]);
      // the output renders from it (no capture: it is usable)
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await expect.poll(async () => (await cameras(page)).live, { timeout: 15_000 }).toBe(vc.id);
      // C402: a moved Main Camera (with Live set: the move is a scene edit like any other)
      await apply(editor, [
        { op: 'set', id: 'main-camera', path: ['transform', 't'], value: [0.5, 0.25, -1] },
      ]);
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
      expect((await sceneState(again.hook.editor))!.scene).toEqual(saved);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
