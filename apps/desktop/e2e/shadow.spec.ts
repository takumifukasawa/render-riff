// T415 (decision 0011 #19, 4b log: shadow as a swappable provider, one directional map first),
// acceptance A4: "Shadow mask IoU >= 0.9 against a CPU mask (2 px border excluded)".
//
// A cube floats over a ground plane (a flattened scene cube) in front of the game camera; the
// default `sun` (castShadows) lights them from above, ambient off. The GPU mask is read back
// through the debug tap: per pixel the lit `scene` value with the shadow on over the value with
// the shadow off (`shadow.enabled` false), mask = ratio < 0.5 where the unshadowed pixel gets
// direct light. The CPU mask: every pixel's world position from `depth` + the game camera's
// inverse viewProj, its normal from `gbuffer.normal`, then a ray toward the light against the two
// boxes (render-graph `shadow-fit.ts` `shadowedByBoxes`). IoU excludes the 2 px band along the
// CPU mask's edges and the region border (`shadowMaskIoU`).
// Also: turning the light's castShadows off (scene op) removes the shadow; the inspector's
// generated Shadow section and the Light section's Cast shadows toggle reach the engine.
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { localMatrix, rotationFromZ } from '@render-riff/scene';
import { octDecode } from '@render-riff/gpu-pass';
import {
  invertMat4,
  shadowedByBoxes,
  shadowMaskIoU,
  transformPoint4,
} from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import type { ReadResult } from '../src/renderer/src/host/graph-test-hook';
import { expect, launchApp, test } from './fixtures';
import { activateTab, openInspector, openSettings, toLayout } from './ui';
import { roleDataOf, rolePathOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const box = (id: string, t: Vec3, s: Vec3, color: Vec3): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s },
    role: 'mesh',
    sub: 'cube',
    data: { color },
    components: [],
  });

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

test.describe.configure({ mode: 'serial' });

test('T415 A4: directional shadow mask vs the CPU mask (IoU >= 0.9), castShadows / shadow.enabled off remove it, inspector rows', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const hook = () => page.evaluate(() => window.__renderRiffStage3!.shadow());
    // the default sun is the shadow light; meshes and lit lanes are casters
    await expect.poll(async () => (await hook()).lightIndex).toBe(0);
    const s0 = await hook();
    expect(s0.casters).toEqual(expect.arrayContaining(['scene-meshes', 'vfx-lanes-lit']));
    // graph.json() is the last frame's views (F403: poll, the stage-3 graph may not have run yet)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views
            .find((v) => v.name === 'game')
            ?.passes.indexOf('shadow-map') ?? -1,
      )
      .toBeGreaterThanOrEqual(0);

    // --- the scene: a cube over a ground slab in front of the game camera ---------------------
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];
    const back: Vec3 = [c2w[8]!, c2w[9]!, c2w[10]!];
    const right: Vec3 = [c2w[0]!, c2w[1]!, c2w[2]!];
    // 3 m along the view axis (the ground is level whatever the camera pitch)
    const fwd = norm([-back[0], 0, -back[2]]);
    const centre = add(eye, back, -3);
    const CUBE = 0.6;
    const GAP = 0.45;
    const groundTop = centre[1] - CUBE / 2 - GAP;
    const cubeE = box('shadow-cube', centre, [CUBE, CUBE, CUBE], [0.8, 0.8, 0.8]);
    const groundE = box(
      'shadow-ground',
      [centre[0], groundTop - 0.05, centre[2]],
      [8, 0.1, 8],
      [0.7, 0.7, 0.7],
    );
    // light from above and the right (a little from the camera side): the shadow falls to the
    // left of the cube, beside it as the camera sees it
    const toLight = norm(add(add([0, 1, 0], [-fwd[0], 0, -fwd[2]], 0.2), right, 0.8));
    await apply(editor, [
      { op: 'add', entities: [cubeE, groundE] },
      { op: 'set', id: 'grid', path: rolePathOf('grid', 'enabled'), value: false },
      { op: 'set', id: 'sun', path: ['transform', 'r'], value: rotationFromZ(toLight) },
    ]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(2);
    await page.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 0 }));
    // 720p keeps the read-back region small (it crosses CDP as numbers)
    await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('720p'));
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views.find(
            (v) => v.name === 'game',
          )?.renderSize.height,
      )
      .toBe(720);
    await expect.poll(async () => (await hook()).fit?.source).toBe('casters');
    const settle = () => page.waitForTimeout(400);
    await settle();

    // region: around the shadow footprint (the cube's corners dropped along the light)
    const size = (await page.evaluate(() => window.__renderRiffTest!.graph.json()))!.views.find(
      (v) => v.name === 'game',
    )!.renderSize;
    const foot: Vec3[] = [];
    for (const dx of [-1, 1])
      for (const dy of [-1, 1])
        for (const dz of [-1, 1]) {
          const p = add(centre, [dx * CUBE * 0.5, dy * CUBE * 0.5, dz * CUBE * 0.5]);
          const t = (p[1] - groundTop) / toLight[1];
          foot.push(add(p, toLight, -t), p);
        }
    const uv = await page.evaluate(
      (pts) => pts.map((w) => window.__renderRiffStage3!.project(w, 'game')!),
      foot,
    );
    const pad = 24;
    const x0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.u)) * size.width) - pad);
    const y0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.v)) * size.height) - pad);
    const x1 = Math.min(size.width, Math.ceil(Math.max(...uv.map((p) => p.u)) * size.width) + pad);
    const y1 = Math.min(
      size.height,
      Math.ceil(Math.max(...uv.map((p) => p.v)) * size.height) + pad,
    );
    const region = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    console.log(`[t415] render ${size.width}x${size.height}, region ${JSON.stringify(region)}`);
    expect(region.width * region.height).toBeGreaterThan(2000);
    expect(region.width * region.height).toBeLessThan(400_000);

    const read = (name: string): Promise<ReadResult> =>
      page.evaluate(([n, r]) => window.__renderRiffTest!.graph.read('game', n, r), [
        name,
        region,
      ] as const);
    const setShadow = (v: { enabled?: boolean }) =>
      page.evaluate((x) => window.__renderRiffStage3!.setShadow(x), v);

    const lit = await read('scene');
    const depth = await read('depth');
    const normal = await read('gbuffer.normal');
    const viewProj = (await page.evaluate(() => window.__renderRiffStage3!.gameViewProj()))!;
    await setShadow({ enabled: false });
    await expect.poll(async () => (await hook()).active).toBe(false);
    await settle();
    const unshadowed = await read('scene');
    await setShadow({ enabled: true });
    await expect.poll(async () => (await hook()).active).toBe(true);

    // --- masks ----------------------------------------------------------------------------------
    const W = region.width;
    const H = region.height;
    const n = W * H;
    const lum = (r: ReadResult, i: number) =>
      0.2126 * r.data[i * r.channels]! +
      0.7152 * r.data[i * r.channels + 1]! +
      0.0722 * r.data[i * r.channels + 2]!;
    const inv = invertMat4(viewProj);
    const boxes = [cubeE, groundE].map((e) => localMatrix(e.transform));
    const gpu = new Uint8Array(n);
    const cpu = new Uint8Array(n);
    const valid = new Uint8Array(n);
    const maskAgainst = (a: ReadResult, b: ReadResult, out: Uint8Array) => {
      let count = 0;
      for (let i = 0; i < n; i++) {
        const lb = lum(b, i);
        out[i] = valid[i] && lb > 1e-4 && lum(a, i) / lb < 0.5 ? 1 : 0;
        count += out[i]!;
      }
      return count;
    };
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const d = depth.data[i * depth.channels]!;
        if (!(d < 1)) continue;
        valid[i] = 1;
        const ndcX = ((x0 + x + 0.5) / size.width) * 2 - 1;
        const ndcY = 1 - ((y0 + y + 0.5) / size.height) * 2;
        const world = transformPoint4(inv, [ndcX, ndcY, d]);
        const nrm = octDecode([
          normal.data[i * normal.channels]!,
          normal.data[i * normal.channels + 1]!,
        ]) as unknown as Vec3;
        cpu[i] = shadowedByBoxes(world, nrm, toLight, boxes) ? 1 : 0;
      }
    const gpuCount = maskAgainst(lit, unshadowed, gpu);
    const cpuCount = cpu.reduce((a, b) => a + b, 0);
    const r = shadowMaskIoU(gpu, cpu, W, H, 2, valid);
    console.log(
      `[t415] A4 IoU ${r.iou.toFixed(4)} (compared ${r.compared}, intersection ${r.intersection}, union ${r.union}; gpu ${gpuCount} px, cpu ${cpuCount} px)`,
    );
    expect(cpuCount).toBeGreaterThan(300);
    expect(r.iou).toBeGreaterThanOrEqual(0.9);

    // --- castShadows off on the light removes the shadow ----------------------------------------
    await apply(editor, [
      { op: 'set', id: 'sun', path: rolePathOf('light', 'castShadows'), value: false },
    ]);
    await expect.poll(async () => (await hook()).lightIndex).toBe(-1);
    await settle();
    const off = await read('scene');
    const offMask = new Uint8Array(n);
    const offCount = maskAgainst(off, unshadowed, offMask);
    console.log(`[t415] castShadows off: ${offCount} shadowed px`);
    expect(offCount).toBe(0);
    await apply(editor, [
      { op: 'set', id: 'sun', path: rolePathOf('light', 'castShadows'), value: true },
    ]);
    await expect.poll(async () => (await hook()).lightIndex).toBe(0);

    // --- M1a: a sphere over a floor plane: the shadow on the plane is the sphere's ----------------
    const reshape = (e: Entity, kind: string, transform: Entity['transform']): Entity => ({
      ...e,
      transform,
      components: e.components.map((c) => ({ ...c, data: { ...c.data, kind } })),
    });
    await apply(editor, [
      { op: 'remove', id: cubeE.id },
      { op: 'remove', id: groundE.id },
      {
        op: 'add',
        entities: [
          reshape(cubeE, 'sphere', cubeE.transform),
          reshape(groundE, 'plane', {
            t: [centre[0], groundTop, centre[2]],
            r: rot(),
            s: [8, 8, 8],
          }),
        ],
      },
    ]);
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__renderRiffStage3!.meshBounds()))?.min[1],
      )
      .toBeCloseTo(groundTop, 4); // the flat plane is the lowest caster
    await settle();
    const lit2 = await read('scene');
    const depth2 = await read('depth');
    await setShadow({ enabled: false });
    await expect.poll(async () => (await hook()).active).toBe(false);
    await settle();
    const unshadowed2 = await read('scene');
    await setShadow({ enabled: true });
    await expect.poll(async () => (await hook()).active).toBe(true);
    valid.fill(0);
    cpu.fill(0);
    let floorPx = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const d = depth2.data[i * depth2.channels]!;
        if (!(d < 1)) continue;
        const ndcX = ((x0 + x + 0.5) / size.width) * 2 - 1;
        const ndcY = 1 - ((y0 + y + 0.5) / size.height) * 2;
        const world = transformPoint4(inv, [ndcX, ndcY, d]);
        if (Math.abs(world[1] - groundTop) > 0.01) continue; // the floor only
        valid[i] = 1;
        floorPx++;
        // distance of the ray towards the light from the sphere's centre
        const c = add(centre, world, -1);
        const t = c[0] * toLight[0] + c[1] * toLight[1] + c[2] * toLight[2];
        cpu[i] = t > 0 && Math.hypot(...add(c, toLight, -t)) < CUBE / 2 ? 1 : 0;
      }
    const ballGpu = new Uint8Array(n);
    maskAgainst(lit2, unshadowed2, ballGpu);
    const ball = shadowMaskIoU(ballGpu, cpu, W, H, 2, valid);
    console.log(`[m1a] sphere on plane IoU ${ball.iou.toFixed(4)} (floor ${floorPx} px)`);
    expect(cpu.reduce((a, b) => a + b, 0)).toBeGreaterThan(300);
    expect(ball.iou).toBeGreaterThanOrEqual(0.9);

    // --- inspector: the generated Shadow section + the Light section's Cast shadows ---------------
    await toLayout(editor, 'production');
    await openSettings(editor);
    const shadowOn = editor.getByTestId('param-shadow-enabled');
    await expect(editor.getByTestId('inspector-section-shadow')).toBeVisible();
    await expect(shadowOn).toHaveAttribute('aria-checked', 'true');
    await shadowOn.click();
    await expect.poll(async () => (await hook()).active).toBe(false);
    await expect(shadowOn).toHaveAttribute('aria-checked', 'false');
    await shadowOn.click();
    await expect.poll(async () => (await hook()).active).toBe(true);
    await openInspector(editor);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sun').click();
    const cast = editor.getByTestId('inspector-light-cast-shadows');
    await expect(cast).toHaveAttribute('aria-checked', 'true');
    await cast.click();
    await expect
      .poll(
        async () =>
          roleDataOf((await state(page))?.scene.entities.find((e) => e.id === 'sun'))[
            'castShadows'
          ],
      )
      .toBe(false);
    await expect.poll(async () => (await hook()).lightIndex).toBe(-1);
    await cast.click();
    await expect.poll(async () => (await hook()).lightIndex).toBe(0);
  } finally {
    await app.close();
  }
});
