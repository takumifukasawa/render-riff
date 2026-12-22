// VI1c: two entities on ONE effect file, told apart only by what the scene holds (`data.params`,
// `data.throttle`): two colours at once, an override edit moves the live param without rebuilding
// the lane, and a restarted app draws both again without any input.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/live/test-hooks';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp, type ApiClient } from './api-client';
import { expect, test } from './fixtures';
import { decodePng } from './png-probe';
import { seedSketchRoot } from './sketch-root';

const CAPACITY = 50_000;
const EFFECT = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'twoLooks',
  name: 'Two looks',
  capacity: CAPACITY,
  emitter: [{ id: 'fill', module: 'FillToCapacity' }],
  initialize: [
    { id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } },
    { id: 'color', module: 'SetColor', params: { r: 1, g: 1, b: 1 } },
  ],
  update: [{ id: 'drag', module: 'Drag', params: { coefficient: 1 } }],
  render: [{ id: 'out', module: 'OutputPoint' }],
};
// Different spawn seeds: with the same one the points of both lanes cover each other.
const PARAMS = {
  'e-red': { spawn: { seed: 1 }, color: { r: 4, g: 0, b: 0 } },
  'e-blue': { spawn: { seed: 2 }, color: { r: 0, g: 0, b: 4 } },
};
const IDS = Object.keys(PARAMS) as (keyof typeof PARAMS)[];

const waitStage3 = (page: Page) =>
  page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, { timeout: 30_000 });

/** Both lanes are full and without an error. */
async function waitLanes(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.__renderRiffVfx?.stats() ?? []))
          .filter((s) => s.id.startsWith('e-'))
          .map((s) => [s.id, s.alive, s.error]),
      { timeout: 60_000 },
    )
    .toEqual(IDS.map((id) => [id, CAPACITY, null]));
}

async function expectBothColours(client: ApiClient, afterSeq?: number): Promise<void> {
  const shot = await client.result<CaptureResult>('capture', {
    target: 'game',
    ...(afterSeq === undefined ? {} : { afterSeq }),
  });
  const img = decodePng(shot.path);
  let red = 0;
  let blue = 0;
  for (let i = 0; i < img.rgba.length; i += 4) {
    const [r, g, b] = [img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!];
    if (r > 120 && g < 80 && b < 80) red++;
    if (b > 120 && g < 80 && r < 80) blue++;
  }
  expect({ red: red > 200, blue: blue > 200 }, `red ${red} blue ${blue}`).toEqual({
    red: true,
    blue: true,
  });
}

test('one effect, two entities: the colours and Throttles saved in the scene draw, also after a restart', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-vi1c-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-vi1c-sk-')));
  writeFileSync(join(sketchRoot, 'vfx', 'twoLooks.vfx.json'), JSON.stringify(EFFECT, null, 2));
  try {
    const first = await launchApiApp({ userData, sketchRoot });
    try {
      const { client } = first;
      const { editor, page } = first.app.hook;
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await waitStage3(page);
      const entities = IDS.map((id) => {
        const e = legacyVfxLaneEntity(id, EFFECT.id, id);
        Object.assign(e.components[0]!.data, { params: PARAMS[id], throttle: 1 });
        return e;
      });
      const added = await client.result<SceneApplyResult>('scene.apply', {
        ops: [{ op: 'add', entities }],
        label: 'two looks',
      });
      await waitLanes(page);
      await expectBothColours(client, added.seq);

      // an override edit: the live param follows, the lane is not rebuilt
      const lane = () =>
        page.evaluate(() => ({
          revision: window.__renderRiffVfx!.revision('e-red'),
          alive: window.__renderRiffVfx!.stats().find((s) => s.id === 'e-red')?.alive,
        }));
      const green = async () => {
        const r = await client.result<{ params: { id: string; value: unknown }[] }>('params.list', {
          namespace: 'vfx.e-red',
        });
        return r.params.find((p) => p.id === 'vfx.e-red.color.g')?.value;
      };
      expect(await green()).toBe(0);
      const before = await lane();
      await client.result('scene.apply', {
        ops: [
          {
            op: 'set',
            id: 'e-red',
            path: ['components', 'c-particles', 'data', 'params', 'color', 'g'],
            value: 0.125,
          },
        ],
        label: 'override',
      });
      await expect.poll(green, { timeout: 15_000 }).toBe(0.125);
      expect(await lane()).toEqual(before);
      expect(await first.app.hook.diagnostics()).toEqual([]);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await first.app.close();
    }

    const again = await launchApiApp({ userData, sketchRoot });
    try {
      // no input: the stage-3 view comes back open, the lanes at the Throttle of the scene file
      const { page } = again.app.hook;
      await waitStage3(page);
      await waitLanes(page);
      await expectBothColours(again.client);
      expect(await again.app.hook.diagnostics()).toEqual([]);
    } finally {
      await again.app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
