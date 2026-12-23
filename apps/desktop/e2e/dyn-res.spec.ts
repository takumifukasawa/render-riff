// T419c (decision 0011 #12, dynamic resolution) with real WebGPU:
//  - the debug tap: the host graph (declareHostGraph + present into an off-screen 256x144 canvas)
//    renders a 256x144 view at activeScale 0.5 and a native 128x72 view of the same pattern;
//    `tonemapped` / `encoded` (cropped to the active rect by the debug tap) and the presented
//    canvas agree within tolerance (graph.dynResProbe, host/dyn-res-probe.ts); T419R adds the
//    built-in grade with vignette + chromatic aberration (frame-centred) and the FXAA encode;
//  - the controller: with `render.dynamicResolution` on and a forced GPU time far above the
//    60 Hz budget, the Game view's scale drops below 1 and the debug tap reads the smaller active
//    rect; off brings it back to 1 (the Scene view never takes part).
import { postWgsl } from './post-wgsl';
import { expect, test } from './fixtures';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';

test.describe.configure({ mode: 'serial' });

test('a 256x144 view at scale 0.5 equals a native 128x72 render (debug tap + present)', async ({
  hook,
}) => {
  const run = (bloom: boolean) =>
    hook.page.evaluate((b) => window.__renderRiffTest!.graph.dynResProbe({ bloom: b }), bloom);
  const off = await run(false);
  console.log(`[dyn-res] bloom off ${JSON.stringify(off)}`);
  expect(off.active).toEqual({ width: 128, height: 72 });
  expect(off.native).toEqual({ width: 128, height: 72 });
  expect(off.encodedMean).toBeGreaterThan(20); // a picture, not an empty target
  // no bloom: every pass is texel-exact over the active rect
  expect(off.tonemapped.max).toBeLessThan(1e-3);
  expect(off.encoded.max).toBeLessThanOrEqual(1);
  // present: the active 128x72 vs the whole 128x72 target, bilinear into the same canvas rect
  expect(off.output.max).toBeLessThanOrEqual(2);
  const on = await run(true);
  console.log(`[dyn-res] bloom on ${JSON.stringify(on)}`);
  expect(on.active).toEqual({ width: 128, height: 72 });
  expect(on.tonemappedMean).toBeGreaterThan(off.tonemappedMean); // bloom ran
  // bloom mips: the active level sizes round like the native chain's (measured identical)
  expect(on.encoded.mean).toBeLessThan(1);
  expect(on.encoded.max).toBeLessThanOrEqual(2); // measured 0 (Apple GPU, 2026-12-21)
  expect(on.output.mean).toBeLessThan(1);

  // T419R: grade with vignette + radial CA (both centred on the frame = the active rect)
  const graded = await hook.page.evaluate(() =>
    window.__renderRiffTest!.graph.dynResProbe({
      grade: { vignette: { intensity: 0.9, smoothness: 0.8 }, ca: { amount: 0.02, radial: 1 } },
    }),
  );
  console.log(`[dyn-res] grade ${JSON.stringify(graded)}`);
  expect(graded.encodedMean).toBeLessThan(off.encodedMean - 5); // the vignette ran
  expect(graded.graded.mean).toBeLessThan(1e-3);
  expect(graded.encoded.mean).toBeLessThan(0.5);
  expect(graded.encoded.max).toBeLessThanOrEqual(2); // measured 0; pre-T419R shader: 193
  expect(graded.output.mean).toBeLessThan(1);

  // T419R: the FXAA encode in place of encode
  const fxaa = await hook.page.evaluate(() =>
    window.__renderRiffTest!.graph.dynResProbe({ fxaa: true }),
  );
  console.log(`[dyn-res] fxaa ${JSON.stringify(fxaa)}`);
  expect(fxaa.encoded.mean).toBeLessThan(0.5);
  expect(fxaa.encoded.max).toBeLessThanOrEqual(2); // measured 0 (Apple GPU, 2026-12-21)
  expect(fxaa.output.mean).toBeLessThan(1);
});

// T419R2: a user full-pass written for UV 0..1 sees the same image at scale 0.5 as natively.
// It samples the scene outside 0..1 (clamped to the active rect's edge) and feeds back a zoomed
// previous frame over 4 frames, so a UV or history that spans the whole texture shows up.
const FULL_PASS_GLSL = `void main() {
    vec3 s = rrSceneLod(vUv * 1.2 - 0.1, 0.0).rgb;
    vec3 p = rrPrevLod(vUv * 0.9 + 0.05, 0.0).rgb;
    outColor = vec4(s * 0.5 + p * 0.5 + vec3(0.1) * resolution.x / 128.0, 1.0);
}
`;

test('a user full-pass (scene + previous frame) at scale 0.5 equals the native render', async ({
  hook,
}) => {
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  const c = loadShaderCompiler().compile(FULL_PASS_GLSL, { template: 'fragmentFull' });
  expect(c.diagnostics).toEqual([]);
  const wgsl = c.wgsl!;
  const run = (scale: number) =>
    hook.page.evaluate(
      ([w, s]) =>
        window.__renderRiffTest!.graph.dynResProbe({ full: { wgsl: w, frames: 4, scale: s } }),
      [wgsl, scale] as const,
    );
  const plain = await hook.page.evaluate(() => window.__renderRiffTest!.graph.dynResProbe({}));
  for (const scale of [1, 0.5]) {
    const r = await run(scale);
    console.log(`[dyn-res] full pass (own scale ${scale}) ${JSON.stringify(r)}`);
    expect(r.active).toEqual({ width: 128, height: 72 });
    expect(Math.abs(r.tonemappedMean - plain.tonemappedMean)).toBeGreaterThan(1e-3); // it ran
    expect(r.tonemapped.max).toBeLessThan(1e-3); // measured 0 (Apple GPU, 2026-12-21)
    expect(r.encoded.max).toBeLessThanOrEqual(2);
    expect(r.output.mean).toBeLessThan(1);
  }
});

test('G5: user post passes at the three points at scale 0.5 equal the native render', async ({
  hook,
}) => {
  // a position-dependent change at each point: a wrong rect or resolution shows up
  const wgsl = postWgsl('r = c * (0.5 + 0.5 * uv.x) + vec3f(0.1 * fract(uv.y * 9.0));');
  const passes = (['beforeBloom', 'afterTonemap', 'final'] as const).map((point) => ({
    id: point,
    point,
    priority: 0,
    wgsl,
  }));
  const run = (p: typeof passes) =>
    hook.page.evaluate((x) => window.__renderRiffTest!.graph.dynResProbe({ passes: x }), p);
  const plain = await run([]);
  const r = await run(passes);
  console.log(`[dyn-res] user post ${JSON.stringify(r)}`);
  expect(r.active).toEqual({ width: 128, height: 72 });
  expect(Math.abs(r.encodedMean - plain.encodedMean)).toBeGreaterThan(1); // they ran
  expect(r.tonemapped.max).toBeLessThan(1e-3);
  expect(r.graded.max).toBeLessThan(1e-3);
  expect(r.encoded.max).toBeLessThanOrEqual(1);
});

test('the controller lowers the Game view scale under a forced low budget; off restores 1', async ({
  hook,
}) => {
  const { page, editor } = hook;
  const stats = () => page.evaluate(() => window.__renderRiffTest!.graph.stats().render.dynRes);
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.__renderRiffTest!.graph.stats())).viewFrames['game'] ?? 0,
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0);
  const full = await page.evaluate(
    () =>
      window.__renderRiffTest!.graph.stats().render.views.find((v) => v.name === 'game') ?? null,
  );
  expect(full).not.toBeNull();
  try {
    await page.evaluate(() => {
      const g = window.__renderRiffTest!.graph;
      g.setDynResGpuMs(100); // ~6x the 60 Hz budget
      g.setDynamicResolution(true);
    });
    await expect
      .poll(async () => (await stats()).views.find((v) => v.name === 'game')?.scale ?? 1, {
        timeout: 30_000,
      })
      .toBeLessThan(0.9);
    const s = await stats();
    expect(s.enabled).toBe(true);
    expect(s.applied).toBe(true);
    expect(s.views.some((v) => v.name === 'scene')).toBe(false);
    // the debug tap reads the active rect of the Game view: smaller than the render size
    const tap = await page.evaluate(() => window.__renderRiffTest!.graph.sample('game', 'encoded'));
    expect(tap.width).toBeLessThan(full!.width);
    expect(tap.height).toBeLessThan(full!.height);
    expect(tap.finite).toBe(true);
  } finally {
    await page.evaluate(() => {
      const g = window.__renderRiffTest!.graph;
      g.setDynamicResolution(false);
      g.setDynResGpuMs(null);
    });
  }
  expect((await stats()).views).toEqual([]);
  const tap = await page.evaluate(() => window.__renderRiffTest!.graph.sample('game', 'encoded'));
  expect([tap.width, tap.height]).toEqual([full!.width, full!.height]);
  // the app is shared: a view left open turns the next spec's toggle into a close (failure.spec)
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect
    .poll(
      () => page.evaluate(() => window.__renderRiffTest!.graph.json()!.views.map((v) => v.name)),
      { timeout: 30_000 },
    )
    .toEqual(['stage1']);
});
