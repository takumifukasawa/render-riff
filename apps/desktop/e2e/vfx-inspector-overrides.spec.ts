// VI2: the Inspector's Particles rows edit one entity's VFX overrides. Two entities on ONE effect:
// a drag of a colour param moves only the selected entity's lane and is one scene step (Mod+Z
// removes it), Esc writes nothing, Revert leaves nothing behind in the scene, and "Write to effect
// file" moves the value to the file.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Scene } from '@render-riff/scene';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { menuShowPanel, toLayout } from './ui';

const EFFECT = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'twoLooks',
  name: 'Two looks',
  capacity: 1000,
  emitter: [{ id: 'fill', module: 'FillToCapacity' }],
  initialize: [
    { id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } },
    { id: 'color', module: 'SetColor', params: { r: 1, g: 1, b: 1 } },
  ],
  update: [{ id: 'drag', module: 'Drag', params: { coefficient: 1 } }],
  render: [{ id: 'out', module: 'OutputPoint' }],
};
const IDS = ['e-one', 'e-two'] as const;

test('two entities on one effect: a colour dragged in the Inspector is saved on the selected one only', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-vi2-sk-')));
  const file = join(sketchRoot, 'vfx', 'twoLooks.vfx.json');
  writeFileSync(file, JSON.stringify(EFFECT, null, 2));
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: IDS.map((id) => legacyVfxLaneEntity(id, EFFECT.id, id)) }],
      label: 'two entities',
    });
    const live = async (param: string) => {
      const { params } = await client.result<ParamsListResult>('params.list', {});
      return IDS.map((id) => params.find((p) => p.id === `vfx.${id}.${param}`)?.value);
    };
    await expect.poll(() => live('color.r'), { timeout: 60_000 }).toEqual([1, 1]);
    const data = async (id: string) => {
      const { scene } = await client.result<{ scene: Scene }>('scene.get', { layer: 'authored' });
      return scene.entities.find((e) => e.id === id)!.components[0]!.data;
    };
    const clean = { lane: EFFECT.id, enabled: true };

    await menuShowPanel(app.hook, 'hierarchy');
    await editor.getByTestId('hierarchy-row-e-one').click();
    await menuShowPanel(app.hook, 'inspector');
    const red = editor.getByTestId('param-vfx-e-one-color-r');
    const field = editor.getByTestId('param-vfx-e-one-color-r-slider');
    const row = editor.locator('.rr-override', { has: red });
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.scrollIntoViewIfNeeded();
    /** Press on the field and move left; the caller lets go. */
    const drag = async () => {
      const box = (await field.boundingBox())!;
      const [x, y] = [box.x + box.width * 0.7, box.y + box.height / 2];
      await editor.mouse.move(x, y);
      await editor.mouse.down();
      for (let i = 1; i <= 10; i++) await editor.mouse.move(x - 4 * i, y);
      await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).not.toBe(1);
      expect((await live('color.r'))[1]).toBe(1);
      expect(await data('e-one')).toEqual(clean); // the scene is written on release only
    };

    // Esc: the live value is back, nothing is saved
    await drag();
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([1, 1]);
    expect(await data('e-one')).toEqual(clean);

    // released: saved on this entity, the other lane keeps the effect's value
    await drag();
    await editor.mouse.up();
    await expect.poll(async () => (await data('e-one'))['params']).toBeDefined();
    const saved = ((await data('e-one'))['params'] as { color: { r: number } }).color.r;
    expect(await data('e-one')).toEqual({ ...clean, params: { color: { r: saved } } });
    expect(await data('e-two')).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([saved, 1]);
    await expect(row).toHaveAttribute('data-overridden', 'true');
    await expect(row).not.toHaveAttribute('data-live-differs', 'true');

    // a live write (as MIDI does) on another param: the dot, no override
    await page.evaluate(() => window.__renderRiffVfx!.setParam('e-one', 'color.b', 0.5));
    await expect(editor.getByTestId('param-vfx-e-one-color-b-live')).toBeVisible({
      timeout: 10_000,
    });
    const shot = test.info().outputPath('vi2-inspector.png');
    await editor.locator('[data-slot="inspector"]').screenshot({ path: shot });
    const copyTo = process.env.RENDER_RIFF_VI2_SHOT;
    if (copyTo) {
      mkdirSync(dirname(copyTo), { recursive: true });
      copyFileSync(shot, copyTo);
    }

    // one undo step
    await field.focus();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(1);

    // Revert: no leftovers in the scene
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(saved);
    await expect(row).toHaveAttribute('data-overridden', 'true');
    await editor.getByTestId('param-vfx-e-one-color-r-menu').click();
    await editor.getByTestId('param-override-revert').click();
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([1, 1]);

    // Write to effect file: the file and both entities get the value, the override goes
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(saved);
    await expect(field).toHaveAttribute('aria-valuenow', String(saved), { timeout: 10_000 });
    await editor.getByTestId('param-vfx-e-one-color-r-menu').click();
    await editor.getByTestId('param-override-write').click();
    await expect.poll(() => data('e-one'), { timeout: 20_000 }).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 20_000 }).toEqual([saved, saved]);
    const written = JSON.parse(readFileSync(file, 'utf8')) as typeof EFFECT;
    expect(written.initialize[1]!.params).toMatchObject({ r: saved });
    expect(await app.hook.diagnostics()).toEqual([]);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
