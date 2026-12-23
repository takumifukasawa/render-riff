// V402 (decision 0015 addendum Q62-Q71, view modes): the Scene view's View Mode + Show Flags.
//  - each mode changes the scene tab's `encoded` bitmap the expected way: Normal of a cube face
//    facing +X reads ~(1, 0.5, 0.5), Base Color = the authored sRGB colour, Roughness / Metallic =
//    the material defaults, Depth grows with the distance, Velocity of a still camera is 0.5,
//    Unlit = the albedo (lit differs), Wireframe = clear background + wire lines (cube edges, SDF
//    proxy box);
//  - Show Flags: Bloom off removes the bloom energy in the scene view only;
//  - the game view is bit-identical (readback) with every mode / flag combination set;
//  - the settings persist in `rr.sceneView`.
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, chooseOption, expectSelected, toLayout, withSettings } from './ui';
import { rolePathOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Rgb = [number, number, number];

const CUBE_COLOR: Vec3 = [0.8, 0.4, 0.2];
const MESH_WIRE: Rgb = [0.82, 0.84, 0.88];
const SDF_WIRE: Rgb = [0.35, 0.8, 1];
const WIRE_BACKGROUND: Rgb = [0.07, 0.075, 0.085];

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const dist = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

test.describe.configure({ mode: 'serial' });

test('V402: View Mode + Show Flags change the scene view only', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-viewmodes-'));
  const app = await launchApp({ userData });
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
    // every frame, at the tab's own size
    await withSettings(editor, () => editor.getByTestId('monitor-scene-rate-1').click());
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views.some(
          (v) => v.name === 'scene',
        ),
      )
      .toBe(true);

    // a cube at the origin, an SDF proxy box beside it
    const cube: Entity = testEntity({
      id: 'vm-cube',
      name: 'vm cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'mesh',
      sub: 'cube',
      data: { color: CUBE_COLOR },
      components: [],
    });
    const sdf: Entity = testEntity({
      id: 'vm-sdf',
      name: 'vm sdf',
      parent: null,
      transform: { t: [0, 1.6, 0], r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'sdf',
      data: { map: 'sphere.glsl', size: [0.5, 0.5, 0.5], color: [0.9, 0.5, 0.2] },
      components: [],
    });
    await apply(editor, [{ op: 'add', entities: [cube, sdf] }]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);

    // both views look at the cube from the +X side (find the orbit yaw that puts the eye there)
    let look = { target: [0, 0.6, 0] as Vec3, yaw: 0, pitch: 0.15, distance: 5 };
    let found = false;
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      look = { ...look, yaw };
      await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
      await page.waitForTimeout(500);
      const c = await page.evaluate(() => window.__renderRiffStage3!.sceneCamera());
      if (c && c[12]! > 3) {
        found = true;
        break;
      }
    }
    expect(found, 'an orbit yaw that puts the eye on +X').toBe(true);
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('game', s), look);
    // C402: the game view on the Main Camera's own view (Live empty; its Orbit takes the params)
    await apply(editor, [
      { op: 'set', id: 'main-camera', path: rolePathOf('camera', 'live'), value: null },
    ]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.cameras())).live, {
        timeout: 15_000,
      })
      .toBeNull();

    /** Mean rgb of a (2r+1)^2 box of the scene view's `encoded` at the projection of `world`. */
    const rgbAt = (world: Vec3, r = 2): Promise<Rgb> =>
      page.evaluate(
        async ([world, r]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(world, 'scene')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize;
          const cx = Math.round(p.u * size.width);
          const cy = Math.round(p.v * size.height);
          const box = await t.graph.read('scene', 'encoded', {
            x: cx - r,
            y: cy - r,
            width: 2 * r + 1,
            height: 2 * r + 1,
          });
          const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
          const [c0, c2] = bgra ? [2, 0] : [0, 2];
          const n = box.data.length / box.channels;
          const s = [0, 0, 0];
          for (let i = 0; i < n; i++) {
            s[0]! += box.data[i * box.channels + c0]!;
            s[1]! += box.data[i * box.channels + 1]!;
            s[2]! += box.data[i * box.channels + c2]!;
          }
          return [s[0]! / n, s[1]! / n, s[2]! / n] as Rgb;
        },
        [world, r] as const,
      );
    /** Whole-image brightness of a view's `encoded`. */
    const energy = (view: 'game' | 'scene'): Promise<number> =>
      page.evaluate(async (v) => {
        const m = (await window.__renderRiffTest!.graph.sample(v, 'encoded')).mean;
        return m[0] + m[1] + m[2];
      }, view);
    /** The game view's `encoded`: a centre block of texels + the whole-image mean. */
    const gameSig = (): Promise<string> =>
      page.evaluate(async () => {
        const t = window.__renderRiffTest!;
        const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
        const box = await t.graph.read('game', 'encoded', {
          x: Math.floor(size.width / 2) - 100,
          y: Math.floor(size.height / 2) - 60,
          width: 200,
          height: 120,
        });
        const mean = (await t.graph.sample('game', 'encoded')).mean;
        return JSON.stringify([mean, box.data]);
      });

    const setMode = async (m: string) => {
      await chooseOption(editor, 'scene-view-mode', m);
      await page.waitForTimeout(400);
    };
    const flagsButton = editor.getByTestId('scene-view-flags');
    const setFlag = async (name: string, on: boolean) => {
      if ((await flagsButton.getAttribute('aria-expanded')) !== 'true') await flagsButton.click();
      const flag = editor.getByTestId(`scene-view-flag-${name}`);
      if ((await flag.getAttribute('aria-checked')) !== String(on)) await flag.click();
      await expect(flag).toHaveAttribute('aria-checked', String(on));
      await page.waitForTimeout(400);
    };

    // bloom at its strongest, so the Bloom flag has something to remove
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({
        'bloom.enabled': true,
        'bloom.threshold': 0,
        'bloom.intensity': 4,
      } as never),
    );
    await page.waitForTimeout(500);

    // the editor-only helpers (V401) are off: their lines run through the cube's faces
    const gizmos = editor.getByTestId('scene-view-gizmos');
    if ((await gizmos.getAttribute('aria-pressed')) === 'true') await gizmos.click();
    await page.waitForTimeout(400);

    // a point on the cube's +X face, as the scene view sees it
    const face: Vec3 = [0.4, 0.15, 0.15];
    await expect
      .poll(
        async () =>
          (await page.evaluate((f) => window.__renderRiffStage3!.project(f, 'scene'), face))
            ?.distance,
      )
      .toBeGreaterThan(0);

    // the game view settles: two equal readbacks in a row (free camera blended in)
    let baseline = await gameSig();
    await expect
      .poll(
        async () => {
          const next = await gameSig();
          const same = next === baseline;
          baseline = next;
          return same;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    // the readback is sensitive (a real change of the game view shows) and the cube is in it
    const gp = await page.evaluate((f) => window.__renderRiffStage3!.project(f, 'game'), [
      0, 0, 0,
    ] as Vec3);
    expect(
      gp && gp.u > 0.1 && gp.u < 0.9 && gp.v > 0.1 && gp.v < 0.9,
      'cube in the game view',
    ).toBe(true);
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false } as never),
    );
    await page.waitForTimeout(400);
    expect(await gameSig(), 'sanity: a game view change shows in the signature').not.toBe(baseline);
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({
        'bloom.enabled': true,
        'bloom.threshold': 0,
        'bloom.intensity': 4,
      } as never),
    );
    await page.waitForTimeout(400);
    expect(await gameSig()).toBe(baseline);
    const gameSame = async (what: string) => {
      expect(await gameSig(), `game view unchanged: ${what}`).toBe(baseline);
    };

    // --- Lit (default) ----------------------------------------------------------------------------
    await expectSelected(editor, 'scene-view-mode', 'lit');
    const lit = await rgbAt(face);
    const litEnergy = await energy('scene');
    console.log(`[v402] lit ${lit} energy ${litEnergy.toFixed(4)}`);

    // --- Unlit: the albedo ------------------------------------------------------------------------
    await setMode('unlit');
    const unlit = await rgbAt(face);
    console.log(`[v402] unlit ${unlit}`);
    expect(dist(unlit, CUBE_COLOR)).toBeLessThan(0.03);
    expect(dist(lit, CUBE_COLOR), 'lit differs from the plain albedo').toBeGreaterThan(0.02);
    await gameSame('unlit');

    // --- Buffer visualizations ----------------------------------------------------------------------
    await setMode('baseColor');
    const base = await rgbAt(face);
    console.log(`[v402] baseColor ${base}`);
    expect(dist(base, CUBE_COLOR)).toBeLessThan(0.03);
    await gameSame('baseColor');

    await setMode('normal');
    const normal = await rgbAt(face);
    console.log(`[v402] normal ${normal}`);
    expect(dist(normal, [1, 0.5, 0.5])).toBeLessThan(0.05);
    await gameSame('normal');

    await setMode('roughness');
    const rough = await rgbAt(face);
    expect(dist(rough, [0.5, 0.5, 0.5])).toBeLessThan(0.03);
    await gameSame('roughness');

    await setMode('metallic');
    const metal = await rgbAt(face);
    expect(dist(metal, [0, 0, 0])).toBeLessThan(0.03);
    await gameSame('metallic');

    await setMode('velocity');
    const vel = await rgbAt(face);
    expect(dist(vel, [0.5, 0.5, 0.5])).toBeLessThan(0.03);
    await gameSame('velocity');

    await setMode('depth');
    const near = await rgbAt(face);
    // the empty sky is 1; the cube (in front of it) is darker
    const sky = await rgbAt([0, 0, -40], 1).catch(() => null);
    console.log(`[v402] depth cube ${near} sky ${sky}`);
    expect(near[0]).toBeGreaterThan(0);
    expect(near[0]).toBeLessThan(0.99);
    expect(dist(near, [near[0], near[0], near[0]])).toBeLessThan(0.02);
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), {
      ...look,
      distance: look.distance * 2,
    });
    await page.waitForTimeout(500);
    const far = await rgbAt(face);
    expect(far[0], 'farther = brighter').toBeGreaterThan(near[0] + 0.005);
    await page.evaluate((s) => window.__renderRiffStage3!.setViewCamera('scene', s), look);
    await page.waitForTimeout(400);
    await gameSame('depth');

    // --- Wireframe: clear background + wire lines ------------------------------------------------------
    await setMode('wireframe');
    const corner = await page.evaluate(async () => {
      const t = window.__renderRiffTest!;
      const b = await t.graph.read('scene', 'encoded', { x: 2, y: 2, width: 3, height: 3 });
      const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
      const [c0, c2] = bgra ? [2, 0] : [0, 2];
      return [b.data[c0]!, b.data[1]!, b.data[c2]!] as Rgb;
    });
    expect(dist(corner, WIRE_BACKGROUND)).toBeLessThan(0.03);
    const nearestWire = (centre: Vec3, rgb: Rgb, r: number): Promise<number> =>
      page.evaluate(
        async ([centre, rgb, r]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(centre, 'scene')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'scene')!.renderSize;
          const cx = Math.round(p.u * size.width);
          const cy = Math.round(p.v * size.height);
          const box = await t.graph.read('scene', 'encoded', {
            x: cx - r,
            y: cy - r,
            width: 2 * r + 1,
            height: 2 * r + 1,
          });
          const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
          const [c0, c2] = bgra ? [2, 0] : [0, 2];
          let best = Infinity;
          for (let i = 0; i < box.data.length; i += box.channels)
            best = Math.min(
              best,
              Math.max(
                Math.abs(box.data[i + c0]! - rgb[0]),
                Math.abs(box.data[i + 1]! - rgb[1]),
                Math.abs(box.data[i + c2]! - rgb[2]),
              ),
            );
          return best;
        },
        [centre, rgb, r] as const,
      );
    // the cube's edges: a wire pixel near the +X face (an edge or the triangle diagonal)
    expect(await nearestWire(face, MESH_WIRE, 40)).toBeLessThan(0.05);
    // the SDF proxy box (0.8 wide: a corner of the box at y = 1.6)
    expect(await nearestWire([0.4, 1.6, 0.4], SDF_WIRE, 40)).toBeLessThan(0.05);
    // M1a: as a sphere the same entity has a sphere's wire: nothing at the cube's corner, a vertex
    // at the pole
    const cubeCorner: Vec3 = [0.4, 0.4, 0.4];
    const pole: Vec3 = [0, 0.4, 0];
    expect(await nearestWire(cubeCorner, MESH_WIRE, 4)).toBeLessThan(0.05);
    const setShape = async (kind: string) => {
      await apply(editor, [
        { op: 'set', id: 'vm-cube', path: rolePathOf('mesh'), value: { kind, color: CUBE_COLOR } },
      ]);
      await page.waitForTimeout(400);
    };
    await setShape('sphere');
    await expect.poll(() => nearestWire(cubeCorner, MESH_WIRE, 4)).toBeGreaterThan(0.2);
    expect(await nearestWire(pole, MESH_WIRE, 4)).toBeLessThan(0.05);
    await setShape('cube');
    await expect.poll(() => nearestWire(cubeCorner, MESH_WIRE, 4)).toBeLessThan(0.05);
    await gameSame('wireframe');

    // --- Show Flags --------------------------------------------------------------------------------------
    await setMode('lit');
    const litAgain = await energy('scene');
    expect(Math.abs(litAgain - litEnergy)).toBeLessThan(0.02 * litEnergy);
    for (const f of ['bloom', 'shadows', 'lighting', 'sdf', 'particles'])
      await expect(editor.getByTestId(`scene-view-flag-${f}`)).toBeChecked();
    await setFlag('bloom', false);
    const noBloom = await energy('scene');
    console.log(`[v402] scene energy bloom on ${litAgain.toFixed(4)} off ${noBloom.toFixed(4)}`);
    expect(noBloom).toBeLessThan(litAgain * 0.95);
    await gameSame('bloom off');
    await setFlag('bloom', true);
    expect(Math.abs((await energy('scene')) - litAgain)).toBeLessThan(0.02 * litAgain);

    await setFlag('lighting', false);
    const unlitFlag = await rgbAt(face);
    // lit pixels keep only their emissive: no light left on the face
    expect(unlitFlag[0] + unlitFlag[1] + unlitFlag[2]).toBeLessThan(lit[0] + lit[1] + lit[2]);
    await gameSame('lighting off');
    await setFlag('lighting', true);

    // every flag off + a buffer view: still no effect on the game view
    for (const f of ['bloom', 'shadows', 'lighting', 'sdf', 'particles']) await setFlag(f, false);
    await setMode('normal');
    await gameSame('all flags off + normal');
    for (const f of ['bloom', 'shadows', 'lighting', 'sdf', 'particles']) await setFlag(f, true);
    await setMode('lit');
    await gameSame('back to the defaults');

    // --- persisted with the other scene view settings ----------------------------------------------
    await setMode('wireframe');
    await setFlag('shadows', false);
    const stored = JSON.parse(
      await editor.evaluate(() => localStorage.getItem('rr.sceneView') ?? '{}'),
    ) as { viewMode?: string; flags?: Record<string, boolean> };
    expect(stored.viewMode).toBe('wireframe');
    expect(stored.flags?.shadows).toBe(false);
    expect(stored.flags?.bloom).toBe(true);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
