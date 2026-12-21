// T404 (decision 0011 #10, #13, #16): the render host drives ONE render graph. Checks with real
// WebGPU: the debug tap on a known input (T402's GPU readback), the stage-1 view on the graph at
// the render resolution, the letterboxed present, `native` = pixel-identical to the render
// target, and that only an explicit resolution change reallocates the targets.
import { expect, test } from './fixtures';
import { withLayout, withSettings } from './ui';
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
    // T407: the post chain (queue post) between the scene passes and the encode
    passes: [
      'stage1-clear',
      'stage1-particles',
      'fullPass.scene',
      'bloom',
      'tonemap',
      'fullPass.post',
      'grade',
      'gradeUser',
      'post-fallback',
      'encode',
      'present',
    ],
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
  const { page, editor } = hook;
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

  // U06: the resolution buttons are in the Inspector (Production)
  await withLayout(editor, 'production', () =>
    withSettings(editor, async () => {
      await editor.getByTestId('render-resolution-720p').click();
      await expect
        .poll(async () => (await stage1(page))?.renderSize)
        .toEqual({ width: 1280, height: 720 });
      const v1 = await version(page);
      expect(v1).not.toBe(v0);
      await hook.waitFrames(20);
      expect(await version(page)).toBe(v1); // once, not per frame
      await expect(editor.getByTestId('render-resolution-720p')).toHaveAttribute(
        'aria-checked',
        'true',
      );
    }),
  );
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
  expect(c.maxDiff).toBe(0); // canvas = `encoded` (T405: present blits the sRGB target)
  expect(c.meanCanvas).toBeGreaterThan(0);
  // T405: the GPU encode of this frame's post output (T407: `graded`) = the CPU sRGB curve (+-1)
  expect(c.encodeMaxDiff).toBeLessThanOrEqual(1);
});

// T405 (decision 0011 #9, #11; plan A1): a graph built like the host's (declareHostGraph) at
// 256x144. A test pass draws a capture texture uploaded through the real path
// (copyExternalImageToTexture into capture-textures.ts, bound as rgba8unorm-srgb) and an emissive
// 4.0 into `scene`; the debug tap reads `scene` (linear) and `encoded` (sRGB).
test('T405: linear HDR scene keeps 4.0; a capture colour round-trips linearise -> scene -> encode within 1/255', async ({
  hook,
}) => {
  const r = await hook.page.evaluate(() => window.__renderRiffTest!.graph.hdrProbe());
  console.log(`[graph] hdrProbe ${JSON.stringify(r)}`);
  expect(r.size).toEqual({ width: 256, height: 144 });
  expect(r.sceneFormat).toBe('rgba16float');
  // A1: emissive 4.0 is kept in the scene (+-1%); this probe runs the post chain with bloom off
  // and tonemap `none` (T407), so it clamps to white in the encode
  for (let c = 0; c < 3; c++) {
    expect(Math.abs(r.emissive.scene[c]! - 4) / 4).toBeLessThanOrEqual(0.01);
    expect(r.emissive.encoded[c]).toBe(255);
  }
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  r.captureBytes.forEach((bytes, i) => {
    const t = r.capture[i]!;
    for (let c = 0; c < 3; c++) {
      const want = lin(bytes[c]! / 255);
      // the scene holds the LINEAR value (half float: ~3 significant digits)
      expect(Math.abs(t.scene[c]! - want), `texel ${i} ch ${c} scene`).toBeLessThanOrEqual(
        2e-3 * want + 2e-4,
      );
      // and the encode gives back the sRGB byte
      expect(Math.abs(t.encoded[c]! - bytes[c]!), `texel ${i} ch ${c} encoded`).toBeLessThanOrEqual(
        1,
      );
    }
  });
});
