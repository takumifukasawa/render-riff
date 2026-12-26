// PB06 (decision 0016 Q124 rewrite): a Rename in the Project panel rewrites the references to the
// renamed file, real mouse / keyboard input against the built app, in its own temp project.
// - an SDF map used by the open scene AND by a second saved scene: both point to the new name (the
//   open one saved by the autosave, NOT an undo step (PB07, Q131); the other by main), the object
//   keeps the user's code under the new name (its Code tab shows it, nothing is re-created under
//   the old name), the engine keeps the code it APPLIED (never saved) under the new name (PB07),
//   Undo after the rename undoes the earlier edit only and keeps the new reference;
// - a custom module file with its Code tab open (G2a-2): no question, the effect file naming it
//   follows, the tab becomes the new file's function and Save writes the new file (no refused
//   Save, no re-created old file); the restart half of a fixed function's file is
//   project-rename-follow.spec.ts;
// - DA1: an effect file: its id, the open scene and the running lane follow;
// - a rename a reference could not load (a space in a map name) is refused inline, nothing moves;
// - an image of `textures/` (M4U): the materials that name it follow, their undo steps too;
// - a scene file that cannot be switched over is named in the panel (the partial-failure path is
//   covered in vitest: main/project-files-rename.test.ts).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { defaultScene, serializeSceneFile, type Entity, type Scene } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { expect, lastGoodFileOf, launchApp, test, type Launched } from './fixtures';
import { launchApiApp } from './api-client';
import { flatPng } from './material-textures-ui-check';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';
import { roleDataOf, roleTypeOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const MAP = `// pb06-user-code\nfloat map(vec3 p) {\n    return length(p) - 0.5;\n}\n`;
const state = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.state()!);
const undo = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
const mapOfScene = (text: string) =>
  (JSON.parse(text) as { scene: Scene }).scene.entities.map(
    (e) => (roleDataOf(e) as { map?: string }).map,
  );

test('Rename rewrites references: an SDF map in the open and a second saved scene (not undoable, the applied code moves), a module file with its Code tab open', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pb06-'));
  const root = seedSketchRoot(join(tmp, 'show'));
  mkdirSync(join(root, 'sdf'), { recursive: true });
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'pb06-map.glsl'), MAP);
  const blob: Entity = testEntity({
    id: 'pb06-blob',
    name: 'PB06 Blob',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'sdf',
    data: { map: 'pb06-map.glsl', size: [1, 1, 1], color: [1, 1, 1] },
    components: [],
  });
  const second: Scene = { ...defaultScene(), entities: [blob] };
  writeFileSync(join(root, 'scenes', 'pb06-second.scene.json'), serializeSceneFile(second));
  const userData = join(tmp, 'userData');
  mkdirSync(userData, { recursive: true });
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    const { editor, page } = app.hook;
    await toLayout(editor, 'production');
    await expect.poll(async () => (await state(editor)).name).toBe('main');
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    const contents = panel.locator('[data-slot="project-contents"]');
    const status = panel.locator('[data-slot="project-op-status"]');
    const opError = panel.locator('[data-slot="project-op-error"]');
    const input = panel.getByTestId('project-rename-input');
    const confirm = panel.locator('[data-slot="project-confirm"]');
    const menu = editor.getByTestId('project-menu');
    const crumbRoot = panel.locator('[data-crumb-path=""]');
    await panel.getByRole('button', { name: 'Refresh' }).click();
    const fnList = () => editor.evaluate(() => window.__renderRiffTest!.functions!.list());

    // ---- the open scene gets an SDF object using the map (Place in Scene: one undo step) ----
    await contents.locator('[data-item-folder="sdf"]').dblclick();
    const mapItem = contents.locator('[data-file-path="sdf/pb06-map.glsl"]');
    await mapItem.click({ button: 'right' });
    await menu.getByTestId('project-menu-place').click();
    await expect
      .poll(
        async () =>
          (await state(editor)).scene.entities.filter(
            (e) => roleTypeOf(e) === 'sdf' && roleDataOf(e)['map'] === 'pb06-map.glsl',
          ).length,
      )
      .toBe(1);
    const depth0 = (await state(editor)).undoDepth ?? 0;
    // PB07: code applied to the engine and never saved (Cmd+Enter without Cmd+S)
    const APPLIED = `${MAP}// pb07-applied-unsaved\n`;
    expect(
      (
        await editor.evaluate(([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!), [
          'sdf.pb06-map',
          APPLIED,
        ] as const)
      ).status,
    ).toBe('applied');
    const lastGood = lastGoodFileOf(userData, root);
    const lastGoodSources = () =>
      existsSync(lastGood)
        ? (JSON.parse(readFileSync(lastGood, 'utf8')) as { sources: Record<string, string> })
            .sources
        : {};
    await expect.poll(() => lastGoodSources()['sdf.pb06-map'], { timeout: 15_000 }).toBe(APPLIED);
    // the SDF pass draws it (stage 3 view on)
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.sdf())).maps)
      .toEqual(['pb06-map.glsl']);

    // ---- a name the reference could not load is refused inline: nothing moves ----
    await mapItem.focus();
    await editor.keyboard.press('F2');
    await input.fill('pb06 renamed.glsl');
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(opError).toContainText(/SDF map|could not be loaded|must be/);
    expect(existsSync(join(root, 'sdf', 'pb06-map.glsl'))).toBe(true);

    // ---- the Rename: no question (the references are rewritten, not at risk) ----
    await input.fill('pb06-renamed.glsl');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(status).toContainText(
      'Renamed sdf/pb06-map.glsl to sdf/pb06-renamed.glsl: 2 references updated',
    );
    await expect(opError).toHaveCount(0);
    expect(existsSync(join(root, 'sdf', 'pb06-renamed.glsl'))).toBe(true);
    expect(existsSync(join(root, 'sdf', 'pb06-map.glsl'))).toBe(false);

    // the saved second scene points to the new name (written by main)
    expect(
      mapOfScene(readFileSync(join(root, 'scenes', 'pb06-second.scene.json'), 'utf8')),
    ).toEqual(['pb06-renamed.glsl']);
    // the open scene: in memory but NOT an undo step (PB07, Q131), then written by the autosave
    const open = (await state(editor)).scene.entities.find((e) => roleTypeOf(e) === 'sdf')!;
    expect(roleDataOf(open)['map']).toBe('pb06-renamed.glsl');
    expect((await state(editor)).undoDepth).toBe(depth0);
    await expect
      .poll(() => mapOfScene(readFileSync(join(root, 'scenes', 'main.scene.json'), 'utf8')), {
        timeout: 15_000,
      })
      .toContain('pb06-renamed.glsl');

    // the object keeps the user's code under the new name: its function (same place, new id)
    // loads the renamed file; nothing is created again under the old name
    await expect
      .poll(async () => (await fnList()).map((f) => f.id).filter((id) => id.startsWith('sdf.')))
      .toEqual(['sdf.pb06-renamed']);
    await editor.evaluate(() => window.__renderRiffTest!.functions!.select('sdf.pb06-renamed'));
    await expect
      .poll(() =>
        editor.evaluate(() => window.__renderRiffTest!.functions!.text('sdf.pb06-renamed')),
      )
      .toContain('pb06-user-code');
    expect(
      await editor.evaluate(() =>
        window.__renderRiffTest!.functions!.diagnostics('sdf.pb06-renamed'),
      ),
    ).toEqual([]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.sdf())).maps)
      .toEqual(['pb06-renamed.glsl']);
    await editor.waitForTimeout(1500); // a fallback re-creation of the old name would show by now
    expect(existsSync(join(root, 'sdf', 'pb06-map.glsl'))).toBe(false);

    // PB07: the engine keeps the code it APPLIED (never saved) under the new name; the old slot's
    // code is gone (last-good is keyed by function id)
    await expect
      .poll(() => lastGoodSources()['sdf.pb06-renamed'], { timeout: 15_000 })
      .toBe(APPLIED);
    expect(lastGoodSources()['sdf.pb06-map']).toBeUndefined();
    // PB07 (Q131): Undo after the rename keeps the new reference. An edit made AFTER the rename
    // is undone; the reference rewrite is not in the history.
    await editor.evaluate(
      (id) =>
        window.__renderRiffTest!.scene!.apply!([
          { op: 'set', id, path: ['transform', 't', 0], value: 3 },
        ]),
      open.id,
    );
    expect((await state(editor)).undoDepth).toBe(depth0 + 1);
    await undo(editor);
    const afterUndo = (await state(editor)).scene.entities.find((e) => e.id === open.id)!;
    expect(afterUndo.transform.t[0]).toBe(0);
    expect(roleDataOf(afterUndo)['map']).toBe('pb06-renamed.glsl');
    expect((await state(editor)).undoDepth).toBe(depth0);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.sdf())).maps)
      .toEqual(['pb06-renamed.glsl']);
    expect(existsSync(join(root, 'sdf', 'pb06-map.glsl'))).toBe(false);

    // ---- a module file with its Code tab open: the tab follows the new name, Save writes it ----
    // (G2a-2: the sample effect's custom module file; its function id comes from the file name)
    const OLD = 'vfxModule.pointcloudUpdate';
    const NEW = 'vfxModule.step';
    await expect.poll(async () => (await fnList()).map((f) => f.id)).toContain(OLD);
    await editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), OLD);
    await expect
      .poll(() => editor.evaluate((id) => window.__renderRiffTest!.functions!.text(id), OLD))
      .not.toBeNull();
    await crumbRoot.click();
    await contents.locator('[data-item-folder="vfx"]').dblclick();
    const lane = contents.locator('[data-file-path="vfx/pointcloudUpdate.glsl"]');
    await expect(lane).toBeVisible();
    await lane.focus();
    await editor.keyboard.press('F2');
    await input.fill('step.glsl');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(status).toContainText('Renamed vfx/pointcloudUpdate.glsl to vfx/step.glsl');
    expect(existsSync(join(root, 'vfx', 'step.glsl'))).toBe(true);
    // the effect file naming it follows (main rewrote it)
    expect(readFileSync(join(root, 'vfx', 'pointcloud.vfx.json'), 'utf8')).toContain(
      '"module": "step.glsl"',
    );
    await expect
      .poll(async () => (await fnList()).find((f) => f.id === NEW)?.file)
      .toBe('step.glsl');
    expect((await fnList()).map((f) => f.id)).not.toContain(OLD);
    await expect(editor.locator(`[data-function-id="${NEW}"]`).first()).toHaveAttribute(
      'data-tip',
      /vfx\/step\.glsl/,
    );
    // Save writes the NEW file: no refusal, nothing written back under the old name
    const marker = '// pb06-saved-under-the-new-name\n';
    await editor.locator('.cm-content').click();
    await editor.keyboard.press('Meta+a');
    await editor.keyboard.insertText(
      marker + (await editor.evaluate((id) => window.__renderRiffTest!.functions!.text(id)!, NEW)),
    );
    await editor.keyboard.press('Meta+s');
    await expect(editor.locator('[data-slot="notice"]')).toHaveText('Saved');
    await expect
      .poll(() => readFileSync(join(root, 'vfx', 'step.glsl'), 'utf8'))
      .toContain('pb06-saved-under-the-new-name');
    expect(existsSync(join(root, 'vfx', 'pointcloudUpdate.glsl'))).toBe(false);

    // ---- DA1: an effect file: the open scene's lane runs it under the new name ----
    // (not the point cloud's: the text saved above is no valid module)
    const laneEffect = () =>
      page.evaluate(() =>
        window.__renderRiffVfx?.lanes().includes('voxels')
          ? window.__renderRiffVfx.effect('voxels').id
          : null,
      );
    await expect.poll(laneEffect, { timeout: 30_000 }).toBe('voxels');
    await contents.locator('[data-file-path="vfx/voxels.vfx.json"]').focus();
    await editor.keyboard.press('F2');
    await input.fill('boxes.vfx.json');
    await input.press('Enter');
    await expect(status).toContainText('Renamed vfx/voxels.vfx.json to vfx/boxes.vfx.json');
    await expect.poll(laneEffect, { timeout: 30_000 }).toBe('boxes');
    const main = () => readFileSync(join(root, 'scenes', 'main.scene.json'), 'utf8');
    await expect.poll(main).toContain('"lane": "boxes"');
    expect(main()).not.toContain('"lane": "voxels"');
    await editor.waitForTimeout(1500); // the built-in copied again under the old name would show by now
    expect(existsSync(join(root, 'vfx', 'voxels.vfx.json'))).toBe(false);
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('M4U: Rename of an image: the materials follow, and undo after it still works', async () => {
  test.setTimeout(180_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-m4u-rename-')));
  for (const dir of ['materials', 'textures']) mkdirSync(join(root, dir), { recursive: true });
  const file = (id: string) => join(root, 'materials', `${id}.material.json`);
  for (const id of ['one', 'two'])
    writeFileSync(
      file(id),
      JSON.stringify({ version: 1, id, textures: { color: 'wood.png', normal: 'other.png' } }),
    );
  writeFileSync(join(root, 'textures', 'wood.png'), flatPng([255, 0, 0]));
  writeFileSync(join(root, 'textures', 'other.png'), flatPng([128, 128, 255]));
  const { app, client, dir } = await launchApiApp({ sketchRoot: root });
  try {
    const { editor } = app.hook;
    const textures = (id: string) =>
      (JSON.parse(readFileSync(file(id), 'utf8')) as { textures?: unknown }).textures;
    // a step whose undo brings the old name back
    await client.result('material.apply', {
      name: 'one',
      ops: [{ op: 'remove', path: ['textures', 'color'] }],
      label: 'No colour image',
    });
    expect(textures('one')).toEqual({ normal: 'other.png' });
    await toLayout(editor, 'production');
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await panel.locator('[data-item-folder="textures"]').dblclick();
    await panel.locator('[data-file-path="textures/wood.png"]').focus();
    await editor.keyboard.press('F2');
    const input = panel.getByTestId('project-rename-input');
    await input.fill('oak.png');
    await input.press('Enter');
    await expect(panel.locator('[data-slot="project-op-status"]')).toContainText(
      'Renamed textures/wood.png to textures/oak.png',
    );
    expect(textures('two')).toEqual({ color: 'oak.png', normal: 'other.png' });
    // one step, and it is not the rename
    const got = () => client.result('material.get', { name: 'one' });
    await expect.poll(got).toMatchObject({ canUndo: true, undoLabel: 'No colour image' });
    await client.result('material.undo', { name: 'one' });
    expect(textures('one')).toEqual({ color: 'oak.png', normal: 'other.png' });
    expect(await got()).toMatchObject({ canUndo: false });

    // Delete says which materials use it
    await panel.locator('[data-file-path="textures/oak.png"]').click({ button: 'right' });
    await editor.getByTestId('project-menu').getByTestId('project-menu-delete').click();
    const question = panel.locator('[data-slot="project-confirm"]');
    await expect(question).toContainText('material "one"');
    await expect(question).toContainText('material "two"');
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
