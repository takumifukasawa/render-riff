// UI04 (decision 0017): the editor's designed window chrome. Background mode (agents / e2e) has a
// frameless off-screen window with no title bar of ours, so the page is told the kind by setting
// `<html data-titlebar>` (what main.tsx does from the window's `?titlebar=` query in foreground),
// like titlebar.spec.ts. What this checks: the designed bar (name, menus mirrored from the real
// application menu, caption buttons), the menu running real items through main, the background-mode
// rules (the editor stays off-screen and unfocused), and, off macOS, the real window buttons.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';

test.describe.configure({ mode: 'serial' });

const setKind = (p: Page, kind: 'none' | 'mac' | 'win' | 'linux') =>
  p.evaluate((k) => {
    document.documentElement.dataset['titlebar'] = k;
  }, kind);

/** [top-level label, entry labels] of the installed application menu (the macOS app menu too, when there is one). */
const appMenu = (hook: Hook) =>
  hook.app.evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items ?? [])
      .filter((i) => i.submenu)
      .map((i) => ({
        label: i.label,
        entries: i
          .submenu!.items.filter((e) => e.visible)
          .map((e) => (e.type === 'separator' ? '-' : e.label)),
      })),
  );

test('the designed title bar: name, caption buttons, and the menus mirror the application menu', async ({
  hook,
}) => {
  const { editor } = hook;
  await expect(editor.getByTestId('titlebar')).toHaveCount(0); // background mode: none
  await setKind(editor, 'win');
  try {
    const bar = editor.getByTestId('titlebar');
    await expect(bar).toBeVisible();
    await expect(editor.getByTestId('titlebar-name')).toHaveText('render-riff');
    const h = (await bar.boundingBox())!.height;
    expect(h).toBe(32);
    for (const [id, label] of [
      ['minimize', 'Minimize'],
      ['maximize', 'Maximize'],
      ['close', 'Close'],
    ] as const) {
      const b = editor.getByTestId(`caption-${id}`);
      await expect(b).toBeVisible();
      await expect(b).toHaveAttribute('aria-label', label);
      expect((await b.boundingBox())!.width).toBe(46);
    }
    // every top-level menu of the application menu is in the bar, in order
    const real = await appMenu(hook);
    const labels = await editor.locator('[role="menubar"] [role="menuitem"]').allTextContents();
    expect(labels).toEqual(real.map((m) => m.label));
    // each menu lists the application menu's own entries (separators included)
    for (const m of real) {
      await editor.getByTestId(`titlebar-menu-${m.label}`).click();
      const menu = editor.getByTestId('titlebar-menu');
      await expect(menu).toBeVisible();
      const shown = await menu
        .locator('[role="menuitem"], [role="separator"]')
        .evaluateAll((els) =>
          els.map((e) =>
            e.getAttribute('role') === 'separator'
              ? '-'
              : (e.querySelector('.rr-menu-label')?.textContent ?? ''),
          ),
        );
      expect(shown, m.label).toEqual(m.entries);
      await editor.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    }
    // accelerators are shown (File > New Project...: Mod+Shift+N)
    await editor.getByTestId('titlebar-menu-File').click();
    await expect(editor.getByTestId('titlebar-item-New Project...')).toContainText('Shift+N');
    await expect(editor.getByTestId('titlebar-item-Open Project...')).toContainText('+O');
    // Left / Right move to the neighbouring menu
    await editor.getByTestId('titlebar-item-New Project...').press('ArrowRight');
    await expect(editor.getByTestId('titlebar-menu')).toHaveAttribute(
      'aria-label',
      real[(real.findIndex((m) => m.label === 'File') + 1) % real.length]!.label,
    );
    await editor.keyboard.press('Escape');
  } finally {
    await setKind(editor, 'none');
  }
  await expect(editor.getByTestId('titlebar')).toHaveCount(0);
});

test('a menu item of the designed bar runs the real application menu item (Open Project... opens the in-app browser)', async ({
  hook,
}) => {
  const { editor } = hook;
  await hook.app.evaluate(() => {
    (globalThis as { __renderRiffProjectDialogs?: unknown }).__renderRiffProjectDialogs = undefined;
  });
  await setKind(editor, 'linux');
  try {
    await editor.getByTestId('titlebar-menu-File').click();
    await editor.getByTestId('titlebar-item-Open Project...').click();
    await expect(editor.getByTestId('folder-picker')).toBeVisible();
    await editor.getByTestId('folder-picker').press('Escape');
    await expect(editor.getByTestId('folder-picker')).toHaveCount(0);
    await expect(editor.getByTestId('titlebar-menu')).toHaveCount(0);
  } finally {
    await setKind(editor, 'none');
  }
});

test('background mode keeps both windows off-screen, frameless and unfocused (no title bar is added)', async ({
  hook,
}) => {
  const wins = await hook.app.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows().map((w) => {
      const b = w.getBounds();
      const off = screen
        .getAllDisplays()
        .every(
          (d) =>
            b.x >= d.bounds.x + d.bounds.width ||
            b.x + b.width <= d.bounds.x ||
            b.y >= d.bounds.y + d.bounds.height ||
            b.y + b.height <= d.bounds.y,
        );
      return {
        role: w.webContents.getURL().includes('role=editor') ? 'editor' : 'output',
        off,
        focused: w.isFocused(),
        frame: (w as unknown as { _getFrame?: unknown })._getFrame,
        titlebar: w.webContents.getURL().match(/titlebar=(\w+)/)?.[1],
      };
    }),
  );
  expect(wins.map((w) => w.role).sort()).toEqual(['editor', 'output']);
  for (const w of wins) {
    expect(w.off, `${w.role} off-screen`).toBe(true);
    expect(w.focused, `${w.role} focus`).toBe(false);
    expect(w.titlebar, `${w.role} titlebar kind`).toBe('none');
  }
});

test('the window buttons work on the real window (Windows / Linux)', async ({ hook }) => {
  test.skip(
    process.platform === 'darwin',
    'macOS keeps the OS frame: traffic lights inside the app header and the OS menu bar; the designed caption buttons exist on Windows / Linux only',
  );
  const { editor } = hook;
  await setKind(editor, 'win');
  try {
    const maximize = editor.getByTestId('caption-maximize');
    expect(await editor.evaluate(() => window.api!.chrome!.isMaximized())).toBe(false);
    await maximize.click();
    await expect(maximize).toHaveAttribute('aria-label', 'Restore');
    await maximize.click();
    await expect(maximize).toHaveAttribute('aria-label', 'Maximize');
  } finally {
    await setKind(editor, 'none');
  }
});

test('macOS: the header is the drag region with the traffic lights reserved (the OS keeps the menu bar)', async ({
  hook,
}) => {
  test.skip(
    process.platform !== 'darwin',
    'the traffic-light header is a macOS look; Windows / Linux draw the designed title bar (tests above)',
  );
  const { editor } = hook;
  await setKind(editor, 'mac');
  try {
    await expect(editor.getByTestId('titlebar')).toHaveCount(0); // no designed bar
    await expect(editor.getByTestId('header-inset')).toBeVisible();
    expect(
      await editor
        .getByTestId('header')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
    ).toBe('drag');
    const macMenu = await hook.app.evaluate(
      ({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? [],
    );
    expect(macMenu).toContain('File'); // the OS application menu bar stays
  } finally {
    await setKind(editor, 'none');
  }
});
