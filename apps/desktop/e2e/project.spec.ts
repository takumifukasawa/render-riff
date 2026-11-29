// U05: the Project panel (shader files of the sketch folder, error marks), the Assets panel (LUTs
// + recordings, choosing a LUT loads it through grade.lut) and the function tabs above the code
// editor (overflow menu at a narrow width, keyboard, the function-switch keys). Real mouse /
// keyboard input against the built app; layouts, tabs, window size and LUT are put back after.
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { activateTab, clearSelection } from './ui';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test, type Hook } from './fixtures';

test.describe.configure({ mode: 'serial' });

const FREE = 'free-particles.acceleration';
const LANE = 'vfx.pointcloud.update';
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

test('Project panel: clicking a shader switches the code editor; a compile error is marked', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  await dockTab(editor, 'Project').click();
  const panel = editor.locator('[data-slot="project-panel"]');
  await expect(panel).toBeVisible();
  // the shader files the app knows, with their sketch paths
  await expect(panel.getByRole('button', { name: /default\/acceleration\.glsl/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /vfx-pointcloud\/update\.glsl/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Set list — later' })).toBeDisabled();

  if (shot) await editor.screenshot({ path: join(shot, 'u05-project.png') });
  await panel.locator(`[data-function-id="${LANE}"]`).click();
  await expect.poll(() => active(editor)).toBe(LANE);
  await expect(editor.locator('.cm-content')).toContainText('vec3 update(', { timeout: 10_000 });
  await expect(panel.locator(`[data-function-id="${LANE}"]`)).toHaveAttribute(
    'aria-current',
    'true',
  );
  // the tab strip follows
  await expect(
    editor
      .getByRole('tablist', { name: 'Editable functions' })
      .getByRole('tab', { selected: true }),
  ).toHaveAttribute('data-function-id', LANE);
  await panel.locator(`[data-function-id="${FREE}"]`).click();
  await expect.poll(() => active(editor)).toBe(FREE);

  // a failed apply marks the file (and its tab); a good apply clears the mark
  const free = panel.locator(`[data-function-id="${FREE}"]`);
  await expect(free).not.toHaveAttribute('data-error', 'true');
  const r = await editor.evaluate(([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!), [
    FREE,
    UNDEFINED_VAR_GLSL,
  ] as const);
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
});

test('Assets panel: LUTs and recordings listed; choosing a LUT loads it as the grade LUT', async ({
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
  try {
    await toLayout(editor, 'production');
    await dockTab(editor, 'Assets').click();
    const panel = editor.locator('[data-slot="assets-panel"]');
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Refresh' }).click();
    const lut = panel.locator('[data-lut-path="u05-looks/identity.cube"]');
    await expect(lut).toBeVisible();
    await expect(lut).toContainText('LUT (.cube)');
    // recordings: whatever playback lists, or "none yet" (the temp user data has none)
    const recs = panel.locator('[data-slot="assets-recordings"]');
    await expect(recs.getByText(/none yet|Recording, /).first()).toBeVisible();

    if (shot) await editor.screenshot({ path: join(shot, 'u05-assets.png') });
    await editor.getByTestId('inspector-post-volume-select').click();
    await lut.click();
    // P401: the volume's LUT file is set (a scene edit); the engine loads it: the volume's LUT
    // field and the row both show it
    await expect(lutField).toHaveValue('u05-looks/identity.cube', { timeout: 20_000 });
    await expect(lut).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await lutField.fill('');
    await lutField.press('Enter');
    await expect(lutField).toHaveValue('', { timeout: 20_000 });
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
