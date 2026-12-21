// U05 / PJ03 / PB01 / PB04: the Project panel (a Content Browser: folder tree, contents, breadcrumb,
// search, type filter, tiles / list; shader files with error marks, the open scene, project.json,
// LUT items that load through grade.lut, the Recordings virtual folder) and the function tabs above the code
// editor (overflow menu at a narrow width, keyboard, the function-switch keys). Real mouse /
// keyboard input against the built app; layouts, tabs, window size and LUT are put back after.
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { activateTab, chooseOption, clearSelection, openSettings } from './ui';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test, type Hook } from './fixtures';

test.describe.configure({ mode: 'serial' });

const FREE = 'free-particles.acceleration';
// G2a: the sample has no vfx-pointcloud/update.glsl any more; the field's function file stands in
// for a second editable function until G2a-2 makes module files editor functions
const LANE = 'field.fieldUpdate';
const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
const dockTab = (p: Page, title: string) => p.locator('.dv-tab', { hasText: title });
/** Optional: screenshots (U05_SHOT=<dir>). */
const shot = process.env['U05_SHOT'];
const active = (p: Page) => p.evaluate(() => window.__renderRiffTest!.functions!.active());

async function toLayout(p: Page, name: 'show' | 'production') {
  if ((await uiLayout(p)) !== name) await p.keyboard.press('F5');
  await expect.poll(() => uiLayout(p)).toBe(name);
}

/** Editor window content width (main process), set and read back. */
async function setEditorWidth(hook: Hook, width: number | null): Promise<number> {
  return hook.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [cw, ch] = win.getContentSize() as [number, number];
    if (w !== null) win.setContentSize(w, ch);
    return cw;
  }, width);
}

test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'show');
});
test.afterEach(async ({ hook }) => {
  await hook.editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), FREE);
  await toLayout(hook.editor, 'show');
});

type Panel = ReturnType<Page['locator']>;

/** PB01: show the folder tree (hidden by default when the panel is narrow); returns how it was. */
async function showFolders(panel: Panel): Promise<boolean> {
  const toggle = panel.getByTestId('project-folders-toggle');
  const was = (await toggle.getAttribute('aria-expanded')) === 'true';
  if (!was) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('[data-slot="project-folders"]')).toBeVisible();
  return was;
}

/** PB01: put the panel back as found: the tree as it was, the project root, no search / filter, tiles. */
async function resetPanel(panel: Panel, treeWas: boolean): Promise<void> {
  const search = panel.getByTestId('project-search');
  if ((await search.count()) === 0) return;
  if ((await search.inputValue()) !== '') await search.fill('');
  await chooseOption(panel.page(), 'project-type-filter', 'all');
  await panel.locator('[data-crumb-path=""]').click();
  const tiles = panel.getByTestId('project-view-tiles');
  if ((await tiles.getAttribute('aria-pressed')) !== 'true') await tiles.click();
  const toggle = panel.getByTestId('project-folders-toggle');
  if (((await toggle.getAttribute('aria-expanded')) === 'true') !== treeWas) await toggle.click();
}

async function openProjectPanel(editor: Page): Promise<Panel> {
  await toLayout(editor, 'production');
  await dockTab(editor, 'Project').click();
  const panel = editor.locator('[data-slot="project-panel"]');
  await expect(panel).toBeVisible();
  return panel;
}

test('Project panel: folder tree + contents + breadcrumb; double-clicking a shader switches the code editor (a click selects); a compile error is marked', async ({
  hook,
}) => {
  const { editor } = hook;
  const panel = await openProjectPanel(editor);
  const treeWas = await showFolders(panel);
  try {
    // PB01 (0016 Q120): the folder tree lists folders only (the seeded sample project's) under
    // the project root, plus the Recordings virtual folder; the root is the selected folder
    const tree = panel.locator('[data-slot="project-folders"]');
    await expect(tree.locator('[data-tree-path=""]')).toHaveText(/Sample/);
    await expect(tree.locator('[data-tree-path=""]')).toHaveAttribute('aria-current', 'true');
    for (const f of ['default', 'field', 'vfx', 'scenes', '/recordings'])
      await expect(tree.locator(`[data-tree-path="${f}"]`)).toBeVisible();
    await expect(tree.locator('[data-file-path]')).toHaveCount(0);
    // the root's contents: folders and files, each with a type icon and a colour strip
    const contents = panel.locator('[data-slot="project-contents"]');
    await expect(contents).toHaveAttribute('data-folder', '');
    for (const f of ['default', 'field', 'vfx'])
      await expect(contents.locator(`[data-item-folder="${f}"]`)).toBeVisible();
    const projectFile = contents.locator('[data-file-path="project.json"]');
    await expect(projectFile).toContainText('Sample');
    await expect(projectFile.locator('svg[data-icon="other"]')).toHaveCount(1);
    await expect(projectFile.locator('[data-strip]')).toHaveCount(1);

    // a tree folder opens in the contents; the breadcrumb follows and each part is clickable
    await tree.locator('[data-tree-path="scenes"]').click();
    await expect(contents).toHaveAttribute('data-folder', 'scenes');
    const crumbs = panel.locator('[data-slot="project-breadcrumb"]');
    await expect(crumbs).toHaveText(/Sample\s*›\s*scenes/);
    const scene = contents.locator('[data-file-path="scenes/main.scene.json"]');
    await expect(scene).toContainText('open');
    // RV01 (review try-out F6): an item that does nothing says why in its tooltip
    await expect(scene).toHaveAttribute('data-tip', /scene open in the editor/);
    await crumbs.locator('[data-crumb-path=""]').click();
    await expect(contents).toHaveAttribute('data-folder', '');
    // a folder item in the contents opens on a double-click (PB04, UE5); a click only selects it
    // (G2a: the sample's effect folder vfx/ with the pointcloud module file)
    const vfxFolder = contents.locator('[data-item-folder="vfx"]');
    await vfxFolder.click();
    await expect(vfxFolder).toHaveAttribute('aria-selected', 'true');
    await expect(contents).toHaveAttribute('data-folder', '');
    await vfxFolder.dblclick();
    await expect(contents).toHaveAttribute('data-folder', 'vfx');
    await expect(panel.getByRole('option', { name: /pointcloudUpdate\.glsl/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Set list — later' })).toBeDisabled();

    if (shot) await editor.screenshot({ path: join(shot, 'u05-project.png') });
    // a search across the whole project finds the shader files of every folder
    await panel.getByTestId('project-search').fill('.glsl');
    await expect(contents).toHaveAttribute('data-searching', 'true');
    await expect(panel.getByRole('option', { name: /default\/acceleration\.glsl/ })).toBeVisible();
    await expect(panel.getByRole('option', { name: /pointcloudUpdate\.glsl/ })).toBeVisible();
    // PB04: a click selects; the double-click shows the function
    await editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), FREE);
    await expect.poll(() => active(editor)).toBe(FREE);
    await panel.locator(`[data-function-id="${LANE}"]`).click();
    await expect(panel.locator(`[data-function-id="${LANE}"]`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await active(editor)).toBe(FREE);
    await panel.locator(`[data-function-id="${LANE}"]`).dblclick();
    await expect.poll(() => active(editor)).toBe(LANE);
    await expect(editor.locator('.cm-content')).toContainText('float fieldUpdate(', {
      timeout: 10_000,
    });
    await expect(panel.locator(`[data-function-id="${LANE}"]`)).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(panel.locator(`[data-function-id="${LANE}"]`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // the tab strip follows
    await expect(
      editor
        .getByRole('tablist', { name: 'Editable functions' })
        .getByRole('tab', { selected: true }),
    ).toHaveAttribute('data-function-id', LANE);
    await panel.locator(`[data-function-id="${FREE}"]`).dblclick();
    await expect.poll(() => active(editor)).toBe(FREE);

    // keyboard: Home / arrows move the selection inside the contents, Enter = the click action
    await panel.getByTestId('project-view-list').click();
    const options = contents.getByRole('option');
    const first = options.first();
    const second = options.nth(1);
    await panel.locator(`[data-function-id="${FREE}"]`).focus();
    await editor.keyboard.press('End');
    await expect(options.last()).toHaveAttribute('aria-selected', 'true');
    await expect(options.last()).toBeFocused();
    await editor.keyboard.press('Home');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await editor.keyboard.press('ArrowDown');
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await expect(second).toBeFocused();
    await expect(first).toHaveAttribute('aria-selected', 'false');
    await editor.keyboard.press('ArrowUp');
    await expect(first).toBeFocused();
    const firstFn = await first.getAttribute('data-function-id');
    expect(firstFn).toBeTruthy(); // ".glsl" sorted by name: an editable shader comes first
    await panel.locator(`[data-function-id="${LANE}"]`).dblclick();
    await expect.poll(() => active(editor)).toBe(LANE);
    await first.focus();
    await editor.keyboard.press('Enter');
    await expect.poll(() => active(editor)).toBe(firstFn);
    await panel.locator(`[data-function-id="${FREE}"]`).dblclick();
    await expect.poll(() => active(editor)).toBe(FREE);

    // a failed apply marks the file (and its tab); a good apply clears the mark
    const free = panel.locator(`[data-function-id="${FREE}"]`);
    await expect(free).not.toHaveAttribute('data-error', 'true');
    const r = await editor.evaluate(
      ([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!),
      [FREE, UNDEFINED_VAR_GLSL] as const,
    );
    expect(r.diagnostics).toBeGreaterThan(0);
    await expect(free).toHaveAttribute('data-error', 'true');
    await expect(free).toHaveAccessibleName(/compile error/);
    await expect(editor.locator(`[role="tab"][data-function-id="${FREE}"]`)).toHaveAttribute(
      'data-error',
      'true',
    );
    const ok = await editor.evaluate(
      ([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!),
      [FREE, BASE_GLSL] as const,
    );
    expect(ok.status).toBe('applied');
    await expect(free).not.toHaveAttribute('data-error', 'true');
  } finally {
    await resetPanel(panel, treeWas);
  }
});

test('Project panel: tree folders collapse, the view and the collapsed state are saved; search + type filter', async ({
  hook,
}) => {
  const { editor } = hook;
  const nest = join(hook.sketchRoot, 'pb01-nest');
  mkdirSync(join(nest, 'inner'), { recursive: true });
  writeFileSync(join(nest, 'inner', 'pb01-look.cube'), 'LUT_3D_SIZE 2\n');
  const panel = await openProjectPanel(editor);
  await panel.getByRole('button', { name: 'Refresh' }).click();
  const treeWas = await showFolders(panel);
  const tree = panel.locator('[data-slot="project-folders"]');
  const folder = tree.locator('[data-folder-path="pb01-nest"]');
  const inner = tree.locator('[data-tree-path="pb01-nest/inner"]');
  try {
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expect(inner).toBeVisible();
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(inner).toHaveCount(0);
    // the state is saved (read back when the panel is next created)
    const saved = await editor.evaluate(() =>
      localStorage.getItem('render-riff.project-panel.collapsed'),
    );
    expect(JSON.parse(saved ?? '[]')).toContain('pb01-nest');
    await folder.click();
    await expect(inner).toBeVisible();

    // search: by name across the project; each result shows its folder
    const contents = panel.locator('[data-slot="project-contents"]');
    await panel.getByTestId('project-search').fill('PB01-LOOK');
    const hit = contents.locator('[data-file-path="pb01-nest/inner/pb01-look.cube"]');
    await expect(hit).toBeVisible();
    await expect(hit).toContainText('pb01-nest/inner');
    await expect(contents.getByRole('option')).toHaveCount(1);
    // the type filter: another type hides it, its own type keeps it
    await chooseOption(panel.page(), 'project-type-filter', 'shader');
    await expect(contents.getByRole('option')).toHaveCount(0);
    await expect(contents.locator('[data-slot="project-empty"]')).toHaveText('no matches');
    await chooseOption(panel.page(), 'project-type-filter', 'lut');
    await expect(hit).toBeVisible();
    // a deeper .cube does not load as the grade LUT: greyed, the tooltip says why (RV01)
    await expect(hit).toHaveAttribute('data-tip', /one folder under the project/);

    // the list view: name / type / modified; the choice is saved per viewer
    await panel.getByTestId('project-view-list').click();
    await expect(contents).toHaveAttribute('data-view', 'list');
    await expect(hit).toContainText('LUT');
    await expect(hit).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(
      await editor.evaluate(() => localStorage.getItem('render-riff.project-panel.view')),
    ).toBe('"list"');
  } finally {
    if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
    await resetPanel(panel, treeWas);
    rmSync(nest, { recursive: true, force: true });
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await expect(panel.locator('[data-item-folder="pb01-nest"]')).toHaveCount(0);
  }
});

test('Project panel: LUTs are items that load as the grade LUT; the Recordings (app data) folder lists the recordings', async ({
  hook,
}) => {
  const { editor } = hook;
  const dir = join(hook.sketchRoot, 'u05-looks');
  mkdirSync(dir, { recursive: true });
  const rows: string[] = [];
  for (let b = 0; b < 2; b++)
    for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${r} ${g} ${b}`);
  writeFileSync(join(dir, 'identity.cube'), `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
  // P401: the LUT file is the Post Process Volume's (its inspector field)
  const lutField = editor.getByTestId('inspector-post-grade-lut-path');
  let panel: Panel | null = null;
  let treeWas = false;
  try {
    panel = await openProjectPanel(editor);
    await panel.getByRole('button', { name: 'Refresh' }).click();
    treeWas = await showFolders(panel);
    const contents = panel.locator('[data-slot="project-contents"]');
    // recordings: the virtual folder lists whatever playback lists, or "none yet" (the temp
    // user data has none)
    await panel.locator('[data-slot="project-folders"] [data-tree-path="/recordings"]').click();
    await expect(panel.locator('[data-slot="project-breadcrumb"]')).toHaveText(
      /Recordings \(app data\)/,
    );
    await expect(contents.getByText(/none yet|Recording, /).first()).toBeVisible();

    await panel.locator('[data-slot="project-folders"] [data-tree-path="u05-looks"]').click();
    const lut = panel.locator('[data-lut-path="u05-looks/identity.cube"]');
    await expect(lut).toBeVisible();
    await expect(lut).toContainText('LUT');
    await expect(lut.locator('svg[data-icon="lut"]')).toHaveCount(1);

    if (shot) await editor.screenshot({ path: join(shot, 'u05-project-lut.png') });
    await openSettings(editor);
    await editor.getByTestId('inspector-post-volume-select').click();
    // PB04 (Q122): a double-click applies it to the selected Post Process Volume
    await lut.dblclick();
    // P401: the volume's LUT file is set (a scene edit); the engine loads it: the volume's LUT
    // field and the item both show it
    await expect(lutField).toHaveValue('u05-looks/identity.cube', { timeout: 20_000 });
    await expect(lut).toHaveAttribute('aria-current', 'true');
  } finally {
    await lutField.fill('');
    await lutField.press('Enter');
    await expect(lutField).toHaveValue('', { timeout: 20_000 });
    if (panel) await resetPanel(panel, treeWas);
    rmSync(dir, { recursive: true, force: true });
    if ((await uiLayout(editor)) === 'production') {
      await clearSelection(editor); // P401: the volume was selected
      await activateTab(editor, 'Console');
    }
  }
});

test('function tabs: overflow menu at a narrow width, keyboard, function-switch keys', async ({
  hook,
}) => {
  const { editor } = hook;
  const tabs = editor.getByRole('tablist', { name: 'Editable functions' });
  const order = await editor.evaluate(() =>
    window.__renderRiffTest!.functions!.list().map((x) => x.id),
  );
  expect(order.length).toBeGreaterThan(2);
  const wide = await setEditorWidth(hook, null);
  try {
    // wide: every function is a tab, no More menu
    await setEditorWidth(hook, Math.max(wide, 1400));
    await expect(tabs.getByRole('tab')).toHaveCount(order.length);
    await expect(editor.locator('[data-slot="function-tabs-more"]')).toHaveCount(0);

    // narrow: the tabs that do not fit go into the More menu; the active tab stays visible
    await setEditorWidth(hook, 360);
    const more = editor.locator('[data-slot="function-tabs-more"]');
    await expect(more).toBeVisible();
    const shown = await tabs.getByRole('tab').count();
    expect(shown).toBeLessThan(order.length);
    expect(shown).toBeGreaterThan(0);
    await expect(tabs.getByRole('tab', { selected: true })).toHaveAttribute(
      'data-function-id',
      FREE,
    );
    // the strip does not overflow its panel
    const strip = await editor
      .locator('[data-slot="function-tabs"]')
      .evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(strip.sw).toBeLessThanOrEqual(strip.cw);

    // pick the last function from the menu: it becomes the active, visible tab
    const last = order.at(-1)!;
    await more.click();
    const menu = editor.getByRole('menu', { name: 'More functions' });
    await expect(menu).toBeVisible();
    if (shot) await editor.screenshot({ path: join(shot, 'u05-tabs-narrow.png') });
    await menu.locator(`[data-function-id="${last}"]`).click();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => active(editor)).toBe(last);
    await expect(tabs.getByRole('tab', { selected: true })).toHaveAttribute(
      'data-function-id',
      last,
    );

    // the menu closes on Escape and gives focus back to its button
    await more.click();
    await expect(menu).toBeVisible();
    await editor.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();

    // keyboard on the tabs: Home selects the first function, Right the next (focus follows)
    await tabs.getByRole('tab', { selected: true }).focus();
    await editor.keyboard.press('Home');
    await expect.poll(() => active(editor)).toBe(order[0]);
    await editor.keyboard.press('ArrowRight');
    await expect.poll(() => active(editor)).toBe(order[1]);
    await expect(tabs.getByRole('tab', { selected: true })).toBeFocused();

    // the function-switch keys (commands since U01) still cycle, also with the tab strip narrow
    await editor.keyboard.press('Meta+Shift+F');
    await expect.poll(() => active(editor)).toBe(order[2 % order.length]);
    await editor.keyboard.press('Meta+Alt+Shift+F');
    await expect.poll(() => active(editor)).toBe(order[1]);
  } finally {
    await setEditorWidth(hook, wide);
  }
});
