// C401 (decision 0015 "Cameras", "Live choice"): the Game view renders from the Main Camera's live
// virtual camera.
//  - S401: the default scene has no iPhone: it is Main Camera live on the Orbit Camera. With the
//    iPhone added (Live = the iPhone Camera, as before S401): while a clip plays the game camera is
//    the phone pose, composited (real-image background weight 1);
//  - "capture off after a clip left the camera frozen" (0015 finding 2): play, stop, disable the
//    iPhone Source -> the game camera moves to the fallback (the Orbit Camera) within its blend-in
//    time, the background fades out;
//  - commands: Mod+Shift+V (camera.next) sets the Main Camera's Live in the scene (undoable);
//  - cameras persist: an added Virtual Camera and the Live survive a restart.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { DEFAULT_ORBIT, type SceneOp } from '@render-riff/scene';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, addIphone, toLayout } from './ui';

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const cameras = (p: Page) => p.evaluate(() => window.__renderRiffStage3!.cameras());
const gameCamera = async (p: Page) =>
  (await p.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
const live = async (editor: Page) =>
  (await sceneState(editor))!.scene.entities.find((e) => e.id === 'main-camera')!.actor.data[
    'live'
  ];

/** The default Orbit Camera's eye (params at their defaults: yaw / pitch degrees around the origin). */
function orbitEye(): [number, number, number] {
  const y = (DEFAULT_ORBIT.yaw * Math.PI) / 180;
  const p = (DEFAULT_ORBIT.pitch * Math.PI) / 180;
  const d = DEFAULT_ORBIT.distance;
  return [d * Math.cos(p) * Math.sin(y), d * Math.sin(p), d * Math.cos(p) * Math.cos(y)];
}

test.describe.configure({ mode: 'serial' });

test('the Main Camera shows the iPhone Camera; capture off after a clip falls back to the Orbit Camera', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-c401-'));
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
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // S401: the default scene is the Orbit Camera, no iPhone anywhere
    expect(await live(editor)).toBe('orbit-camera');
    expect((await sceneState(editor))!.scene.entities.some((e) => e.id === 'iphone-camera')).toBe(
      false,
    );
    // adding the iPhone (Add > Input > iPhone) does not change Live
    await addIphone(editor, page);
    expect(await live(editor)).toBe('orbit-camera');
    await apply(editor, [
      { op: 'set', id: 'main-camera', path: ['actor', 'data', 'live'], value: 'iphone-camera' },
    ]);
    // no capture yet: the first usable virtual camera (the Orbit Camera), no real image
    await expect
      .poll(async () => (await cameras(page)).live, { timeout: 15_000 })
      .toBe('orbit-camera');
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

    // stop the clip, switch the iPhone Source off: within the Orbit Camera's 2 s blend-in (+ the
    // 1 s staleness and some slack) the game camera is the Orbit Camera, the real image is gone
    await page.evaluate(() => window.api!.capture.stopPlayback());
    await apply(editor, [
      { op: 'set', id: 'capture-source', path: ['actor', 'data', 'enabled'], value: false },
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
      .toEqual(['orbit-camera', 'free', 1, 0]);
    console.log(`[c401] fallback after ${Date.now() - t0} ms`);
    const c2w = await gameCamera(page);
    const eye = orbitEye();
    for (let i = 0; i < 3; i++) expect(c2w[12 + i]!).toBeCloseTo(eye[i]!, 3);
    // the authored Live is unchanged (the fallback is the output's, not a scene edit)
    expect(await live(editor)).toBe('iphone-camera');

    // camera.next (Mod+Shift+V in the editor): the Live becomes the Orbit Camera (a scene edit)
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.keyboard.press('ControlOrMeta+Shift+V');
    await expect.poll(() => live(editor)).toBe('orbit-camera');
    await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => live(editor)).toBe('iphone-camera');
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('cameras persist: an added Virtual Camera and the Live survive a restart', async () => {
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
            (e) => e.actor.type === 'virtualCamera' && e.name === 'Virtual Camera',
          ),
        )
        .toBe(true);
      const vc = (await sceneState(editor))!.scene.entities.find(
        (e) => e.name === 'Virtual Camera',
      )!;
      await apply(editor, [
        { op: 'set', id: 'main-camera', path: ['actor', 'data', 'live'], value: vc.id },
      ]);
      // the output renders from it (no capture: it is usable)
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await expect.poll(async () => (await cameras(page)).live, { timeout: 15_000 }).toBe(vc.id);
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
