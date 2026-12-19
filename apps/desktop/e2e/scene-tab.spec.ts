// SC08 (decision 0014 addendum Q16): the Scene view is an editor dock tab. The output renders the
// scene view at the tab's size into an off-screen canvas and streams each frame as a transferred
// ImageBitmap on the link's frame port; the editor draws it with `bitmaprenderer`.
//  - the tab shows the scene: a red cube added through the editor's scene hook in front of the
//    scene camera is red at its projected point in the TAB's canvas;
//  - a resize reaches the output (debounced) and the bitmap takes the new size;
//  - a hidden tab (another tab in front, Show layout via F5) stops rendering and sending (the
//    sent counter stands still, the view leaves the graph); shown again, it resumes with the
//    same camera; free-camera keys in the focused tab move the scene camera (W with the right
//    button held, SC04); Delete with the tab
//    focused deletes the selected entity (scene edit scope);
//  - narrow width keeps it streaming; an output reload, then a device loss, the stream resumes.
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type {} from '../src/renderer/src/scene-view/scene-tab-boot'; // __renderRiffSceneTab typing
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test, type Hook } from './fixtures';
import { TIMING, timingOn } from './perf';
import { activateTab, toLayout, waitDockForWidth } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];

const editorStats = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.stats());
const outputStats = (p: Page) => p.evaluate(() => window.__renderRiffTest!.sceneTab!.stats());
const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const status = (p: Page) => p.getByTestId('scene-view').getAttribute('data-status');
const sceneViewFrames = async (p: Page) =>
  (await p.evaluate(() => window.__renderRiffTest!.graph.stats())).viewFrames['scene'] ?? 0;

/** 3 m along the camera's forward axis (-Z column of cameraToWorld). */
const ahead = (c2w: number[]): Vec3 => [
  c2w[12]! - 3 * c2w[8]!,
  c2w[13]! - 3 * c2w[9]!,
  c2w[14]! - 3 * c2w[10]!,
];

async function setEditorSize(hook: Hook, size: { width: number; height: number } | null) {
  const was = await hook.app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [width, height] = win.getContentSize() as [number, number];
    if (s) win.setContentSize(s.width, s.height);
    return { width, height };
  }, size);
  if (size) {
    await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(size.width);
    await waitDockForWidth(hook.editor); // F403: the dock tree for that width is built
  }
  return was;
}

/** Received frames go up by at least `n` (and the output's sent counter with them). */
async function streams(hook: Hook, n = 10) {
  const r0 = (await editorStats(hook.editor)).received;
  await expect
    .poll(async () => (await editorStats(hook.editor)).received, { timeout: 30_000 })
    .toBeGreaterThan(r0 + n);
  await expect.poll(() => status(hook.editor)).toBe('live');
}

test.describe.configure({ mode: 'serial' });

test(
  'SC08: the scene view tab streams the scene, follows resize, stops when hidden, survives reloads',
  { tag: TIMING },
  async () => {
    test.setTimeout(300_000);
    const app = await launchApp();
    try {
      const h = app.hook;
      const { editor, page } = h;
      await expect
        .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await toLayout(editor, 'production');
      // the tab exists but Code is in front: nothing is asked of the output
      expect((await outputStats(page)).open).toBe(false);

      // stage-3 view closed: the tab says so
      await activateTab(editor, 'Scene view');
      await expect.poll(() => status(editor)).toBe('stage3-closed');
      await expect(editor.getByTestId('scene-view')).toContainText('Stage-3 view is closed');
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await streams(h);
      const out = await outputStats(page);
      const ed = await editorStats(editor);
      console.log(
        `[sc08] tab ${JSON.stringify(ed.view)} canvas ${JSON.stringify(out.canvas)} sent ${out.sent} dropped ${out.dropped}`,
      );
      expect(out.open).toBe(true);
      expect(out.size).toEqual(ed.view);
      // the bitmap = the output canvas = the render size, at the tab's aspect
      expect(ed.size).toEqual(out.canvas);
      const aspect = (s: { width: number; height: number }) => s.width / s.height;
      expect(Math.abs(aspect(ed.size!) - aspect(ed.view!))).toBeLessThan(0.02);
      expect(await editor.evaluate(() => window.__renderRiffSceneTab!.canvasSize())).toEqual(
        ed.size,
      );
      // never posted without the transfer list: post stays well under a readback (SC07: 14.5 ms)
      const postP95 = [...out.postMs].sort((a, b) => a - b)[Math.floor(out.postMs.length * 0.95)]!;
      if (timingOn()) expect(postP95).toBeLessThan(3); // TS10: a timing assert (e2e/perf.ts)

      // --- the picture: a red cube in front of the scene camera is red in the tab -------------
      const cam = await page.evaluate(() => window.__renderRiffStage3!.sceneCamera());
      expect(cam).not.toBeNull();
      const at = ahead(cam!);
      // SV02f: sampled 0.25 m right of the cube's centre: the engine now draws the actor icons into
      // the picture, and the scene camera looks at the origin where several icons sit
      const c2w = cam!;
      const probe: Vec3 = [at[0] + 0.25 * c2w[0]!, at[1] + 0.25 * c2w[1]!, at[2] + 0.25 * c2w[2]!];
      const uv = await page.evaluate((w) => window.__renderRiffStage3!.project(w, 'scene'), probe);
      expect(uv).not.toBeNull();
      const sample = () =>
        editor.evaluate(([u, v]) => window.__renderRiffSceneTab!.sample(u!, v!), [
          uv!.u,
          uv!.v,
        ] as const);
      const red = (s: Awaited<ReturnType<typeof sample>>) =>
        !!s && s.rgb[0] > 90 && s.rgb[0] > 2.5 * s.rgb[1] && s.rgb[0] > 2.5 * s.rgb[2];
      const before = await sample();
      expect(red(before)).toBe(false);
      const cube: Entity = testEntity({
        id: 'tab-cube',
        name: 'Tab cube',
        parent: null,
        transform: { t: at, r: rot(), s: [0.8, 0.8, 0.8] },
        role: 'mesh',
        sub: 'cube',
        data: { color: [1, 0, 0] },
        components: [],
      });
      await apply(editor, [{ op: 'add', entities: [cube] }]);
      await expect.poll(async () => red(await sample()), { timeout: 15_000 }).toBe(true);
      const lit = (await sample())!;
      console.log(
        `[sc08] tab pixel before ${JSON.stringify(before)} with cube ${JSON.stringify(lit)}`,
      );
      expect(lit.lit).toBeGreaterThan(0); // not a black frame

      // --- resize: the new size reaches the output and the bitmap follows -----------------------
      const size0 = (await editorStats(editor)).size!;
      const win0 = await setEditorSize(h, null);
      await setEditorSize(h, { width: win0.width - 240, height: win0.height - 120 });
      await expect
        .poll(async () => (await editorStats(editor)).size, { timeout: 15_000 })
        .not.toEqual(size0);
      const resized = await editorStats(editor);
      expect(resized.sent).toEqual(resized.view);
      expect((await outputStats(page)).canvas).toEqual(resized.size);
      expect(await editor.evaluate(() => window.__renderRiffSceneTab!.canvasSize())).toEqual(
        resized.size,
      );
      await setEditorSize(h, win0);

      // --- hidden tab: rendering and sending stop -------------------------------------------------
      const camBefore = await page.evaluate(() => window.__renderRiffStage3!.sceneCamera());
      await activateTab(editor, 'Code');
      await expect.poll(async () => (await outputStats(page)).open).toBe(false);
      const sent0 = (await outputStats(page)).sent;
      const frames0 = await sceneViewFrames(page);
      await page.waitForTimeout(600);
      expect((await outputStats(page)).sent).toBe(sent0);
      expect(await sceneViewFrames(page)).toBe(frames0);
      expect(
        (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views.map(
          (v) => v.name,
        ),
      ).not.toContain('scene');
      // shown again: same camera, the stream resumes
      await activateTab(editor, 'Scene view');
      await streams(h);
      expect(await page.evaluate(() => window.__renderRiffStage3!.sceneCamera())).toEqual(
        camBefore,
      );

      // --- input in the focused tab: free-camera keys move the scene camera -----------------------
      // (SC04, Unity: W flies only while the right button is held; plain W is the Move tool)
      await editor.getByTestId('scene-view').click();
      await expect(editor.getByTestId('scene-view')).toBeFocused();
      await editor.mouse.down({ button: 'right' });
      await editor.keyboard.press('w');
      await editor.mouse.up({ button: 'right' });
      await expect
        .poll(() => page.evaluate(() => window.__renderRiffStage3!.sceneCamera()))
        .not.toEqual(camBefore);
      // the scene edit scope: Delete with the tab focused deletes the selected entity
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-row-tab-cube').click();
      await editor.getByTestId('scene-view').focus();
      await editor.keyboard.press('Delete');
      await expect
        .poll(async () =>
          (await sceneState(editor))?.scene.entities.some((e) => e.id === 'tab-cube'),
        )
        .toBe(false);

      // --- F5 (Show has no scene view) stops it; back in Production it streams again --------------
      await toLayout(editor, 'show');
      await expect.poll(async () => (await outputStats(page)).open).toBe(false);
      await toLayout(editor, 'production');
      await activateTab(editor, 'Scene view');
      await streams(h);

      // --- narrow width: the centre group stays in the dock, the tab keeps streaming ---------------
      await setEditorSize(h, { width: 900, height: win0.height });
      await expect
        .poll(() => editor.locator('[data-dock-narrow]').getAttribute('data-dock-narrow'))
        .toBe('rail');
      await activateTab(editor, 'Scene view');
      await streams(h);
      await setEditorSize(h, win0);
      await activateTab(editor, 'Scene view');
      await streams(h);

      // --- output reload: the tab waits, the new output gets the tab state, the stream resumes ----
      await page.reload();
      await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
        timeout: 90_000,
      });
      // R413 (review 4b F1): the reloaded output reopens the stage-3 view (last-good) by itself
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 60_000,
      });
      await streams(h);
      expect((await outputStats(page)).open).toBe(true);
      // closed from the editor: the tab says so, and its button opens the view again
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await expect.poll(() => status(editor), { timeout: 30_000 }).toBe('stage3-closed');
      await editor.getByTestId('scene-view-open-stage3').click();
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await streams(h);
      expect((await outputStats(page)).open).toBe(true);

      // --- device loss: the host recovers on a new device and the stream resumes ------------------
      const rec0 = (await page.evaluate(() => window.__renderRiffTest!.graph.failure.stats()))
        .recovery.count;
      await page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.__renderRiffTest!.graph.failure.stats())).recovery
              .count,
          { timeout: 15_000 },
        )
        .toBe(rec0 + 1);
      await streams(h);
      const fin = await outputStats(page);
      console.log(
        `[sc08] end: sent ${fin.sent} dropped ${fin.dropped} errors ${fin.errors} postMs p50 ${[...fin.postMs].sort((a, b) => a - b)[fin.postMs.length >> 1]}`,
      );
      expect(fin.errors).toBe(0);
    } finally {
      await app.close();
    }
  },
);
