// P404 (decision 0015 Q106-Q112): Play / Stop with PIE (the editor's Game view tab) and Play
// Standalone (the output window).
//  - Edit (the start) pauses the behaviours: the Orbit-driven Main Camera sits at its authored
//    pose, a Game view drag does not move it; Play runs the Orbit (and the drag moves it).
//  - A cube moved during Play is back at its authored pose after Stop, in both windows, and the
//    scene file never saw the Play move; undo covers only the Play-time edit.
//  - A shader applied during Play stays after Stop (it is a file / live code, not the scene).
//  - The Game view tab receives frames only while it is the visible tab.
//  - Play Standalone shows the output window (background mode: shown, still off-screen); Stop
//    keeps it shown (decided: a show operator's projector must not go dark on Stop).
//  - "Start in Play Standalone" survives a restart: the next start plays at once, output shown.
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { DEFAULT_ENTITY_IDS, type Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/play/play-boot';
import type {} from '../src/renderer/src/game-view/game-tab-boot';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { BASE_GLSL, FAST_GLSL, expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout, uiLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });
test.use({ app: 'play' });

const MAIN = DEFAULT_ENTITY_IDS.mainCamera;

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const playState = (editor: Page) => editor.evaluate(() => window.__renderRiffPlay!.state());
const outputPlaying = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.play!.playing());
const apply = (editor: Page, ops: unknown[]) =>
  editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o as never), ops);
const eye = async (h: Hook) => {
  const c = await h.page.evaluate(() => window.__renderRiffStage3?.gameCamera() ?? null);
  return c ? [c[12]!, c[13]!, c[14]!] : null;
};
const dist = (a: number[] | null, b: number[]) =>
  a ? Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) : Infinity;

const outputWindow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow, screen }) => {
    const ds = screen.getAllDisplays().map((d) => d.bounds);
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'render-riff output')!;
    const b = w.getBounds();
    const off = ds.every(
      (d) =>
        b.x >= d.x + d.width ||
        b.x + b.width <= d.x ||
        b.y >= d.y + d.height ||
        b.y + b.height <= d.y,
    );
    return { visible: w.isVisible(), off, focused: w.isFocused() };
  });

/** Drag across the Game view tab's picture (the Main Camera's Orbit, C402). */
async function dragGameView(editor: Page): Promise<void> {
  const box = (await editor.getByTestId('game-view').boundingBox())!;
  const c0 = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await editor.mouse.move(c0.x, c0.y);
  await editor.mouse.down();
  for (let i = 1; i <= 12; i++) await editor.mouse.move(c0.x + 15 * i, c0.y);
  await editor.mouse.up();
}

const cube: Entity = testEntity({
  id: 'p404-cube',
  name: 'Cube',
  parent: null,
  transform: { t: [1, 0.5, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0.2, 0.2] },
  components: [],
});

test('the app starts in Edit with the output window hidden; Edit pauses the Orbit, Play runs it', async ({
  hook,
}) => {
  test.setTimeout(180_000);
  const { editor, page, app } = hook;
  await expect.poll(async () => (await state(editor))?.origin, { timeout: 30_000 }).toBeTruthy();
  expect(await playState(editor)).toEqual({ mode: 'edit', target: null });
  expect(await outputPlaying(hook)).toBe(false);
  expect(await outputWindow(app)).toMatchObject({ visible: false, focused: false });
  await expect(editor.locator('main')).toHaveAttribute('data-playing', 'false');
  await expect(editor.getByTestId('chip-play')).toHaveText('Edit');
  await expect(editor.getByTestId('header-stop')).toBeDisabled();

  // the stage-3 view (the scene's cameras) and the Game view tab
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await activateTab(editor, 'Game view');
  // the Orbit-driven Main Camera, moved in Edit: the Game view shows its authored pose
  const authored = [0.5, 1.5, 6];
  await apply(editor, [{ op: 'set', id: MAIN, path: ['transform', 't'], value: authored }]);
  await expect
    .poll(async () => dist(await eye(hook), authored), { timeout: 15_000 })
    .toBeLessThan(1e-3);
  // a drag on the Game view writes the Orbit params, but the paused Orbit does not move it
  await dragGameView(editor);
  await hook.waitFrames(20);
  expect(dist(await eye(hook), authored)).toBeLessThan(1e-3);

  // Play (header): the Orbit drives the camera from its start (the Orbit params reset by the
  // restart path), the editor is tinted, the output plays
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  expect(await playState(editor)).toEqual({ mode: 'play', target: 'pie' });
  await expect(editor.locator('main')).toHaveAttribute('data-playing', 'true');
  await expect(editor.getByTestId('chip-play')).toHaveText('Playing (Game view)');
  await expect(editor.getByTestId('header-play')).toHaveAttribute('aria-pressed', 'true');
  const tint = await editor
    .getByTestId('header')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(tint).toBe('rgb(16, 35, 58)'); // --vj-play-tint
  await expect.poll(async () => dist(await eye(hook), authored)).toBeGreaterThan(1);
  const start = (await eye(hook))!;
  expect(Math.hypot(...start)).toBeCloseTo(4, 2); // the default Orbit: 4 m around the origin
  // the drag moves it now
  await dragGameView(editor);
  await expect.poll(async () => dist(await eye(hook), start)).toBeGreaterThan(0.5);
  // Stop (Mod+P, the Game view tab has the focus): back to the authored pose
  await editor.keyboard.press('ControlOrMeta+P');
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(async () => dist(await eye(hook), authored)).toBeLessThan(1e-3);
  await expect(editor.locator('main')).toHaveAttribute('data-playing', 'false');
  // the Edit-time move stays (it is authored); put the default pose back for the next tests
  await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
});

test('a cube moved during Play is back at its authored pose after Stop; the file never saw it', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor, page, sketchRoot } = hook;
  const file = join(sketchRoot, 'scenes', 'main.scene.json');
  const fileCube = async () => {
    const doc = JSON.parse(await readFile(file, 'utf8')) as { scene: { entities: Entity[] } };
    return doc.scene.entities.find((e) => e.id === cube.id)?.transform.t ?? null;
  };
  const cubeT = async (p: Page) =>
    (await state(p))?.scene.entities.find((e) => e.id === cube.id)?.transform.t ?? null;
  await apply(editor, [{ op: 'add', entities: [cube] }]);
  await expect.poll(fileCube, { timeout: 10_000 }).toEqual([1, 0.5, 0]); // autosaved (Edit)
  const editDepth = (await state(editor))!.undoDepth!;

  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  expect((await state(editor))!.undoDepth).toBe(0); // undo covers only the Play-time edits
  await apply(editor, [{ op: 'set', id: cube.id, path: ['transform', 't'], value: [-2, 1, 3] }]);
  await expect.poll(() => cubeT(page)).toEqual([-2, 1, 3]); // the output sees the override
  expect((await state(editor))!.undoDepth).toBe(1);
  await page.waitForTimeout(1200); // past the autosave debounce (400 ms)
  expect(await fileCube()).toEqual([1, 0.5, 0]);

  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(() => cubeT(editor)).toEqual([1, 0.5, 0]);
  await expect.poll(() => cubeT(page)).toEqual([1, 0.5, 0]);
  expect((await state(editor))!.undoDepth).toBe(editDepth); // the Edit history is back
  await page.waitForTimeout(800);
  expect(await fileCube()).toEqual([1, 0.5, 0]);
});

test('RV02: Stop in the middle of a gizmo drag ends the drag: the authored scene, the history and the file are untouched', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor, page, sketchRoot } = hook;
  const id = 'rv02-drag-cube';
  const file = join(sketchRoot, 'scenes', 'main.scene.json');
  const fileT = async () => {
    const doc = JSON.parse(await readFile(file, 'utf8')) as { scene: { entities: Entity[] } };
    return doc.scene.entities.find((e) => e.id === id)?.transform.t ?? null;
  };
  const tOf = async (p: Page) =>
    (await state(p))?.scene.entities.find((e) => e.id === id)?.transform.t ?? null;
  // a cube 3 m in front of the Scene view camera (authored, autosaved in Edit)
  if (!(await page.evaluate(() => window.__renderRiffStage3 !== undefined))) {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
  }
  await activateTab(editor, 'Scene view');
  await expect
    .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
    .toBe('live');
  const c2w = (await page.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
  const at: [number, number, number] = [
    c2w[12]! - 3 * c2w[8]!,
    c2w[13]! - 3 * c2w[9]!,
    c2w[14]! - 3 * c2w[10]!,
  ];
  await apply(editor, [
    {
      op: 'add',
      entities: [{ ...cube, id, name: 'Drag cube', transform: { ...cube.transform, t: at } }],
    },
  ]);
  await expect.poll(fileT, { timeout: 10_000 }).toEqual(at);
  const editDepth = (await state(editor))!.undoDepth!;

  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await activateTab(editor, 'Scene view');
  await expect
    .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
    .toBe('live');
  // pick the cube, grab the X arrow
  const centre = (await editor.evaluate((w) => window.__renderRiffSceneTab!.clientPoint(w), at))!;
  await editor.mouse.click(centre.x - 14, centre.y + 14);
  await expect
    .poll(async () => (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target)
    .toBe(id);
  await expect
    .poll(
      async () =>
        (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).handles?.x ?? null,
    )
    .not.toBeNull();
  const hx = (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).handles!.x!;
  const dx = hx.x - centre.x;
  const dy = hx.y - centre.y;
  const l = Math.hypot(dx, dy) || 1;
  const step = (i: number) => ({ x: hx.x + (dx / l) * 6 * i, y: hx.y + (dy / l) * 6 * i });
  await editor.mouse.move(hx.x, hx.y);
  await editor.mouse.down();
  for (let i = 1; i <= 6; i++) await editor.mouse.move(step(i).x, step(i).y);
  await expect.poll(async () => (await tOf(page))?.[0]).not.toBe(at[0]); // the override moves
  // Stop (the command path: key / output window / MIDI all end here) while the mouse is held
  await editor.evaluate(() => window.__renderRiffPlay!.run('stop'));
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  // keep dragging, then release
  for (let i = 7; i <= 14; i++) await editor.mouse.move(step(i).x, step(i).y);
  await editor.mouse.up();
  await hook.waitFrames(10);
  expect(await tOf(editor)).toEqual(at); // the authored scene is untouched
  await expect.poll(() => tOf(page)).toEqual(at);
  const st = (await state(editor))!;
  expect(st.undoDepth).toBe(editDepth); // the rest of the drag recorded no undo step
  expect(st.canRedo).toBe(false);
  await page.waitForTimeout(1200); // past the autosave debounce (400 ms)
  expect(await fileT()).toEqual(at); // and nothing was written
  await apply(editor, [{ op: 'remove', id }]);
  await activateTab(editor, 'Game view');
});

test('a shader applied during Play survives Stop', async ({ hook }) => {
  const { editor } = hook;
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  const r = await hook.apply(FAST_GLSL);
  expect(r.status).toBe('applied');
  const revision = (await hook.stats()).computeRevision;
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await hook.waitFrames(30);
  expect((await hook.stats()).computeRevision).toBe(revision); // nothing rolled back
  const sources = await hook.page.evaluate(() => window.__renderRiffTest!.engineStats());
  expect(sources.computeRevision).toBe(r.revision);
  await hook.apply(BASE_GLSL);
});

test('the Game view tab gets frames only while it is the visible tab', async ({ hook }) => {
  const { editor, page } = hook;
  const outStats = () => page.evaluate(() => window.__renderRiffTest!.gameTab!.stats());
  const received = () => editor.evaluate(() => window.__renderRiffGameTab!.stats().received);
  await activateTab(editor, 'Game view');
  await expect.poll(async () => (await outStats()).open).toBe(true);
  const r0 = await received();
  await expect.poll(received).toBeGreaterThan(r0 + 20);
  await expect(editor.getByTestId('game-view')).toHaveAttribute('data-status', 'live');
  // the picture is the game view (not black: the default scene's grid / sun-lit ground)
  const lit = await editor.evaluate(() => {
    const px = window.__renderRiffGameTab!.pixels(64, 36)!;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 30) n++;
    return n / (px.length / 4);
  });
  expect(lit).toBeGreaterThan(0.05);
  // another tab in front: the output stops sending
  await activateTab(editor, 'Code');
  await expect.poll(async () => (await outStats()).open).toBe(false);
  const sent = (await outStats()).sent;
  await hook.waitFrames(60);
  expect((await outStats()).sent - sent).toBeLessThanOrEqual(2); // at most what was in flight
  await activateTab(editor, 'Game view');
  await expect.poll(async () => (await outStats()).sent).toBeGreaterThan(sent + 10);
});

test('Play Standalone shows the output window (off-screen in background mode); Stop keeps it shown; Show targets', async ({
  hook,
}) => {
  const { editor, app } = hook;
  expect(await outputWindow(app)).toMatchObject({ visible: false });
  await editor.getByTestId('header-standalone').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  expect(await playState(editor)).toEqual({ mode: 'play', target: 'standalone' });
  await expect.poll(async () => (await outputWindow(app)).visible).toBe(true);
  expect(await outputWindow(app)).toMatchObject({ off: true, focused: false });
  await expect(editor.getByTestId('chip-play')).toHaveText('Playing (Standalone)');
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  expect(await outputWindow(app)).toMatchObject({ visible: true, off: true, focused: false });
  // Show layout: the Play / Standalone / Stop / Restart targets are >= 18 px (K1: one height)
  await toLayout(editor, 'show');
  for (const id of ['header-play', 'header-standalone', 'header-stop', 'header-restart'])
    expect((await editor.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(18);
  // Play in Show stays in Show (the Game view tab is Production's; it is not forced forward)
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  expect(await uiLayout(editor)).toBe('show');
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await toLayout(editor, 'production');
  // Window > Output Window hides it again (it keeps rendering)
  const frames = (await hook.stats()).frames;
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!.getMenuItemById('output-window')!.click(),
  );
  await expect.poll(async () => (await outputWindow(app)).visible).toBe(false);
  await expect.poll(async () => (await hook.stats()).frames).toBeGreaterThan(frames + 60);
});

test('"start in Play Standalone" is persisted: the next start plays at once with the output shown', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-p404-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-p404-sketches-')));
  try {
    const a = await launchApp({ userData, sketchRoot });
    try {
      expect(await outputWindow(a.hook.app)).toMatchObject({ visible: false });
      const saved = await a.hook.editor.evaluate(() =>
        window.api!.playSettings!.set({ startStandalone: true }),
      );
      expect(saved).toEqual({ startStandalone: true, avOffsetMs: 0 }); // CA4: + A/V offset
    } finally {
      await a.close();
    }
    const b = await launchApp({ userData, sketchRoot });
    try {
      await expect
        .poll(() => playState(b.hook.editor), { timeout: 30_000 })
        .toEqual({
          mode: 'play',
          target: 'standalone',
        });
      await expect.poll(() => outputPlaying(b.hook)).toBe(true);
      expect(await outputWindow(b.hook.app)).toMatchObject({
        visible: true,
        off: true,
        focused: false,
      });
      expect(await b.hook.editor.evaluate(() => window.__renderRiffPlay!.settings())).toEqual({
        startStandalone: true,
        avOffsetMs: 0,
      });
      // RV02: an editor reload does not start Play again (no restart): it adopts the running one
      const restarts = () =>
        b.hook.consoleLog.filter((l) => l.includes('[engine] scene.restart (')).length;
      const r0 = restarts();
      await b.hook.editor.reload();
      await b.hook.editor.waitForFunction(() => window.__renderRiffPlay !== undefined, null, {
        timeout: 60_000,
      });
      await expect
        .poll(() => playState(b.hook.editor), { timeout: 30_000 })
        .toEqual({ mode: 'play', target: 'standalone' });
      await b.hook.waitFrames(30);
      expect(restarts()).toBe(r0);
      expect(await outputPlaying(b.hook)).toBe(true);
    } finally {
      await b.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
