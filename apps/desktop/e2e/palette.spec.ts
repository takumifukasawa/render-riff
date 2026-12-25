// K401 (decision 0015 Q66): the command palette, Cmd/Ctrl+K.
//  - the key opens it over the editor window (focus in the input); Escape closes it and gives the
//    focus back to where it was (the code editor)
//  - a command runs by name with its argument (`panic.set safe`), a param is set through
//    `param.set` (the output's live param moves, P401; out-of-range values are clamped), enum params offer
//    their values, the current value shows while typing
//  - a disabled command (focus scope) is listed greyed with its reason and does not run
//  - Show layout rows are >= 32 px; the palette fits a 760 px wide window
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import type { HostStats } from '../src/renderer/src/host/render-host';
import { toLayout, waitDockForWidth, withLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const palette = (p: Page) => p.getByTestId('palette');
const input = (p: Page) => p.getByTestId('palette-input');
const rows = (p: Page) => p.getByTestId('palette-row');
const panicMode = async (h: Hook): Promise<HostStats['panic']> =>
  (await h.page.evaluate(() => window.__renderRiffTest!.graph.failure.stats())).panic;

async function focusCode(editor: Page) {
  await editor.locator('.cm-content').click();
  await expect(editor.locator('.cm-content')).toBeFocused();
}

async function openPalette(editor: Page) {
  await editor.keyboard.press('Control+K');
  await expect(palette(editor)).toBeVisible();
  await expect(input(editor)).toBeFocused();
}

test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'production');
});

test('Cmd/Ctrl+K opens the palette from the code editor; Escape closes it and returns the focus', async ({
  hook,
}) => {
  const { editor } = hook;
  await focusCode(editor);
  await openPalette(editor);
  // empty query: everything is listed (commands first)
  expect(await rows(editor).count()).toBeGreaterThan(10);
  await editor.keyboard.press('Escape');
  await expect(palette(editor)).toBeHidden();
  await expect(editor.locator('.cm-content')).toBeFocused();
  // the same key closes it again
  await openPalette(editor);
  await editor.keyboard.press('Control+K');
  await expect(palette(editor)).toBeHidden();
  await expect(editor.locator('.cm-content')).toBeFocused();
});

test('SH2: Ctrl+N / Ctrl+P move the row in the palette; on macOS Ctrl+P moves the cursor in the code', async ({
  hook,
}) => {
  const { editor } = hook;
  const playState = () => editor.evaluate(() => window.__renderRiffPlay!.state());
  const active = () => input(editor).getAttribute('aria-activedescendant');
  const before = await playState();
  await focusCode(editor);
  await openPalette(editor);
  await editor.keyboard.press('Control+n');
  await expect.poll(active).toBe('palette-row-1');
  await editor.keyboard.press('Control+p');
  await expect.poll(active).toBe('palette-row-0');
  await editor.keyboard.press('Escape');
  await expect(editor.locator('.cm-content')).toBeFocused();
  if (process.platform === 'darwin') {
    await editor.keyboard.press('Meta+ArrowDown'); // the end of the text
    const line = () => editor.locator('.cm-activeLine').evaluate((el) => el.nextSibling === null);
    await expect.poll(line).toBe(true);
    await editor.keyboard.press('Control+p');
    await expect.poll(line).toBe(false);
  }
  expect(await playState()).toEqual(before);
});

test('a command runs by name with its argument and the focus is back in the editor', async ({
  hook,
}) => {
  const { editor } = hook;
  await focusCode(editor);
  await openPalette(editor);
  await input(editor).fill('panic.set');
  await expect(rows(editor).first()).toHaveAttribute('data-id', 'panic.set');
  await editor.keyboard.press('Tab'); // completes `panic.set `
  await expect(input(editor)).toHaveValue('panic.set ');
  // the allowed values are offered
  await expect(rows(editor)).toHaveCount(3);
  await input(editor).pressSequentially('safe');
  await expect(rows(editor)).toHaveCount(1);
  await editor.keyboard.press('Enter');
  await expect(palette(editor)).toBeHidden();
  await expect.poll(() => panicMode(hook)).toBe('bypass');
  await expect(editor.locator('.cm-content')).toBeFocused();
  // and back
  await openPalette(editor);
  await input(editor).fill('panic.set off');
  await editor.keyboard.press('Enter');
  await expect.poll(() => panicMode(hook)).toBe('off');
});

test('a param is set by name: the inspector moves, the range clamps, enums offer their values', async ({
  hook,
}) => {
  const { editor, page } = hook;
  // P401: bloom / tonemap are live params authored by the Post Process Volume: the palette moves
  // the live value (the output's), never the scene (no undo step; p401.spec.ts)
  const post = (id: string) =>
    page.evaluate((k) => window.__renderRiffTest!.graph.failure.postValues()[k], id);
  await focusCode(editor);

  await openPalette(editor);
  await input(editor).fill('bloom.intensity 3.5');
  await expect(editor.getByTestId('palette-current')).toBeVisible(); // the current value shows
  await editor.keyboard.press('Enter');
  await expect(palette(editor)).toBeHidden();
  await expect.poll(() => post('bloom.intensity')).toBe(3.5);

  // out of range: clamped to the declaration's max (bloom.intensity 0..10)
  await openPalette(editor);
  await input(editor).fill('bloom.intensity 99');
  await expect(editor.getByTestId('palette-status')).toContainText(/adjusted/);
  await editor.keyboard.press('Enter');
  await expect.poll(() => post('bloom.intensity')).toBe(10);

  // a number that is not one is refused and nothing closes
  await openPalette(editor);
  await input(editor).fill('bloom.intensity abc');
  await editor.keyboard.press('Enter');
  await expect(palette(editor)).toBeVisible();
  await expect(editor.getByTestId('palette-status')).toContainText(/number/);

  // enum: values offered, picked with the arrow keys
  await input(editor).fill('tonemap.mode ');
  await expect(rows(editor)).toHaveCount(4);
  await editor.keyboard.press('ArrowDown');
  await editor.keyboard.press('Enter');
  await expect.poll(() => post('tonemap.mode')).toBe('narkowicz');

  // restore
  await openPalette(editor);
  await input(editor).fill('bloom.intensity 1');
  await editor.keyboard.press('Enter');
  await openPalette(editor);
  await input(editor).fill('tonemap.mode aces');
  await editor.keyboard.press('Enter');
  await expect.poll(() => post('bloom.intensity')).toBe(1);
});

test('a disabled command is listed greyed with the reason and is not run', async ({ hook }) => {
  const { editor } = hook;
  await focusCode(editor);
  await openPalette(editor);
  await input(editor).fill('scene.delete');
  const row = rows(editor).first();
  await expect(row).toHaveAttribute('data-id', 'scene.delete');
  await expect(row).toHaveAttribute('data-disabled', 'true');
  await expect(row).toContainText(/Hierarchy/);
  await editor.keyboard.press('Enter');
  await expect(palette(editor)).toBeVisible(); // stays open, nothing ran
  await expect(editor.getByTestId('palette-status')).toContainText(/Hierarchy/);
  await editor.keyboard.press('Escape');
  await expect(editor.locator('.cm-content')).toBeFocused();
});

test('mouse: a row runs on click; recent entries come first when the query is empty', async ({
  hook,
}) => {
  const { editor } = hook;
  await openPalette(editor);
  await input(editor).fill('panic.set safe');
  await rows(editor).first().click();
  await expect.poll(() => panicMode(hook)).toBe('bypass');
  await openPalette(editor);
  await expect(rows(editor).first()).toHaveAttribute('data-id', 'panic.set');
  await input(editor).fill('panic.set off');
  await editor.keyboard.press('Enter');
  await expect.poll(() => panicMode(hook)).toBe('off');
});

test('Show layout: rows are >= 32 px; a 760 px wide window keeps the palette inside', async ({
  hook,
}) => {
  const { editor } = hook;
  await withLayout(editor, 'show', async () => {
    await openPalette(editor);
    const box = await rows(editor).first().boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(32);
    await editor.keyboard.press('Escape');
  });
  const was = await hook.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [width, height] = win.getContentSize() as [number, number];
    win.setContentSize(760, 900);
    return { width, height };
  });
  try {
    await expect.poll(() => editor.evaluate(() => window.innerWidth)).toBe(760);
    await waitDockForWidth(editor);
    await openPalette(editor);
    const dialog = await palette(editor).getByRole('dialog').boundingBox();
    expect(dialog!.x).toBeGreaterThanOrEqual(0);
    expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(760);
    await editor.keyboard.press('Escape');
  } finally {
    await hook.app.evaluate(({ BrowserWindow }, s) => {
      const win = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('role=editor'),
      )!;
      win.setContentSize(s.width, s.height);
    }, was);
    await expect.poll(() => editor.evaluate(() => window.innerWidth)).toBe(was.width);
    await waitDockForWidth(editor);
  }
});
