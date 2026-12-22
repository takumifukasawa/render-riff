// VI1c / VI5: two entities on ONE effect file, told apart only by what the scene holds
// (`data.params`, `data.throttle`, the Transform): each colour is on its own side of the picture and
// the lower Throttle has fewer points, an override edit moves the live param without rebuilding the
// lane, and a restarted app draws the same again without any input.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const CAPACITY = 5_000;
const EFFECT = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'twoLooks',
  name: 'Two looks',
  capacity: CAPACITY,
  emitter: [{ id: 'fill', module: 'FillToCapacity' }],
  initialize: [{ id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } }],
  // strong: the points stop close to where they spawn, so the picture does not depend on the time
  update: [{ id: 'drag', module: 'Drag', params: { coefficient: 16 } }],
  render: [{ id: 'out', module: 'OutputFreePoint' }],
};
/** One colour for slow and fast points (the module mixes them by speed). */
const look = (r: number, g: number, b: number) => ({
  ...{ slowR: r, slowG: g, slowB: b },
  ...{ fastR: r, fastG: g, fastB: b },
});
// `x`: metres right of the game camera's axis. Throttle 0.5 draws a quarter of the points.
const LOOKS = {
  'e-red': { x: -0.6, throttle: 1, params: { spawn: { seed: 1 }, out: look(16, 0, 0) } },
  'e-blue': { x: 0.6, throttle: 0.5, params: { spawn: { seed: 2 }, out: look(0, 0, 16) } },
};
const IDS = Object.keys(LOOKS) as (keyof typeof LOOKS)[];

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

/** Capture (kept as `<name>.png` of the test output) and check colour, side and Throttle. */
async function expectBothLooks(client: ApiClient, name: string, afterSeq?: number) {
  const shot = await client.result<CaptureResult>('capture', {
    target: 'game',
    ...(afterSeq === undefined ? {} : { afterSeq }),
  });
  copyFileSync(shot.path, test.info().outputPath(`${name}.png`));
  const img = decodePng(shot.path);
  const n = { redLeft: 0, redRight: 0, blueLeft: 0, blueRight: 0 };
  for (let i = 0; i < img.rgba.length; i += 4) {
    const [r, g, b] = [img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!];
    const left = (i / 4) % img.width < img.width / 2;
    if (r > 120 && g < 80 && b < 80) n[left ? 'redLeft' : 'redRight']++;
    if (b > 120 && g < 80 && r < 80) n[left ? 'blueLeft' : 'blueRight']++;
  }
  const seen = `${name} ${JSON.stringify(n)}`;
  console.log(`[vi5] ${seen}`);
  expect(n.blueRight, seen).toBeGreaterThan(200);
  expect(n.redLeft, seen).toBeGreaterThan(n.blueRight * 2);
  expect(n.redRight, seen).toBeLessThan(n.redLeft / 50);
  expect(n.blueLeft, seen).toBeLessThan(n.blueRight / 50);
}

test('one effect, two entities: the colours, positions and Throttles saved in the scene draw, also after a restart', async () => {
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
      const camera = () => page.evaluate(() => window.__renderRiffStage3!.gameCamera());
      await expect.poll(camera, { timeout: 30_000 }).not.toBeNull();
      const cam = (await camera())!;
      const entities = IDS.map((id) => {
        const { x, params, throttle } = LOOKS[id];
        const e = legacyVfxLaneEntity(id, EFFECT.id, id);
        Object.assign(e.components[0]!.data, { params, throttle });
        // 3 m in front of the game camera; the cloud's radius is 0.3 m
        const t = [0, 1, 2].map((k) => cam[12 + k]! - 3 * cam[8 + k]! + x * cam[k]!);
        return { ...e, transform: { ...e.transform, t, s: [0.2, 0.2, 0.2] } };
      });
      const added = await client.result<SceneApplyResult>('scene.apply', {
        ops: [{ op: 'add', entities }],
        label: 'two looks',
      });
      await waitLanes(page);
      await expectBothLooks(client, 'before', added.seq);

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
        return r.params.find((p) => p.id === 'vfx.e-red.out.slowG')?.value;
      };
      expect(await green()).toBe(0);
      const before = await lane();
      await client.result('scene.apply', {
        ops: [
          {
            op: 'set',
            id: 'e-red',
            path: ['components', 'c-particles', 'data', 'params', 'out', 'slowG'],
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
      // no input: the stage-3 view comes back open, the lanes as the scene file has them
      const { page } = again.app.hook;
      await waitStage3(page);
      await waitLanes(page);
      await expectBothLooks(again.client, 'after');
      expect(await again.app.hook.diagnostics()).toEqual([]);
    } finally {
      await again.app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
