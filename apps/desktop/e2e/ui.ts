// U03: e2e helpers for the docking shell (U06: the Inspector is in Production only). The Developer panel (capture debug, GPU timings, apply
// metrics, failure details) is a bottom tab of the Production layout only (decision 0013: no
// developer readouts in Show); these helpers switch to it and back, leaving the shared app
// instance as they found it.
import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import type { Hook } from './fixtures';
import { NARROW_BELOW } from '../src/renderer/src/shell/narrow';
import { legacyDefaultScene } from '../../../packages/scene/src/fixtures-v1';
import { DEFAULT_ENTITY_IDS } from '../../../packages/scene/src/defaults';
import type {} from '../src/renderer/src/play/play-boot';
import { rolePathOf } from '../../../packages/scene/src/test-builders';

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

/**
 * P401: clear the scene selection (a click on the Hierarchy's empty area), so a shared app shows
 * only the global inspector sections again (Production layout).
 */
export async function clearSelection(editor: Page): Promise<void> {
  await activateTab(editor, 'Hierarchy');
  const tree = editor.getByTestId('hierarchy-tree');
  const box = (await tree.boundingBox())!;
  await tree.click({ position: { x: 4, y: box.height - 4 } });
  await expect(editor.locator('[data-testid^="inspector-section-entity"]')).toHaveCount(0);
}

/** Switch the editor to layout `name` (F5 toggles Show <-> Production). */
export async function toLayout(editor: Page, name: 'show' | 'production'): Promise<void> {
  if ((await uiLayout(editor)) !== name) await editor.keyboard.press('F5');
  await expect.poll(() => uiLayout(editor)).toBe(name);
  // F403: the dock tree of `name` is built in an effect after the render that flips the layout
  // flag; a Window > Panels click before it would still be routed by the previous layout
  await expect.poll(async () => (await dockShown(editor))?.split(':')[0]).toBe(name);
}

/** The dock tree DockShell actually built: `<layout>:<rail|off>` (`data-dock-shown`, F403). */
export const dockShown = (p: Page) =>
  p.locator('[data-dock-narrow]').getAttribute('data-dock-shown');

/**
 * F403: after a window resize, waits until the dock tree for the current width and layout is built
 * (an effect after the render that flips `data-dock-narrow`; a Window > Panels click before it is
 * routed by the previous width: the rail's drawer instead of the dock, or the other way round).
 */
export async function waitDockForWidth(editor: Page): Promise<void> {
  await expect
    .poll(() =>
      editor.evaluate((below) => {
        const layout = document.querySelector('[data-ui-layout]')?.getAttribute('data-ui-layout');
        const rail = layout === 'production' && window.innerWidth < below ? 'rail' : 'off';
        const shown = document.querySelector('[data-dock-narrow]')?.getAttribute('data-dock-shown');
        return shown === `${layout}:${rail}`;
      }, NARROW_BELOW),
    )
    .toBe(true);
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

/**
 * S401: the default scene has no iPhone. Adds the iPhone Source + iPhone Camera exactly as
 * Add > Input > iPhone does (same entities and default ids, one op batch, one undo step), through
 * the editor's scene hook; `live: true` also makes the Main Camera's Live the iPhone Camera (the
 * pre-S401 default look). Resolves when the output mirror holds them.
 */
export async function addIphone(
  editor: Page,
  output: Page,
  opts: { live?: boolean } = {},
): Promise<void> {
  const ids: string[] = [DEFAULT_ENTITY_IDS.captureSource, DEFAULT_ENTITY_IDS.iphoneCamera];
  const entities = legacyDefaultScene().entities.filter((e) => ids.includes(e.id));
  await expect
    .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state() != null), {
      timeout: 30_000,
    })
    .toBe(true);
  await editor.evaluate(
    ({ entities, live, cam, livePath }) => {
      const ops: unknown[] = [{ op: 'add', entities }];
      if (live)
        ops.push({
          op: 'set',
          id: cam.id,
          path: livePath,
          value: cam.live,
        });
      window.__renderRiffTest!.scene!.apply!(ops as never);
    },
    {
      entities,
      live: opts.live === true,
      cam: { id: DEFAULT_ENTITY_IDS.mainCamera, live: DEFAULT_ENTITY_IDS.iphoneCamera },
      livePath: rolePathOf('camera', 'live'),
    },
  );
  await expect
    .poll(async () =>
      output.evaluate(
        (want) =>
          want.every((id) =>
            window.__renderRiffTest!.scene!.state()!.scene.entities.some((e) => e.id === id),
          ),
        ids,
      ),
    )
    .toBe(true);
}

/**
 * P404: put the app in Play (the behaviours run; the app starts in Edit, where they are paused).
 * `standalone` (default) keeps the dock as it is (PIE brings the Game view tab forward); both run
 * the restart path, so do it before setting live values a test relies on.
 */
export async function play(hook: Hook, target: 'standalone' | 'pie' = 'standalone'): Promise<void> {
  const want: 'toggle' | 'standalone' = target === 'pie' ? 'toggle' : 'standalone';
  const now = await hook.editor.evaluate(() => window.__renderRiffPlay!.state());
  if (now.mode === 'play' && now.target === target) return;
  if (now.mode === 'play') await hook.editor.evaluate(() => window.__renderRiffPlay!.run('stop'));
  await hook.editor.evaluate((a) => window.__renderRiffPlay!.run(a), want);
  await expect
    .poll(() => hook.page.evaluate(() => window.__renderRiffTest!.play!.playing()))
    .toBe(true);
}

/** P404: back to Edit (behaviours paused, the Play-time scene changes discarded). */
export async function stopPlay(hook: Hook): Promise<void> {
  await hook.editor.evaluate(() => window.__renderRiffPlay!.run('stop'));
  await expect
    .poll(() => hook.page.evaluate(() => window.__renderRiffTest!.play!.playing()))
    .toBe(false);
}

/** UI02: choose `value` in a kit Select (trigger `testId`; its options are `<testId>-option-<value>`). */
export async function chooseOption(page: Page, testId: string, value: string): Promise<void> {
  await page.getByTestId(testId).click();
  await page.getByTestId(`${testId}-option-${value}`).click();
}

/** UI02: the chosen value of a kit Select (its `data-value`; `toHaveValue` is for native selects). */
export async function expectSelected(page: Page, testId: string, value: string): Promise<void> {
  await expect(page.getByTestId(testId)).toHaveAttribute('data-value', value);
}

/**
 * TB7a: Production's bottom group now defaults to 280 px (was 180), so the Scene view / Game view
 * are 100 px shorter. A spec whose geometry assumes the old room drags the sash above the bottom
 * group down by `by` px (the editor window cannot grow: it is already as tall as the display, and
 * the global window size stays because design-ref baselines depend on it).
 */
export async function giveSceneViewRoom(editor: Page, by = 100): Promise<void> {
  const tab = dockTab(editor, 'Console').first();
  const tb = (await tab.boundingBox())!;
  const sashes = editor.locator('.dv-sash');
  let box: { x: number; y: number; width: number; height: number } | null = null;
  for (let i = 0; i < (await sashes.count()); i++) {
    const b = await sashes.nth(i).boundingBox();
    if (b && b.width > b.height && Math.abs(b.y + b.height / 2 - tb.y) < 12) box = b;
  }
  if (!box) throw new Error('giveSceneViewRoom: the sash above the bottom group was not found');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await editor.mouse.move(x, y);
  await editor.mouse.down();
  for (let k = 1; k <= 10; k++) await editor.mouse.move(x, y + (by * k) / 10);
  await editor.mouse.up();
  await expect.poll(async () => (await tab.boundingBox())!.y - tb.y).toBeGreaterThan(by - 4);
}

/**
 * S2: the settings sections (Output, Render, MIDI, Modules, Editor look, Lighting, ...) live in the
 * Settings panel, a tab of the Inspector's group (Production). Brings it forward and waits for it.
 */
export async function openSettings(editor: Page): Promise<void> {
  await activateTab(editor, 'Settings');
  await expect(editor.locator('[data-slot="settings"]')).toBeVisible();
}

/** Brings the MIDI panel (the MIDI module's tab beside Settings) forward. */
export async function openMidi(editor: Page): Promise<void> {
  await activateTab(editor, 'MIDI');
  await expect(editor.locator('[data-slot="midi"]')).toBeVisible();
}

/** S2: brings the Inspector tab (the selection's sections) forward again. */
export async function openInspector(editor: Page): Promise<void> {
  await activateTab(editor, 'Inspector');
  await expect(editor.locator('[data-slot="inspector"]')).toBeVisible();
}

/** S2: runs `body` with the Settings panel in front, then puts the Inspector tab back in front. */
export async function withSettings<T>(editor: Page, body: () => Promise<T>): Promise<T> {
  await openSettings(editor);
  try {
    return await body();
  } finally {
    await openInspector(editor);
  }
}
