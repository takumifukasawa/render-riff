// Two looks of the free particles at once: `freeParticles` is one fixed Engine lane, so a second
// colour is a copy of the effect (vfx.create from freeParticles) on its own entity. Each copy is an
// ordinary lane: own pool, own colour, both draw in the same frame.
import { copyFileSync } from 'node:fs';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng } from './png-probe';

// Different spawn seeds: with the same one both pools move alike and the points cover each other.
const SEEDS = { freeRed: 1, freeBlue: 2 } as const;
const COLOURS = { freeRed: { r: 4, g: 0, b: 0 }, freeBlue: { r: 0, g: 0, b: 4 } } as const;

test('two copies of freeParticles in two colours draw at once (one lane per entity)', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page } = app.hook;
  const stats = () => page.evaluate(() => window.__renderRiffVfx!.stats());
  try {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    for (const [name, colour] of Object.entries(COLOURS)) {
      await client.result('vfx.create', { name, from: 'freeParticles' });
      const r = await client.result<VfxApplyApiResult>('vfx.apply', {
        name,
        ops: [
          { op: 'set', path: ['capacity'], value: 50_000 },
          {
            op: 'set',
            path: ['initialize', 'spawn', 'params', 'seed'],
            value: SEEDS[name as keyof typeof SEEDS],
          },
          {
            op: 'insert',
            path: ['initialize'],
            index: 1,
            value: { id: 'color', module: 'SetColor', params: colour },
          },
        ],
      });
      expect(r.status, JSON.stringify(r)).not.toBe('failed');
    }
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [
        {
          op: 'add',
          entities: Object.keys(COLOURS).map((n) => legacyVfxLaneEntity(`e-${n}`, n, n)),
        },
      ],
      label: 'two colours',
    });
    for (const n of Object.keys(COLOURS)) {
      await expect
        .poll(async () => (await stats()).some((s) => s.id === `e-${n}`), { timeout: 30_000 })
        .toBe(true);
      await client.result('params.set', { id: `vfx.e-${n}.throttle`, value: 1 });
    }
    await expect
      .poll(
        async () =>
          (await stats()).filter((s) => s.id.startsWith('e-free')).map((s) => [s.alive, s.error]),
        { timeout: 30_000 },
      )
      .toEqual([
        [50_000, null],
        [50_000, null],
      ]);
    const shot = await client.result<CaptureResult>('capture', {
      target: 'game',
      afterSeq: applied.seq,
    });
    if (process.env['RR_SHOT']) copyFileSync(shot.path, process.env['RR_SHOT']);
    const img = decodePng(shot.path);
    let red = 0;
    let blue = 0;
    for (let y = 0; y < img.height; y += 2)
      for (let x = 0; x < img.width; x += 2) {
        const i = (y * img.width + x) * 4;
        const [r, g, b] = [img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!];
        if (r > 120 && g < 80 && b < 80) red++;
        if (b > 120 && g < 80 && r < 80) blue++;
      }
    expect({ red: red > 50, blue: blue > 50 }, `red ${red} blue ${blue}`).toEqual({
      red: true,
      blue: true,
    });
    expect(await app.hook.diagnostics()).toEqual([]);
  } finally {
    await app.close();
  }
});
