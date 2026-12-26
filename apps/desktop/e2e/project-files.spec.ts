// PB02 (decision 0016 Q124): the Project panel's file operations through its context menu, real
// mouse / keyboard input against the built app: New Folder, New Shader (from the template), inline
// Rename (F2, refused names shown inline, a lane file asks first and is not renamed on Cancel;
// PB06: scene references are rewritten with the rename, no question), the open scene refused, Delete (to the "trash": in e2e builds main moves the item into
// a temp folder and records it in `globalThis.__renderRiffTrashed`, never the user's trash), Copy
// Path (recorded in `__renderRiffClipboard`), Reveal (`__renderRiffRevealed`), Shift+F10. Works in
// its own `pb02` folder of the shared app's temp project; the folder and the panel are put back.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { defaultScene, serializeSceneFile, type Entity, type Scene } from '@render-riff/scene';
import { expect, test, type Hook } from './fixtures';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
async function toLayout(p: Page, name: 'show' | 'production') {
  if ((await uiLayout(p)) !== name) await p.keyboard.press('F5');
  await expect.poll(() => uiLayout(p)).toBe(name);
}

type Recorded = {
  __renderRiffTrashed?: { from: string; to: string }[];
  __renderRiffClipboard?: string[];
  __renderRiffRevealed?: string[];
};
const recorded = (hook: Hook) =>
  hook.app.evaluate(() => {
    const g = globalThis as Recorded;
    return {
      trashed: g.__renderRiffTrashed ?? [],
      clipboard: g.__renderRiffClipboard ?? [],
      revealed: g.__renderRiffRevealed ?? [],
    };
  });

test.afterEach(async ({ hook }) => {
  await toLayout(hook.editor, 'show');
});

test('Project panel context menu: New Folder / New Shader / Rename / Delete / Copy Path / Reveal', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  const root = hook.sketchRoot;
  const work = join(root, 'pb02');
  // PB07: a function-file rename writes project.json (the function file map); the shared sample
  // project's file is put back at the end (project-folder.spec.ts expects it untouched)
  const projectJson = readFileSync(join(root, 'project.json'), 'utf8');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  writeFileSync(join(work, 'notes.txt'), 'x');
  await toLayout(editor, 'production');
  await editor.locator('.dv-tab', { hasText: 'Project' }).click();
  const panel = editor.locator('[data-slot="project-panel"]');
  await expect(panel).toBeVisible();
  const toggle = panel.getByTestId('project-folders-toggle');
  const treeWas = (await toggle.getAttribute('aria-expanded')) === 'true';
  const contents = panel.locator('[data-slot="project-contents"]');
  const tree = panel.locator('[data-slot="project-folders"]');
  const menu = editor.getByTestId('project-menu');
  const input = panel.getByTestId('project-rename-input');
  const item = (path: string) => contents.locator(`[data-item-path="${path}"]`);
  const sdfFile = join(root, 'sdf', 'pf01-only-b.glsl');
  const sdfRenamed = join(root, 'sdf', 'pf01-renamed.glsl');
  const otherScene = join(root, 'scenes', 'pf01-b.scene.json');
  const blob: Entity = testEntity({
    id: 'pf01-blob',
    name: 'PF01 Blob',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'sdf',
    data: { map: 'pf01-only-b.glsl', size: [1, 1, 1], color: [1, 1, 1] },
    components: [],
  });
  const otherSceneDoc: Scene = { ...defaultScene(), entities: [blob] };
  let sdfDirMade = false;
  try {
    await panel.getByRole('button', { name: 'Refresh' }).click();
    if (!treeWas) await toggle.click();
    await expect(tree.locator('[data-tree-path="pb02"]')).toBeVisible();

    // New Folder on a tree folder: created inside it under a free name, selected, put into rename
    await tree.locator('[data-tree-path="pb02"]').click({ button: 'right' });
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('project-menu-new-folder')).toBeFocused();
    await menu.getByTestId('project-menu-new-folder').click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('new-folder');
    expect(existsSync(join(work, 'new-folder'))).toBe(true);
    await expect(contents).toHaveAttribute('data-folder', 'pb02');
    await input.fill('shots');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(item('pb02/shots')).toHaveAttribute('aria-selected', 'true');
    await expect(item('pb02/shots')).toBeFocused();
    expect(existsSync(join(work, 'shots'))).toBe(true);
    expect(existsSync(join(work, 'new-folder'))).toBe(false);

    // New Shader on the empty contents area: the shader template; Escape keeps the default name
    const box = (await contents.boundingBox())!;
    await contents.click({ button: 'right', position: { x: box.width - 8, y: box.height - 8 } });
    await menu.getByTestId('project-menu-new-shader').click();
    await expect(input).toHaveValue('new-shader.glsl');
    await input.press('Escape');
    await expect(item('pb02/new-shader.glsl')).toHaveAttribute('aria-selected', 'true');
    expect(readFileSync(join(work, 'new-shader.glsl'), 'utf8')).toContain('map(');

    // F2 = Rename; a bad name and an existing name are refused with the reason, inline
    await item('pb02/new-shader.glsl').focus();
    await editor.keyboard.press('F2');
    await expect(input).toBeFocused();
    await input.fill('a/b.glsl');
    await input.press('Enter');
    await expect(panel.locator('[data-slot="project-op-error"]')).toContainText('/');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.fill('shots');
    await input.press('Enter');
    await expect(panel.locator('[data-slot="project-op-error"]')).toContainText('already exists');
    await input.fill('blob.glsl');
    await input.press('Enter');
    await expect(item('pb02/blob.glsl')).toHaveAttribute('aria-selected', 'true');
    await expect(panel.locator('[data-slot="project-op-error"]')).toHaveCount(0);
    expect(existsSync(join(work, 'blob.glsl'))).toBe(true);

    // Copy Path (project-relative) and Copy Absolute Path, Reveal: through main (recorded)
    await item('pb02/blob.glsl').click({ button: 'right' });
    await expect(menu).toBeVisible();
    // the menu opens over the edges of the panels: none of them (dockview's sashes) lies on it, or a
    // click there would grab the edge instead of the item
    const edges = await menu.evaluate((el) => {
      const m = el.getBoundingClientRect();
      return [...document.querySelectorAll('.dv-sash.dv-enabled')].flatMap((sash) => {
        const r = sash.getBoundingClientRect();
        const [x0, x1] = [Math.max(m.left, r.left), Math.min(m.right, r.right)];
        const [y0, y1] = [Math.max(m.top, r.top), Math.min(m.bottom, r.bottom)];
        if (x1 - x0 < 1 || y1 - y0 < 1) return [];
        return [el.contains(document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2))];
      });
    });
    expect(edges.length, 'the menu crosses an edge').toBeGreaterThan(0);
    expect(edges).not.toContain(false);
    await menu.getByTestId('project-menu-copy-path').click();
    await expect(menu).toHaveCount(0);
    await expect(panel.locator('[data-slot="project-op-status"]')).toContainText('pb02/blob.glsl');
    await item('pb02/blob.glsl').click({ button: 'right' });
    await menu.getByTestId('project-menu-copy-absolute-path').click();
    await item('pb02/blob.glsl').click({ button: 'right' });
    await menu.getByTestId('project-menu-reveal').click();
    await expect
      .poll(async () => (await recorded(hook)).revealed.at(-1))
      .toBe(join(work, 'blob.glsl'));
    expect((await recorded(hook)).clipboard.slice(-2)).toEqual([
      'pb02/blob.glsl',
      join(work, 'blob.glsl'),
    ]);

    // keyboard: Shift+F10 opens the menu on the focused item; Escape closes it and returns focus
    await item('pb02/blob.glsl').focus();
    await editor.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-menu-for', 'pb02/blob.glsl');
    await editor.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(item('pb02/blob.glsl')).toBeFocused();

    // Delete: a lone unused file goes straight to the trash; a folder asks first
    await item('pb02/blob.glsl').click({ button: 'right' });
    await menu.getByTestId('project-menu-delete').click();
    await expect(item('pb02/blob.glsl')).toHaveCount(0);
    expect(existsSync(join(work, 'blob.glsl'))).toBe(false);
    const trashed = (await recorded(hook)).trashed.at(-1)!;
    expect(trashed.from).toBe(join(work, 'blob.glsl'));
    expect(existsSync(trashed.to)).toBe(true); // moved, not unlinked
    await item('pb02/shots').click({ button: 'right' });
    await menu.getByTestId('project-menu-delete').click();
    const confirm = panel.locator('[data-slot="project-confirm"]');
    await expect(confirm).toContainText('pb02/shots and everything in it');
    await expect(panel.getByTestId('project-confirm-ok')).toBeFocused();
    await panel.getByTestId('project-confirm-ok').click();
    await expect(item('pb02/shots')).toHaveCount(0);
    expect(existsSync(join(work, 'shots'))).toBe(false);

    // the open scene: Rename / Delete disabled with the reason (Reveal still applies)
    await tree.locator('[data-tree-path="scenes"]').click();
    await item('scenes/main.scene.json').click({ button: 'right' });
    await expect(menu.getByTestId('project-menu-rename')).toBeDisabled();
    await expect(menu.getByTestId('project-menu-rename')).toHaveAttribute(
      'data-tip',
      /scene open in the editor/,
    );
    await expect(menu.getByTestId('project-menu-delete')).toBeDisabled();
    await expect(menu.getByTestId('project-menu-reveal')).toBeEnabled();
    await editor.keyboard.press('Escape');

    // a file an editable function uses: G2a-2: the sample effect's custom module file. Rename
    // asks nothing; the effect file that names it follows (main rewrites vfx/pointcloud.vfx.json);
    // rename it back so the shared app is left as it was.
    const effectFile = join(root, 'vfx', 'pointcloud.vfx.json');
    const effectText = readFileSync(effectFile, 'utf8');
    const names = () => readFileSync(effectFile, 'utf8');
    await tree.locator('[data-tree-path="vfx"]').click();
    await item('vfx/pointcloudUpdate.glsl').focus();
    await editor.keyboard.press('F2');
    await input.fill('renamed.glsl');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(panel.locator('[data-slot="project-op-status"]')).toContainText(
      'Renamed vfx/pointcloudUpdate.glsl to vfx/renamed.glsl',
    );
    expect(existsSync(join(root, 'vfx', 'pointcloudUpdate.glsl'))).toBe(false);
    expect(existsSync(join(root, 'vfx', 'renamed.glsl'))).toBe(true);
    expect(names()).toContain('"module": "renamed.glsl"');
    expect(names()).not.toContain('pointcloudUpdate.glsl');
    await item('vfx/renamed.glsl').focus();
    await editor.keyboard.press('F2');
    await input.fill('pointcloudUpdate.glsl');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    expect(existsSync(join(root, 'vfx', 'pointcloudUpdate.glsl'))).toBe(true);
    expect(existsSync(join(root, 'vfx', 'renamed.glsl'))).toBe(false);
    expect(names()).toContain('"module": "pointcloudUpdate.glsl"');
    writeFileSync(effectFile, effectText); // the rewrite's formatting may differ from the sample's

    // PB06 (was PF01 spec F1): a file only a saved scene that is NOT open uses is renamed without
    // a question, and that scene (a file on disk, written by main) follows the new name
    sdfDirMade = !existsSync(join(root, 'sdf'));
    mkdirSync(join(root, 'sdf'), { recursive: true });
    writeFileSync(sdfFile, 'float map(vec3 p) { return length(p) - 1.0; }\n');
    writeFileSync(otherScene, serializeSceneFile(otherSceneDoc));
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await tree.locator('[data-tree-path="sdf"]').click();
    await item('sdf/pf01-only-b.glsl').focus();
    await editor.keyboard.press('F2');
    await input.fill('pf01-renamed.glsl');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(panel.locator('[data-slot="project-op-status"]')).toContainText(
      '1 reference updated (scene pf01-b)',
    );
    expect(existsSync(sdfFile)).toBe(false);
    expect(existsSync(sdfRenamed)).toBe(true);
    expect(readFileSync(otherScene, 'utf8')).toContain('pf01-renamed.glsl');
    expect(readFileSync(otherScene, 'utf8')).not.toContain('pf01-only-b.glsl');
  } finally {
    rmSync(sdfFile, { force: true });
    rmSync(sdfRenamed, { force: true });
    rmSync(otherScene, { force: true });
    if (sdfDirMade) rmSync(join(root, 'sdf'), { recursive: true, force: true });
    writeFileSync(join(root, 'project.json'), projectJson);
    if ((await menu.count()) > 0) await editor.keyboard.press('Escape');
    if ((await input.count()) > 0) await input.press('Escape');
    rmSync(work, { recursive: true, force: true });
    await panel.locator('[data-crumb-path=""]').click();
    if (((await toggle.getAttribute('aria-expanded')) === 'true') !== treeWas) await toggle.click();
    await panel.getByRole('button', { name: 'Refresh' }).click();
  }
});
