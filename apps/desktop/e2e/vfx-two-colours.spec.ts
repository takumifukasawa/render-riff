// Two looks of the free particles at once: `freeParticles` is one fixed Engine lane, so a second
// colour is a copy of the effect (vfx.create from freeParticles) on its own entity. Each copy is an
// ordinary lane: own pool, own colour, both draw in the same frame. VI4: the copy draws with
// OutputFreePoint, so the colour is its slow / fast params (no SetColor), and a copy as created
// has the original's look (additive, blue at rest -> orange when fast) instead of white points.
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

type Rgb = [number, number, number];
type Copy = { name: string; seed: number; capacity: number; colour?: Rgb };

// Different spawn seeds: with the same one both pools move alike and the points cover each other.
const COPIES: Copy[] = [
  { name: 'freeRed', seed: 1, capacity: 50_000, colour: [16, 0, 0] },
  { name: 'freeBlue', seed: 2, capacity: 50_000, colour: [0, 0, 16] },
];

const channels = (prefix: 'slow' | 'fast', c: Rgb) => ({
  [`${prefix}R`]: c[0],
  [`${prefix}G`]: c[1],
  [`${prefix}B`]: c[2],
});

/** Stage 3 on, one copy of freeParticles per entry on its own entity, Throttle 1, capture. */
async function shotOfCopies(copies: Copy[]) {
  const { app, client } = await launchApiApp();
  const { editor, page } = app.hook;
  const stats = () => page.evaluate(() => window.__renderRiffVfx!.stats());
  try {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    for (const { name, seed, capacity, colour } of copies) {
      await client.result('vfx.create', { name, from: 'freeParticles' });
      const look = colour ? { ...channels('slow', colour), ...channels('fast', colour) } : {};
      const r = await client.result<VfxApplyApiResult>('vfx.apply', {
        name,
        ops: [
          { op: 'set', path: ['capacity'], value: capacity },
          { op: 'set', path: ['initialize', 'spawn', 'params', 'seed'], value: seed },
          // the shipped render module has no params object: set it whole
          ...(colour ? [{ op: 'set', path: ['render', 'out', 'params'], value: look }] : []),
        ],
      });
      expect(r.status, JSON.stringify(r)).not.toBe('failed');
    }
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [
        {
          op: 'add',
          entities: copies.map(({ name: n }) => legacyVfxLaneEntity(`e-${n}`, n, n)),
        },
      ],
      label: 'copies',
    });
    for (const { name: n } of copies) {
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
      .toEqual(copies.map((c) => [c.capacity, null]));
    const shot = await client.result<CaptureResult>('capture', {
      target: 'game',
      afterSeq: applied.seq,
    });
    if (process.env['RR_SHOT']) copyFileSync(shot.path, process.env['RR_SHOT']);
    expect(await app.hook.diagnostics()).toEqual([]);
    return decodePng(shot.path);
  } finally {
    await app.close();
  }
}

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

test('two copies of freeParticles in two colours draw at once (one lane per entity)', async () => {
  test.setTimeout(240_000);
  const img = await shotOfCopies(COPIES);
  const red = count(img, (r, g, b) => r > 120 && g < 80 && b < 80);
  const blue = count(img, (r, g, b) => b > 120 && g < 80 && r < 80);
  expect({ red: red > 50, blue: blue > 50 }, `red ${red} blue ${blue}`).toEqual({
    red: true,
    blue: true,
  });
});

test('VI4: a copy of freeParticles as created keeps the blue -> orange look (no white points)', async () => {
  test.setTimeout(240_000);
  // the shipped capacity: at opacity 0.25 one particle is dim, the look is the sum of many
  const img = await shotOfCopies([{ name: 'freeCopy', seed: 1, capacity: 1_000_000 }]);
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
});
