// PB06 (decision 0016 Q124 rewrite): a Rename in the Project panel rewrites the references to the
// renamed file, real mouse / keyboard input against the built app, in its own temp project.
// - an SDF map used by the open scene AND by a second saved scene: both point to the new name (the
//   open one as one undoable edit, saved by the autosave; the other by main), the object keeps
//   the user's code under the new name (its Code tab shows it, nothing is re-created under the
//   old name), Undo puts the open scene's reference back;
// - a lane file with its Code tab open: the tab shows the new name and Save writes the new file
//   (no refused Save, no re-created old file);
// - a rename a reference could not load (a space in a map name) is refused inline, nothing moves;
// - a scene file that cannot be switched over is named in the panel (the partial-failure path is
//   covered in vitest: main/project-files-rename.test.ts).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { defaultScene, serializeSceneFile, type Entity, type Scene } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { expect, launchApp, test, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const MAP = `// pb06-user-code\nfloat map(vec3 p) {\n    return length(p) - 0.5;\n}\n`;
const state = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.state()!);
const undo = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
const mapOfScene = (text: string) =>
  (JSON.parse(text) as { scene: Scene }).scene.entities.map(
    (e) => (e.actor.data as { map?: string }).map,
  );

test('Rename rewrites references: an SDF map in the open and a second saved scene (Undo restores the open one), a lane file with its Code tab open', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pb06-'));
  const root = seedSketchRoot(join(tmp, 'show'));
  mkdirSync(join(root, 'sdf'), { recursive: true });
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'pb06-map.glsl'), MAP);
  const blob: Entity = {
    id: 'pb06-blob',
    name: 'PB06 Blob',
    parent: null,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    actor: { type: 'sdf', data: { map: 'pb06-map.glsl', size: [1, 1, 1], color: [1, 1, 1] } },
    components: {},
  };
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
            (e) => e.actor.type === 'sdf' && e.actor.data['map'] === 'pb06-map.glsl',
          ).length,
      )
      .toBe(1);
    const depth0 = (await state(editor)).undoDepth ?? 0;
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
    // the open scene: in memory as ONE undo step, then written by the autosave
    const open = (await state(editor)).scene.entities.find((e) => e.actor.type === 'sdf')!;
    expect(open.actor.data['map']).toBe('pb06-renamed.glsl');
    expect((await state(editor)).undoDepth).toBe(depth0 + 1);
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

    // Undo puts the open scene's reference back (one step; the file stays renamed)
    await undo(editor);
    expect(
      (await state(editor)).scene.entities.find((e) => e.id === open.id)!.actor.data['map'],
    ).toBe('pb06-map.glsl');
    expect((await state(editor)).undoDepth).toBe(depth0);

    // ---- a lane file with its Code tab open: the tab follows the new name, Save writes it ----
    await editor.evaluate(() =>
      window.__renderRiffTest!.functions!.select('vfx.pointcloud.update'),
    );
    await expect
      .poll(() =>
        editor.evaluate(() => window.__renderRiffTest!.functions!.text('vfx.pointcloud.update')),
      )
      .not.toBeNull();
    await crumbRoot.click();
    await contents.locator('[data-item-folder="vfx-pointcloud"]').dblclick();
    const lane = contents.locator('[data-file-path="vfx-pointcloud/update.glsl"]');
    await expect(lane).toBeVisible();
    await lane.focus();
    await editor.keyboard.press('F2');
    await input.fill('step.glsl');
    await input.press('Enter');
    // the one honest question: a fixed function follows for this session only
    await expect(confirm).toContainText('follows the new name in this session only');
    await panel.getByTestId('project-confirm-ok').click();
    await expect(input).toHaveCount(0);
    await expect(status).toContainText(
      'Renamed vfx-pointcloud/update.glsl to vfx-pointcloud/step.glsl',
    );
    expect(existsSync(join(root, 'vfx-pointcloud', 'step.glsl'))).toBe(true);
    await expect
      .poll(async () => (await fnList()).find((f) => f.id === 'vfx.pointcloud.update')?.file)
      .toBe('step.glsl');
    await expect(
      editor.locator('[data-function-id="vfx.pointcloud.update"]').first(),
    ).toHaveAttribute('title', /vfx-pointcloud\/step\.glsl/);
    // Save writes the NEW file: no refusal, nothing written back under the old name
    const marker = '// pb06-saved-under-the-new-name\n';
    await editor.locator('.cm-content').click();
    await editor.keyboard.press('Meta+a');
    await editor.keyboard.insertText(
      marker +
        (await editor.evaluate(() =>
          window.__renderRiffTest!.functions!.text('vfx.pointcloud.update')!,
        )),
    );
    await editor.keyboard.press('Meta+s');
    await expect(editor.locator('[data-slot="notice"]')).toHaveText('Saved');
    await expect
      .poll(() => readFileSync(join(root, 'vfx-pointcloud', 'step.glsl'), 'utf8'))
      .toContain('pb06-saved-under-the-new-name');
    expect(existsSync(join(root, 'vfx-pointcloud', 'update.glsl'))).toBe(false);
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
