// SC02 (decision 0014 Q21): the output window renders the scene it mirrors. Cubes added through
// the editor's scene test hook (the same store functions the UI uses) are drawn by the
// `scene-meshes` pass in the game view and in the scene view (Scene view tab shown), a colour edit
// shows, a remove takes them away again; turning the default `Grid` entity off in the inspector
// (SC05: its on / off toggle, one undo step per click) hides the grid; Capture Source and
// Particles switch their systems the same way.
// Pixels are read from the linear `scene` target (debug tap) at each cube's projected centre, so
// the check is independent of post / encode. No capture runs: the background is the clear colour.
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, addIphone, toLayout } from './ui';
import { rolePathOf, roleSpecOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type ViewName = 'game' | 'scene';
type Rgb = [number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const cube = (id: string, t: Vec3, color: Rgb): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [0.6, 0.6, 0.6] },
    role: 'mesh',
    sub: 'cube',
    data: { color },
    components: [],
  });

/** 3 m along the camera's forward axis (-Z column of cameraToWorld). */
const ahead = (c2w: number[]): Vec3 => [
  c2w[12]! - 3 * c2w[8]!,
  c2w[13]! - 3 * c2w[9]!,
  c2w[14]! - 3 * c2w[10]!,
];

test.describe.configure({ mode: 'serial' });

test('SC02: scene cubes render in the game and scene views (colour edits, remove); the grid entity switches the grid', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, page } = app.hook;
    // the editor loaded (created) the default scene and the output mirrors it
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    expect((await state(page))!.scene.entities.map((e) => e.id)).toEqual([
      'particles',
      'grid',
      'sun', // T414: the default directional light (the cubes are deferred-lit)
      'main-camera', // C402: the Main Camera with its Orbit (no Orbit Camera, no iPhone: S401)
      'post-process', // P401: the Post Process Volume
      // G1d: the four VFX lanes are particles entities (id = the old lane id)
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
    ]);

    // open the stage-3 view (game) and the Scene view tab (scene view)
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const systems = () => page.evaluate(() => window.__renderRiffStage3!.systems());
    // S401: no iPhone Source, so the capture system is off until the iPhone is added
    await expect.poll(systems).toMatchObject({ particles: true, capture: false, grids: 1 });
    await addIphone(editor, page);
    await expect.poll(systems).toMatchObject({ particles: true, capture: true, grids: 1 });
    await toLayout(editor, 'production');
    // SM01: the Scene view dock tab (the scene monitor window is gone)
    await activateTab(editor, 'Scene view');
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.graph.stats())).viewFrames['scene'] ??
          0,
        { timeout: 30_000 },
      )
      .toBeGreaterThan(10);
    // the scene view renders every other frame: a frame's graph JSON may not list it
    for (const v of ['game', 'scene'])
      await expect
        .poll(async () =>
          (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views
            .find((x) => x.name === v)
            ?.passes.includes('scene-meshes'),
        )
        .toBe(true);

    const cams = await page.evaluate(() => ({
      game: window.__renderRiffStage3!.gameCamera(),
      scene: window.__renderRiffStage3!.sceneCamera(),
    }));
    expect(cams.game).not.toBeNull();
    expect(cams.scene).not.toBeNull();
    const at: Record<ViewName, Vec3> = { game: ahead(cams.game!), scene: ahead(cams.scene!) };

    /** Mean linear rgb of the `scene` target in a 9x9 box at the projection of `w` (this frame). */
    const pixel = async (view: ViewName, w: Vec3): Promise<Rgb | null> => {
      const r = await page.evaluate(
        async ([view, w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, view);
          const size = t.graph.json()?.views.find((v) => v.name === view)?.renderSize;
          if (!p || !size || p.distance <= 0 || p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1)
            return null;
          const x = Math.min(size.width - 9, Math.max(0, Math.round(p.u * size.width) - 4));
          const y = Math.min(size.height - 9, Math.max(0, Math.round(p.v * size.height) - 4));
          return (await t.graph.sample(view, 'scene', { x, y, width: 9, height: 9 })).mean;
        },
        [view, w] as const,
      );
      return r ? [r[0], r[1], r[2]] : null;
    };
    /** A pixel once the view is in the frame's graph JSON (see above). */
    const pixelSoon = async (view: ViewName, w: Vec3): Promise<Rgb> => {
      let c: Rgb | null = null;
      await expect.poll(async () => (c = await pixel(view, w)) !== null).toBe(true);
      return c!;
    };
    const base = {
      game: await pixelSoon('game', at.game),
      scene: await pixelSoon('scene', at.scene),
    };
    console.log(`[sc02] background ${JSON.stringify(base)}`);

    // add one red cube in front of each camera
    await apply(editor, [
      {
        op: 'add',
        entities: [cube('cube-game', at.game, [1, 0, 0]), cube('cube-scene', at.scene, [1, 0, 0])],
      },
    ]);
    const red = (c: Rgb | null) => !!c && c[0] > 0.1 && c[0] > 4 * c[1] && c[0] > 4 * c[2];
    const blue = (c: Rgb | null) => !!c && c[2] > 0.1 && c[2] > 4 * c[0] && c[2] > 4 * c[1];
    for (const v of ['game', 'scene'] as const)
      await expect.poll(async () => red(await pixel(v, at[v])), { timeout: 15_000 }).toBe(true);
    console.log(
      `[sc02] red ${JSON.stringify([await pixel('game', at.game), await pixel('scene', at.scene)])}`,
    );
    const meshes = await page.evaluate(() => window.__renderRiffStage3!.meshes());
    expect(meshes.count).toBe(2);

    // no rebuild while nothing changes
    const r0 = meshes.rebuilds;
    await page.waitForTimeout(500);
    expect((await page.evaluate(() => window.__renderRiffStage3!.meshes())).rebuilds).toBe(r0);

    // colour edits reach the pixels
    await apply(
      editor,
      ['cube-game', 'cube-scene'].map((id) => ({
        op: 'set' as const,
        id,
        path: rolePathOf('mesh', 'color'),
        value: [0, 0, 1],
      })),
    );
    for (const v of ['game', 'scene'] as const)
      await expect.poll(async () => blue(await pixel(v, at[v])), { timeout: 15_000 }).toBe(true);

    // remove: back to the background
    await apply(editor, [
      { op: 'remove', id: 'cube-game' },
      { op: 'remove', id: 'cube-scene' },
    ]);
    const near = (a: Rgb | null, b: Rgb | null) =>
      !!a && !!b && a.every((x, i) => Math.abs(x - b[i]!) < 0.02);
    for (const v of ['game', 'scene'] as const)
      await expect
        .poll(async () => near(await pixel(v, at[v]), base[v]), { timeout: 15_000 })
        .toBe(true);
    expect((await page.evaluate(() => window.__renderRiffStage3!.meshes())).count).toBe(0);

    // the grid entity: disabled -> no grid lines in the scene view (it looks down at the grid)
    const sceneMean = async () => {
      const m = (await page.evaluate(() => window.__renderRiffTest!.graph.sample('scene', 'scene')))
        .mean;
      return m[0] + m[1] + m[2];
    };
    /** Max over a short window (the scene view renders every other frame). */
    const steady = async () => {
      let m = 0;
      for (let i = 0; i < 5; i++) m = Math.max(m, await sceneMean());
      return m;
    };
    const withGrid = await steady();
    // the inspector's toggle of the selected Grid entity (SC05)
    await activateTab(editor, 'Hierarchy');
    const toggle = async (id: string, type: string, on: boolean) => {
      await editor.getByTestId(`hierarchy-row-${id}`).click();
      const t = editor.getByTestId(`inspector-${type}-enabled`);
      await expect(t).toHaveAttribute('aria-checked', String(!on));
      await t.click();
      await expect(t).toHaveAttribute('aria-checked', String(on));
      await expect
        .poll(async () => {
          const a = roleSpecOf((await state(page))?.scene.entities.find((e) => e.id === id));
          return a?.type === type ? a.data['enabled'] : undefined;
        })
        .toBe(on);
    };
    await toggle('grid', 'grid', false);
    await expect(editor.getByTestId('inspector-section-entity-a-grid')).toBeVisible();
    await expect.poll(systems).toMatchObject({ grids: 0 });
    const withoutGrid = await steady();
    console.log(`[sc02] scene view mean with grid ${withGrid}, without ${withoutGrid}`);
    expect(withoutGrid).toBeLessThan(withGrid * 0.9);
    await toggle('grid', 'grid', true);
    await expect.poll(systems).toMatchObject({ grids: 1 });
    await expect.poll(steady).toBeGreaterThan(withoutGrid + (withGrid - withoutGrid) * 0.5);
    // each click was one undo step
    const undo = () => editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    expect(await undo()).toBe(true);
    await expect.poll(systems).toMatchObject({ grids: 0 });
    expect(await undo()).toBe(true);
    await expect.poll(systems).toMatchObject({ grids: 1 });
    // iPhone Source (iPhone extension) and Particles switch their systems the same way
    await toggle('capture-source', 'iphoneSource', false);
    await expect.poll(systems).toMatchObject({ capture: false });
    await toggle('capture-source', 'iphoneSource', true);
    await toggle('particles', 'particles', false);
    await expect(editor.getByTestId('inspector-particles-lane')).toHaveText('free-particles');
    await expect.poll(systems).toMatchObject({ particles: false, capture: true });
    await toggle('particles', 'particles', true);
    await expect.poll(systems).toMatchObject({ particles: true, capture: true, grids: 1 });
  } finally {
    await app.close();
  }
});
