// T412 (decision 0011 #5): "Send output to display N" in BACKGROUND mode (what every e2e / agent run
// is): the command is accepted and remembered, but the output window stays off-screen and never
// takes focus. Real-display placement is a human check (docs/references/output-placement-checklist.md).
import type { ElectronApplication } from '@playwright/test';
import { expect, test } from './fixtures';

test.describe.configure({ mode: 'serial' });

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
  const select = editor.getByTestId('placement-select');
  await expect(select).toBeVisible();
  const options = await select.locator('option').allTextContents();
  expect(options[0]).toBe('Beside the editor');
  expect(options.some((t) => /^Display 1: .+ \d+x\d+/.test(t))).toBe(true);
  await expect(editor.getByTestId('placement-status')).toContainText('background mode');

  // every choice (display 1, external, always on top) is accepted, none moves the window on-screen
  for (const value of ['display:0', 'external', 'beside']) {
    await select.selectOption(value);
    await expect(select).toHaveValue(value);
    const onTop = editor.getByTestId('placement-on-top');
    await onTop.click(); // controlled by the state main pushes back: no check() (it verifies at once)
    await expect(onTop).toBeChecked();
    const st = await editor.evaluate(() => window.api!.placement.get());
    expect(st).toMatchObject({ target: 'offscreen', background: true, displayIndex: null });
    expect(await outputState(app)).toMatchObject({ off: true, focused: false, onTop: false });
    await onTop.click();
    await expect(onTop).not.toBeChecked();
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
