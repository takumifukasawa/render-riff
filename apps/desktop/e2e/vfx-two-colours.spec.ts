// VI4: a copy of `freeParticles` as created (vfx.create, on its own entity) draws with
// OutputFreePoint, so it keeps the original's look (additive, blue at rest -> orange when fast)
// instead of white points. Two colours at once are vfx-entity-overrides.spec.ts (one effect, two
// entities); a copy with its own colour is vfx-entity-transform.spec.ts.
import { copyFileSync } from 'node:fs';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng } from './png-probe';

const NAME = 'freeCopy';
/** The shipped capacity: at opacity 0.25 one particle is dim, the look is the sum of many. */
const CAPACITY = 1_000_000;

/** Pixels (every 2nd in x and y) where `match` holds. */
function count(
  img: ReturnType<typeof decodePng>,
  match: (r: number, g: number, b: number) => boolean,
) {
  let n = 0;
  for (let y = 0; y < img.height; y += 2)
    for (let x = 0; x < img.width; x += 2) {
      const i = (y * img.width + x) * 4;
      if (match(img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!)) n++;
    }
  return n;
}

test('VI4: a copy of freeParticles as created keeps the blue -> orange look (no white points)', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page } = app.hook;
  try {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await client.result('vfx.create', { name: NAME, from: 'freeParticles' });
    const entity = legacyVfxLaneEntity('e-copy', NAME, NAME);
    Object.assign(entity.components[0]!.data, { throttle: 1 });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [entity] }],
      label: 'copy',
    });
    await expect
      .poll(
        async () => {
          const stats = await page.evaluate(() => window.__renderRiffVfx?.stats() ?? []);
          const s = stats.find((x) => x.id === 'e-copy');
          return s && [s.alive, s.error];
        },
        { timeout: 30_000 },
      )
      .toEqual([CAPACITY, null]);
    const shot = await client.result<CaptureResult>('capture', {
      target: 'game',
      afterSeq: applied.seq,
    });
    if (process.env['RR_SHOT']) copyFileSync(shot.path, process.env['RR_SHOT']);
    const img = decodePng(shot.path);
    const blueish = count(img, (r, _g, b) => b > r + 30);
    const orangeish = count(img, (r, _g, b) => r > b + 30);
    const white = count(img, (r, g, b) => Math.min(r, g, b) > 200);
    const seen = `blueish ${blueish} orangeish ${orangeish} white ${white}`;
    console.log(`[vi4] ${seen}`);
    expect({ blueish: blueish > 50, orangeish: orangeish > 50 }, seen).toEqual({
      blueish: true,
      orangeish: true,
    });
    expect(white, seen).toBeLessThan((blueish + orangeish) / 10);
    expect(await app.hook.diagnostics()).toEqual([]);
  } finally {
    await app.close();
  }
});
