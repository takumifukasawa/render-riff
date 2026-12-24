// MS1: unsaved shader text is asked about in the editor's notice strip before a quit, a reload and a
// close of the editor window: Cancel keeps the app and the text, going on quits. A signal never waits.
// e2e apps are closed with edited text all the time, so main asks only with RENDER_RIFF_UNSAVED_ASK=1.
import type { ElectronApplication } from '@playwright/test';
import { expect, launchApp, test, BASE_GLSL } from './fixtures';

const quit = (app: ElectronApplication) => app.evaluate(({ app: a }) => a.quit());
/** What a click on a View item does while the editor window is focused. */
const clickView = (app: ElectronApplication, id: string) =>
  app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const editor = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('role=editor'),
    );
    if (!editor) throw new Error('no editor window');
    if (itemId === 'close') editor.close();
    else Menu.getApplicationMenu()!.getMenuItemById(itemId)!.click(undefined, editor);
  }, id);

async function launchWithEdit() {
  const launched = await launchApp({ env: { RENDER_RIFF_UNSAVED_ASK: '1' } });
  const { editor, app } = launched.hook;
  const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
  const text = editor.locator('.cm-content');
  await text.locator('.cm-line').first().click();
  await editor.keyboard.type('// not saved ');
  await expect
    .poll(() => editor.evaluate(() => window.__renderRiffTest!.functions!.dirty().length))
    .toBe(1);
  return { ...launched, editor, app, text, exited };
}

test('MS1: unsaved shader text: quit, reload and close ask; Cancel keeps app and text; going on quits', async () => {
  test.setTimeout(240_000);
  const r = await launchWithEdit();
  const notice = r.editor.locator('[data-slot="scene-notice"]');
  const cancel = async (when: string) => {
    await expect(notice).toContainText(/Unsaved shader edits \(.+\) will be lost when/);
    await expect(notice).toContainText(when);
    await r.editor.getByTestId('scene-notice-cancel').click();
    await expect(notice).toBeHidden();
    await expect(r.text).toContainText('// not saved');
  };
  try {
    await quit(r.app);
    await cancel('the app quits');
    await clickView(r.app, 'view-reload');
    await cancel('the editor reloads');
    await clickView(r.app, 'close');
    await cancel('the editor window closes');
    // the app still works: the cancelled quit ended nothing (the compiler host answers)
    const out = await r.hook.page.evaluate((t) => window.__renderRiffTest!.apply(t), BASE_GLSL);
    expect(out.status).toBe('applied');

    await quit(r.app);
    await expect(notice).toContainText('the app quits');
    await r.editor.getByTestId('scene-notice-ok').click();
    await r.exited;
  } finally {
    await r.close();
  }
});

test('MS1: a signal ends the app while the question is open', async () => {
  test.setTimeout(240_000);
  const r = await launchWithEdit();
  try {
    await quit(r.app);
    await expect(r.editor.locator('[data-slot="scene-notice"]')).toBeVisible();
    r.app.process().kill('SIGTERM');
    await r.exited;
  } finally {
    await r.close();
  }
});
