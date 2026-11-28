// U03: e2e helpers for the docking shell (U06: the Inspector is in Production only). The Developer panel (capture debug, GPU timings, apply
// metrics, failure details) is a bottom tab of the Production layout only (decision 0013: no
// developer readouts in Show); these helpers switch to it and back, leaving the shared app
// instance as they found it.
import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import type { Hook } from './fixtures';

export const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
export const dockTab = (p: Page, title: string) => p.locator('.dv-tab', { hasText: title });

/**
 * Clicks a dock tab and waits until it is the active one: dockview applies the click a moment
 * later, and a layout switch before that would save the previous tab as active.
 */
export async function activateTab(p: Page, title: string): Promise<void> {
  await dockTab(p, title).click();
  await expect(dockTab(p, title)).toHaveClass(/dv-active-tab/);
}

/** Switch the editor to layout `name` (F5 toggles Show <-> Production). */
export async function toLayout(editor: Page, name: 'show' | 'production'): Promise<void> {
  if ((await uiLayout(editor)) !== name) await editor.keyboard.press('F5');
  await expect.poll(() => uiLayout(editor)).toBe(name);
}

/**
 * Runs `body` in layout `name`, then returns to the layout the editor was on. U06: the Inspector is
 * in Production only (Show has the performance deck instead), so inspector controls are used inside
 * `withLayout(editor, 'production', ...)`.
 */
export async function withLayout<T>(
  editor: Page,
  name: 'show' | 'production',
  body: () => Promise<T>,
): Promise<T> {
  const was = (await uiLayout(editor)) as 'show' | 'production';
  await toLayout(editor, name);
  try {
    return await body();
  } finally {
    await toLayout(editor, was);
  }
}

/**
 * Runs `body` with the Developer panel shown (Production, Developer tab active), then puts the
 * Console tab back in front and returns to the layout the editor was on.
 */
export async function withDeveloper<T>(editor: Page, body: () => Promise<T>): Promise<T> {
  const was = (await uiLayout(editor)) as 'show' | 'production';
  await toLayout(editor, 'production');
  await activateTab(editor, 'Developer');
  await expect(editor.locator('[data-slot="developer"]')).toBeVisible();
  try {
    return await body();
  } finally {
    await activateTab(editor, 'Console');
    await toLayout(editor, was);
  }
}

/** Clicks Window > Panels > `id` in the application menu (main process; no OS menu). */
export async function menuShowPanel(hook: Hook, id: string): Promise<void> {
  await hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click();
  }, `panel:${id}`);
}

/**
 * U08: the boxes of the parts under the error line (the dock and the code editor), to assert that
 * an error appearing / clearing moves nothing.
 */
export async function dockBoxes(editor: Page): Promise<Record<string, unknown>> {
  const box = async (sel: string) => {
    const b = await editor.locator(sel).first().boundingBox();
    return b && { x: b.x, y: b.y, width: b.width, height: b.height };
  };
  return {
    line: await box('[data-testid="error-line"]'),
    dock: await box('[data-dock-narrow]'),
    code: await box('.cm-editor'),
  };
}
