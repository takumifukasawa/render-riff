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
