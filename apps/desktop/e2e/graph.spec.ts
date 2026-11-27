// T404 (decision 0011 #10, #13, #16): the render host drives ONE render graph. Checks with real
// WebGPU: the debug tap on a known input (T402's GPU readback), the stage-1 view on the graph at
// the render resolution, the letterboxed present, `native` = pixel-identical to the render
// target, and that only an explicit resolution change reallocates the targets.
import { expect, test } from './fixtures';
import type { Page } from '@playwright/test';

const json = (page: Page) => page.evaluate(() => window.__renderRiffTest!.graph.json());
const stage1 = async (page: Page) => (await json(page))?.views.find((v) => v.name === 'stage1');
const canvasSize = async (page: Page) =>
  (await page.evaluate(() => window.__renderRiffTest!.graph.compareCanvas('stage1', 'stage1')))
    .canvas;
const version = (page: Page) =>
  page.evaluate(() => window.__renderRiffTest!.graph.version('stage1', 'scene'));

test.describe.configure({ mode: 'serial' });

test.afterAll(async ({ hook }) => {
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.setResolution('1080p'));
});

test('debug tap reads back known values (rgba8unorm, rgba16float HDR, depth32float, region)', async ({
  hook,
}) => {
  const r = await hook.page.evaluate(() => window.__renderRiffTest!.graph.probe());
  // 250 px rows (1000 B) come back unpadded and every texel holds the clear value
  expect(r.rgba8).toEqual({ width: 250, height: 144, uniform: true, first: [255, 153, 51, 255] });
  expect(r.rgba16f).toEqual({ width: 250, height: 144, uniform: true, first: [4, -1, 0.25, 1] });
  expect(r.depth).toEqual({ width: 250, height: 144, uniform: true, first: [1] });
  expect(r.region).toEqual({ width: 7, height: 5, values: 7 * 5 * 4 });
});

test('stage 1 draws on the graph at 1080p (not the canvas size), letterboxed into the canvas', async ({
  hook,
}) => {
  const v = await stage1(hook.page);
  expect(v).toMatchObject({
    renderSize: { width: 1920, height: 1080 },
    passes: ['stage1-clear', 'stage1-particles', 'present'],
  });
  const c = await hook.page.evaluate(() =>
    window.__renderRiffTest!.graph.compareCanvas('stage1', 'stage1'),
  );
  expect(c.render).toEqual({ width: 1920, height: 1080 });
  // the 16:9 target fills the canvas in one dimension, centred
  const { rect, canvas } = c;
  expect(rect.width === canvas.width || rect.height === canvas.height).toBe(true);
  expect(Math.abs(rect.width / rect.height - 16 / 9)).toBeLessThan(0.01);
  expect(rect.x * 2 + rect.width - canvas.width).toBeLessThanOrEqual(1);
  expect(rect.y * 2 + rect.height - canvas.height).toBeLessThanOrEqual(1);
  expect(c.meanCanvas).toBeGreaterThan(0); // the particles are there
});

test('window resize reconfigures only the canvas; the HUD control reallocates once', async ({
  hook,
}) => {
  const { page } = hook;
  const v0 = await version(page);
  expect(v0).not.toBeNull();
  const canvas0 = await canvasSize(page);
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: vp.width - 120, height: vp.height - 60 });
  await expect
    .poll(async () => (await canvasSize(page)).width, { timeout: 10_000 })
    .not.toBe(canvas0.width);
  await hook.waitFrames(10);
  expect(await version(page)).toBe(v0);
  expect((await stage1(page))?.renderSize).toEqual({ width: 1920, height: 1080 });

  await page.getByTestId('render-resolution-720p').click();
  await expect
    .poll(async () => (await stage1(page))?.renderSize)
    .toEqual({ width: 1280, height: 720 });
  const v1 = await version(page);
  expect(v1).not.toBe(v0);
  await hook.waitFrames(20);
  expect(await version(page)).toBe(v1); // once, not per frame
  await expect(page.getByTestId('render-resolution-720p')).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize(vp);
});

test('native = canvas pixel size: the canvas shows the render target pixel for pixel', async ({
  hook,
}) => {
  const { page } = hook;
  await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('native'));
  await hook.waitFrames(5);
  const c = await page.evaluate(() =>
    window.__renderRiffTest!.graph.compareCanvas('stage1', 'stage1'),
  );
  console.log(`[graph] native stage1 ${JSON.stringify(c)}`);
  expect(c.render).toEqual(c.canvas);
  expect(c.compared).toBe(true);
  expect(c.maxDiff).toBe(0);
  expect(c.meanCanvas).toBeGreaterThan(0);
});
