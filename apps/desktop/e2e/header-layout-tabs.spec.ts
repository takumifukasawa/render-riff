// WS01 (decision 0013 addendum 2026-12-05): the layouts are tabs in the header (Blender's
// workspace tabs): "Production | Show", always visible (also in the narrow window), the active one
// selected, one click switches (command layout.set); F5 (layout.toggleShowProduction) and Window >
// Panels (a panel of the other layout) still switch, and the tabs follow.
import type { Page } from '@playwright/test';
import { expect, test, type Hook } from './fixtures';
import { menuShowPanel, toLayout, uiLayout, waitDockForWidth } from './ui';

test.describe.configure({ mode: 'serial' });

async function setWidth(hook: Hook, width: number): Promise<void> {
  await hook.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [, height] = win.getContentSize() as [number, number];
    win.setContentSize(w, Math.max(height, 700));
  }, width);
  await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(width);
  await waitDockForWidth(hook.editor);
}

const tab = (p: Page, name: 'production' | 'show') =>
  p.getByTestId('header').getByTestId(`header-layout-${name}`);

/** Exactly the tab of `name` is selected, and the editor shows that layout. */
async function expectActive(p: Page, name: 'production' | 'show'): Promise<void> {
  await expect.poll(() => uiLayout(p)).toBe(name);
  const other = name === 'show' ? 'production' : 'show';
  await expect(tab(p, name)).toHaveAttribute('aria-selected', 'true');
  await expect(tab(p, other)).toHaveAttribute('aria-selected', 'false');
}

test('the layout tabs: visible at every width in both layouts, one click switches, F5 and the menu still do', async ({
  hook,
}) => {
  const { editor } = hook;
  const list = editor.getByTestId('header-layout');
  await expect(list).toHaveAttribute('role', 'tablist');
  await expect(list).toHaveAttribute('aria-label', 'Layout');
  try {
    for (const width of [1280, 760]) {
      await setWidth(hook, width);
      for (const name of ['production', 'show'] as const) {
        await toLayout(editor, name);
        await expectActive(editor, name);
        for (const n of ['production', 'show'] as const) {
          await expect(tab(editor, n)).toBeVisible();
          const b = (await tab(editor, n).boundingBox())!;
          expect(b.x, `${n} inside the window at ${width}`).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width).toBeLessThanOrEqual(width + 0.5);
          // decision 0013 (K1 amendment 2026-12-20): one 18 px control height, Show included
          if (name === 'show') expect(b.height, `${n} in Show`).toBeGreaterThanOrEqual(18);
        }
        await expect(tab(editor, 'production')).toHaveText('Production');
        await expect(tab(editor, 'show')).toHaveText('Show');
      }
      // one click switches; clicking the active tab keeps it
      await tab(editor, 'production').click();
      await expectActive(editor, 'production');
      await tab(editor, 'production').click();
      await expectActive(editor, 'production');
      await tab(editor, 'show').click();
      await expectActive(editor, 'show');
    }
    await setWidth(hook, 1280);
    // F5 still toggles, the tabs follow
    await editor.keyboard.press('F5');
    await expectActive(editor, 'production');
    await editor.keyboard.press('F5');
    await expectActive(editor, 'show');
    // Window > Panels > Inspector (Production's) from Show switches; the tabs follow
    await menuShowPanel(hook, 'inspector');
    await expectActive(editor, 'production');
    // keyboard: the tablist's arrow keys walk the layouts (kit Tabs: automatic activation)
    await tab(editor, 'production').focus();
    await editor.keyboard.press('ArrowRight');
    await expectActive(editor, 'show');
    await editor.keyboard.press('ArrowLeft');
    await expectActive(editor, 'production');
  } finally {
    await setWidth(hook, 1280);
    await toLayout(editor, 'production');
  }
});
