// M4R: the material files in the editor, over the real windows and folder watch. A rename in the
// Project panel: an edit can still be undone and redone, a live value that is not saved stays, and
// remote.json names the new params. New Material of the Material select: the file goes to both
// selected meshes, one undo takes it off both. The order of the rename's steps, broken files and
// refused names are in the unit tests (api/output/doc-call.test.ts, host/material-live.test.ts,
// main/project-files-rename.test.ts, inspector/MeshRows.material.test.tsx).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SceneGetResult } from '../src/shared/api/methods-document';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp, type ApiClient } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, expectSelected, openInspector, toLayout } from './ui';

async function withApp(
  body: (a: Awaited<ReturnType<typeof launchApiApp>> & { root: string }) => Promise<void>,
  prepare: (root: string) => void = () => {},
): Promise<void> {
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4r-sketch-')));
  prepare(root);
  const a = await launchApiApp({ sketchRoot: root });
  try {
    const { editor, page } = a.app.hook;
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffTest!.scene?.state()?.source), {
        timeout: 30_000,
      })
      .toBe('editor');
    await toLayout(editor, 'production');
    await openInspector(editor);
    await body({ ...a, root });
  } finally {
    a.client.socket.destroy();
    await a.app.close();
    rmSync(a.dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

const addCubes = (client: ApiClient, cubes: Record<string, string | undefined>) =>
  client.result('scene.apply', {
    ops: [
      {
        op: 'add',
        entities: Object.entries(cubes).map(([id, material], i) =>
          testEntity({
            ...{ id, name: id, transform: { t: [i, 1, 0], r: rot(), s: [1, 1, 1] } },
            ...{ role: 'mesh', sub: 'cube', data: material === undefined ? {} : { material } },
          }),
        ),
      },
    ],
  });

test('M4R: a renamed material keeps its undo, its live value and its control in remote.json', async () => {
  test.setTimeout(240_000);
  const layout = (id: string) => ({
    kind: 'render-riff.remote',
    version: 1,
    pages: [{ name: 'P', controls: [{ type: 'fader', param: `material.${id}.metallic` }] }],
    presets: [{ name: 'S', values: { [`material.${id}.roughness`]: 0.5 } }],
  });
  await withApp(
    async ({ app, client, root }) => {
      const { editor } = app.hook;
      const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8')) as unknown;
      await client.result('material.create', { name: 'wash', values: { roughness: 0.4 } });
      await addCubes(client, { left: 'wash' });
      const live = async (id: string) =>
        (await client.result<ParamsListResult>('params.list')).params.find((p) => p.id === id)
          ?.value;
      await expect.poll(() => live('material.wash.roughness'), { timeout: 30_000 }).toBe(0.4);
      await client.result('material.apply', {
        name: 'wash',
        ops: [{ op: 'set', path: ['values', 'roughness'], value: 0.7 }],
      });
      await client.result('params.set', { id: 'material.wash.metallic', value: 0.25 });

      await activateTab(editor, 'Project');
      const panel = editor.locator('[data-slot="project-panel"]');
      await panel.getByRole('button', { name: 'Refresh' }).click();
      await panel.locator('[data-item-folder="materials"]').dblclick();
      await panel.locator('[data-file-path="materials/wash.material.json"]').click();
      await expect(editor.getByTestId('material-file')).toHaveText('wash.material.json');
      await editor.keyboard.press('F2');
      const input = panel.getByTestId('project-rename-input');
      await input.fill('veil.material.json');
      await input.press('Enter');
      await expect(panel.locator('[data-slot="project-op-status"]')).toContainText('remote.json', {
        timeout: 15_000,
      });
      expect(read('remote.json')).toEqual(layout('veil'));

      // the screen goes on with the new file: the live value, then the edit undone and redone
      await expect(editor.getByTestId('material-file')).toHaveText('veil.material.json');
      await expect(editor.getByTestId('material-metallic')).toHaveAttribute(
        'aria-valuenow',
        '0.25',
      );
      expect(await live('material.veil.metallic')).toBe(0.25);
      expect(await live('material.wash.metallic')).toBeUndefined();
      const file = { version: 1, id: 'veil' };
      expect(read('materials/veil.material.json')).toEqual({ ...file, values: { roughness: 0.7 } });
      for (const [method, roughness] of [
        ['material.undo', 0.4],
        ['material.redo', 0.7],
      ] as const) {
        await client.result(method, { name: 'veil' });
        expect(read('materials/veil.material.json')).toEqual({ ...file, values: { roughness } });
        await expect(editor.getByTestId('material-roughness')).toHaveAttribute(
          'aria-valuenow',
          String(roughness),
        );
      }
      expect(await live('material.veil.metallic')).toBe(0.25);
    },
    (root) => writeFileSync(join(root, 'remote.json'), JSON.stringify(layout('wash'))),
  );
});

test('M4R: New Material of the Inspector goes to both selected meshes, one undo takes it off', async () => {
  test.setTimeout(240_000);
  await withApp(async ({ app, client, root }) => {
    const { editor } = app.hook;
    await client.result('material.create', { name: 'wash' });
    await addCubes(client, { left: 'wash', right: undefined });
    const materials = async () =>
      JSON.stringify(
        (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene,
      ).match(/"material":"[^"]*"/g);
    await activateTab(editor, 'Hierarchy');
    await expect(editor.getByTestId('hierarchy-row-right')).toBeVisible();
    // the Hierarchy selects one row at a time
    await editor.evaluate(() => window.__renderRiffTest!.scene!.select!(['left', 'right']));
    await expectSelected(editor, 'inspector-mesh-material', 'wash');

    // cancelled: as it was
    await chooseOption(editor, 'inspector-mesh-material', '+new');
    const name = editor.getByTestId('inspector-new-material-name');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('new-material');
    await name.press('Escape');
    await expectSelected(editor, 'inspector-mesh-material', 'wash');
    expect(await materials()).toEqual(['"material":"wash"']);

    // the name of a file that is there is refused, another one is not
    await chooseOption(editor, 'inspector-mesh-material', '+new');
    await name.fill('wash');
    await name.press('Enter');
    await expect(editor.getByTestId('inspector-new-material-problem')).toContainText('wash');
    await name.fill('gold');
    await name.press('Enter');
    await expectSelected(editor, 'inspector-mesh-material', 'gold');
    expect(JSON.parse(readFileSync(join(root, 'materials/gold.material.json'), 'utf8'))).toEqual({
      ...{ version: 1, id: 'gold', values: {} },
    });
    await expect.poll(materials).toEqual(['"material":"gold"', '"material":"gold"']);
    await expect(editor.getByTestId('hierarchy-row-right')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await editor.getByTestId('hierarchy-row-left').focus();
    await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(materials).toEqual(['"material":"wash"']);
  });
});
