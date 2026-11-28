// T414 G-buffer bandwidth measurement (decision 0011 addendum): not part of the e2e check
// (matches *.spike.ts). Run after `npm run build:e2e`:
//   RENDER_RIFF_BACKGROUND=1 npx playwright test --config playwright.config.ts \
//     --grep gbuffer e2e/gbuffer-bandwidth.spike.ts   (with testMatch overridden, see below)
import { test } from './fixtures';

test.use({});

test('gbuffer bandwidth at 1080p and 4K', async ({ hook }) => {
  test.setTimeout(300_000);
  for (const [width, height] of [
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    const rows = await hook.page.evaluate((o) => window.__renderRiffTest!.graph.gbufferTiming(o), {
      width,
      height,
      frames: 300,
    });
    for (const r of rows)
      console.log(
        `[gbuffer] ${width}x${height} ${r.name.padEnd(22)} ${String(r.bytesPerPixel).padStart(2)} B/px  GPU median ${r.gpu?.median.toFixed(3)} mean ${r.gpu?.mean.toFixed(3)}  wall median ${r.wall.median.toFixed(3)}`,
      );
  }
});

import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/preload-check';

test('lighting on / off A/B in the running app (clip + lanes)', async ({ hook }) => {
  test.setTimeout(300_000);
  const { page, editor } = hook;
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await page.evaluate(() =>
    window.api!.capture.play({ file: 'demo.rrclip', loop: true }).catch(() => null),
  );
  await page.evaluate(() =>
    ['pointcloud', 'voxels', 'trails'].forEach((id) =>
      (
        window as unknown as { __renderRiffVfx: { setThrottle(i: string, v: number): void } }
      ).__renderRiffVfx.setThrottle(id, 1),
    ),
  );
  for (let round = 0; round < 3; round++)
    for (const enabled of [true, false]) {
      await page.evaluate((e) => window.__renderRiffStage3!.setLighting({ enabled: e }), enabled);
      await page.waitForTimeout(3000);
      const t = await page.evaluate(() => window.__renderRiffTest!.graph.timings());
      const st = await page.evaluate(() => window.__renderRiffStage3!.state());
      const pass = Object.entries(t?.passes ?? {})
        .filter(([k]) => /lighting|gbuffer|scene-meshes|background|vfx/.test(k))
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(' ');
      console.log(
        `[ab] lighting ${enabled ? 'on ' : 'off'} span ${t?.frameSpanMs?.toFixed(2)} frames ${st.framesShown} err ${st.error} ${pass}`,
      );
    }
});
