// T412 (decision 0011 #5): "Send output to display N" in BACKGROUND mode (what every e2e / agent run
// is): the command is accepted and remembered, but the output window stays off-screen and never
// takes focus. Real-display placement is a human check (docs/references/output-placement-checklist.md).
import type { ElectronApplication } from '@playwright/test';
import { FULLSCREEN_PLAYWRIGHT } from '../src/shared/fullscreen-key';
import { expect, test } from './fixtures';
import { chooseOption, expectSelected, openSettings, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

// U06: the placement controls are in the Inspector (Production); leave the editor on Show
test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'production');
});
test.afterEach(async ({ hook }) => {
  await toLayout(hook.editor, 'show');
});

const outputState = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow, screen }) => {
    const ds = screen.getAllDisplays().map((d) => d.bounds);
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'render-riff output')!;
    const b = w.getBounds();
    const off = ds.every(
      (d) =>
        b.x >= d.x + d.width ||
        b.x + b.width <= d.x ||
        b.y >= d.y + d.height ||
        b.y + b.height <= d.y,
    );
    return { off, focused: w.isFocused(), onTop: w.isAlwaysOnTop() };
  });

test('background mode: sending the output to a display keeps the window off-screen', async ({
  hook,
}) => {
  const { editor, app } = hook;
  expect(await outputState(app)).toMatchObject({ off: true, focused: false, onTop: false });

  // the operator panel lists the displays by label + size
  await openSettings(editor);
  const select = editor.getByTestId('placement-select');
  await expect(select).toBeVisible();
  await select.click();
  const options = await editor
    .getByTestId('placement-select-list')
    .getByRole('option')
    .allTextContents();
  await editor.keyboard.press('Escape');
  expect(options[0]).toBe('Beside the editor');
  expect(options.some((t) => /^Display 1: .+ \d+x\d+/.test(t))).toBe(true);
  await expect(editor.getByTestId('placement-status')).toContainText('background mode');

  // every choice (display 1, external, always on top) is accepted, none moves the window on-screen
  for (const value of ['display:0', 'external', 'beside']) {
    await chooseOption(editor, 'placement-select', value);
    await expectSelected(editor, 'placement-select', value);
    const onTop = editor.getByTestId('placement-on-top');
    await onTop.click(); // controlled by the state main pushes back: no check() (it verifies at once)
    await expect(onTop).toHaveAttribute('aria-checked', 'true');
    const st = await editor.evaluate(() => window.api!.placement.get());
    expect(st).toMatchObject({ target: 'offscreen', background: true, displayIndex: null });
    expect(await outputState(app)).toMatchObject({ off: true, focused: false, onTop: false });
    await onTop.click();
    await expect(onTop).toHaveAttribute('aria-checked', 'false');
  }
  // an invalid command is rejected, the state is unchanged
  const bad = await editor.evaluate(() =>
    window.api!.placement.set({ choice: { kind: 'display', index: -1 }, alwaysOnTop: false }).then(
      () => 'ok',
      () => 'rejected',
    ),
  );
  expect(bad).toBe('rejected');
  expect(await outputState(app)).toMatchObject({ off: true });
  // and the output keeps drawing
  await hook.waitFrames(10);
});

// T423: the manual borderless fullscreen toggle (panel button, key on the output window, IPC) in
// BACKGROUND mode: the logical state flips, the window never leaves its off-screen position, never
// takes focus, and the output page shows no drag strip (nothing but the image is ever drawn over
// the canvas). The frontmost app / topmost window is watched by running this spec under
// scripts/frontmost-watch.sh (see docs/references/output-placement-checklist.md).
test('background mode: the manual fullscreen toggle keeps the window off-screen and unfocused', async ({
  hook,
}) => {
  const { editor, app, page } = hook;
  await openSettings(editor);
  const button = editor.getByTestId('placement-fullscreen');
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(button).toHaveAttribute('data-tip', /Cmd\/Ctrl\+Shift\+F/);
  const stable = async () => {
    expect(await outputState(app)).toMatchObject({ off: true, focused: false, onTop: false });
    await expect(page.getByTestId('output-drag-strip')).toHaveCount(0);
  };

  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(await editor.evaluate(() => window.api!.placement.get())).toMatchObject({
    target: 'offscreen',
    background: true,
    manual: 'fullscreen',
    fullscreen: true,
  });
  await stable();

  // the key on the OUTPUT window toggles back (the output page handles it, main applies it)
  await page.keyboard.press(FULLSCREEN_PLAYWRIGHT);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(await editor.evaluate(() => window.api!.placement.get())).toMatchObject({
    target: 'offscreen',
    manual: 'windowed',
    fullscreen: false,
  });
  await stable();

  // and the IPC form (what both of them use), twice
  for (const want of [true, false]) {
    const st = await editor.evaluate(() => window.api!.placement.toggleFullscreen());
    expect(st).toMatchObject({ target: 'offscreen', fullscreen: want });
    await stable();
  }
  // picking a placement ends the override
  await chooseOption(editor, 'placement-select', 'display:0');
  expect(await editor.evaluate(() => window.api!.placement.get())).toMatchObject({
    target: 'offscreen',
    manual: 'auto',
  });
  await chooseOption(editor, 'placement-select', 'beside');
  await stable();
  await hook.waitFrames(10);
});
