// G403 (screenshots only, not part of the check): the Scene view with the move gizmo, the rotate
// gizmo, a selected light and a selected camera, saved as PNGs to $G403_SHOTS/<prefix>-*.png.
// Skipped unless G403_SHOTS is set. Run before / after the palette change with a different prefix.
import type { Page } from '@playwright/test';
import {
  componentDefaultData,
  rotationFromZ,
  sceneRegistry,
  type Entity,
} from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';
import {
  roleSpec,
  type RoleSpec,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';
import type { JsonObject } from '@render-riff/scene';

type Quat = [number, number, number, number];
const OUT = process.env.G403_SHOTS;
const PREFIX = process.env.G403_PREFIX ?? 'shot';

const entity = (
  id: string,
  actor: RoleSpec,
  t: [number, number, number],
  r: Quat = rot(),
  s: [number, number, number] = [1, 1, 1],
): Entity =>
  testEntity({ id, name: id, parent: null, transform: { t, r, s }, role: actor, components: [] });
const data = (type: string, sub?: string, extra: Record<string, unknown> = {}) =>
  ({ ...componentDefaultData(sceneRegistry, type, sub), ...extra }) as JsonObject;
const icons = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.icons());
const gizmo = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.gizmo());

test.skip(!OUT, 'G403_SHOTS not set');

test('G403: screenshots of the Scene view gizmos and helpers', async () => {
  test.setTimeout(300_000);
  const app = await launchApp();
  try {
    const { editor, page: output } = app.hook;
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');
    await editor.evaluate(
      (es) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: es }]),
      [
        {
          ...entity('g-cube', roleSpec('mesh', 'cube', data('mesh', 'cube')), [0, 0.75, 0]),
          transform: { t: [0, 0.75, 0], r: rot(), s: [1.5, 1.5, 1.5] },
        },
        entity(
          'g-spot',
          roleSpec('light', 'spot', data('light', 'spot', { range: 4 })),
          [-2.2, 2.4, 1.2],
          rotationFromZ([0.5, 0.6, -0.3]) as Quat,
        ),
        entity(
          'g-point',
          roleSpec('light', 'point', data('light', 'point', { range: 3 })),
          [2.2, 1.6, 1.4],
        ),
        entity(
          'g-cam',
          roleSpec('virtualCamera', undefined, data('virtualCamera', undefined, { fov: 50 })),
          [2.4, 1.2, -2.6],
          rotationFromZ([-0.7, -0.1, 0.7]) as Quat,
        ),
      ] as Entity[],
    );
    await output.evaluate(() => {
      window.__renderRiffStage3!.setViewCamera('scene', {
        target: [0, 0.8, 0],
        yaw: 0.6,
        pitch: 0.35,
        distance: 8,
      });
    });
    await expect.poll(async () => (await icons(editor))['g-cam'] ?? null).not.toBeNull();
    const shot = (name: string) =>
      editor.getByTestId('scene-view').screenshot({ path: `${OUT}/${PREFIX}-${name}.png` });
    const select = async (id: string) => {
      const ic = (await icons(editor))[id]!;
      await editor.mouse.click(ic.x, ic.y);
      await expect.poll(async () => (await gizmo(editor)).target).toBe(id);
      await editor.mouse.move(5, 5);
    };

    // move gizmo on the cube: click the cube in the picture
    const p = await output.evaluate(() =>
      window.__renderRiffStage3!.project([0, 0.75, 0], 'scene'),
    );
    const box = (await editor.getByTestId('scene-view-canvas').boundingBox())!;
    await editor.mouse.click(box.x + p!.u * box.width + 22, box.y + p!.v * box.height + 22);
    await expect.poll(async () => (await gizmo(editor)).target).toBe('g-cube');
    await editor.mouse.move(box.x + 5, box.y + box.height - 5);
    await editor.waitForTimeout(400);
    await shot('move');
    // rotate gizmo
    await editor.getByTestId('scene-view').focus();
    await editor.keyboard.press('e');
    await editor.waitForTimeout(400);
    await shot('rotate');
    await editor.keyboard.press('w');
    await select('g-spot');
    await editor.waitForTimeout(400);
    await shot('light');
    await select('g-cam');
    await editor.waitForTimeout(400);
    await shot('camera');
  } finally {
    await app.close();
  }
});
