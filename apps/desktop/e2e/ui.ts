// U03: e2e helpers for the docking shell. The Developer panel (capture debug, GPU timings, apply
// metrics, failure details) is a bottom tab of the Production layout only (decision 0013: no
// developer readouts in Show); these helpers switch to it and back, leaving the shared app
// instance as they found it.
import type { Page } from '@playwright/test';
import { expect } from './fixtures';

export const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
export const dockTab = (p: Page, title: string) => p.locator('.dv-tab', { hasText: title });

/** Switch the editor to layout `name` (F5 toggles Show <-> Production). */
export async function toLayout(editor: Page, name: 'show' | 'production'): Promise<void> {
  if ((await uiLayout(editor)) !== name) await editor.keyboard.press('F5');
  await expect.poll(() => uiLayout(editor)).toBe(name);
}

/**
 * Runs `body` with the Developer panel shown (Production, Developer tab active), then puts the
 * Console tab back in front and returns to the layout the editor was on.
 */
export async function withDeveloper<T>(editor: Page, body: () => Promise<T>): Promise<T> {
  const was = (await uiLayout(editor)) as 'show' | 'production';
  await toLayout(editor, 'production');
  await dockTab(editor, 'Developer').click();
  await expect(editor.locator('[data-slot="developer"]')).toBeVisible();
  try {
    return await body();
  } finally {
    await dockTab(editor, 'Console').click();
    await toLayout(editor, was);
  }
}
