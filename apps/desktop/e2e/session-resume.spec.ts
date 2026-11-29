// P403 (decision 0015 addendum Q83 / Q85): live param values survive an output-window-only
// reload while the app keeps running (main's session memory), and never an app start.
//  - a palette `param.set` (the MIDI path) moves bloom / tonemap live; reloading the output
//    window brings them back (no undo step, the scene keeps its authored value);
//  - the output renderer crashing (main reloads it, T411) brings them back too;
//  - a fresh app on the same user data starts from the authored values (P402).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, lastGoodFileOf, launchApp, test, type Hook } from './fixtures';

test.describe.configure({ mode: 'serial' });

const editorState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const post = (h: Hook) =>
  h.page.evaluate(() => window.__renderRiffTest!.graph.failure.postValues());

/** The output page as main sees it (Playwright's page object is stale after a renderer crash). */
const postViaMain = (h: Hook): Promise<Record<string, unknown> | null> =>
  h.app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=output'),
    );
    if (!w || w.webContents.isCrashed() || w.webContents.isLoading()) return null;
    try {
      return (await w.webContents.executeJavaScript(
        'window.__renderRiffTest?.graph?.failure?.postValues() ?? null',
      )) as Record<string, unknown> | null;
    } catch {
      return null;
    }
  });

async function palette(h: Hook, text: string): Promise<void> {
  await h.editor.locator('.cm-content').click();
  await h.editor.keyboard.press('Control+K');
  await expect(h.editor.getByTestId('palette-input')).toBeFocused();
  await h.editor.getByTestId('palette-input').fill(text);
  await h.editor.keyboard.press('Enter');
}

test('output reload / renderer crash resume the live values; a new app starts authored', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-p403-'));
  let authored: Record<string, unknown>;
  try {
    const first = await launchApp({ userData });
    try {
      const h = first.hook;
      await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
      await expect
        .poll(async () => (await editorState(h.editor))?.origin, { timeout: 30_000 })
        .toBeTruthy();
      authored = await post(h);
      const steps = (await editorState(h.editor))!.undoDepth!;
      expect(authored['bloom.intensity']).not.toBe(4);

      await palette(h, 'bloom.intensity 4');
      await expect.poll(async () => (await post(h))['bloom.intensity']).toBe(4);
      await palette(h, 'tonemap.exposure 2');
      await expect.poll(async () => (await post(h))['tonemap.exposure']).toBe(2);
      await h.page.waitForTimeout(800); // the values reach main (<= 4 Hz)

      // 1. the output window is reloaded
      await h.page.reload();
      await h.page.waitForFunction(() => window.__renderRiffTest?.lastGood !== undefined, null, {
        timeout: 90_000,
      });
      await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
      await expect
        .poll(async () => (await post(h))['bloom.intensity'], { timeout: 30_000 })
        .toBe(4);
      expect((await post(h))['tonemap.exposure']).toBe(2);
      // no undo step, no scene write: the scene keeps its authored value
      expect((await editorState(h.editor))!.undoDepth).toBe(steps);
      expect(h.consoleLog.join('\n')).toContain('session values resumed');

      // a move after the reload goes on being kept: 4 -> 5, then the renderer crashes
      await palette(h, 'bloom.intensity 5');
      await expect.poll(async () => (await post(h))['bloom.intensity']).toBe(5);
      await h.page.waitForTimeout(800);
      await h.app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) =>
          x.webContents.getURL().includes('role=output'),
        );
        w!.webContents.forcefullyCrashRenderer();
      });
      // main reloads it (T411); the new page resumes the values
      await expect
        .poll(async () => (await postViaMain(h))?.['bloom.intensity'], {
          timeout: 90_000,
          intervals: [500],
        })
        .toBe(5);
      expect((await postViaMain(h))?.['tonemap.exposure']).toBe(2);
      expect((await editorState(h.editor))!.undoDepth).toBe(steps);

      // the restore at the start of this page must be stable before the app quits
      await expect
        .poll(
          () =>
            (
              JSON.parse(readFileSync(lastGoodFileOf(userData, h.sketchRoot), 'utf8')) as {
                restoring?: true;
              }
            ).restoring,
          { timeout: 30_000 },
        )
        .toBeUndefined();
    } finally {
      await first.close();
    }

    // 2. a fresh app on the same user data: the authored values, not the live ones
    const second = await launchApp({ userData });
    try {
      const h = second.hook;
      await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
      await expect
        .poll(async () => (await post(h))['bloom.intensity'], { timeout: 30_000 })
        .toBe(authored['bloom.intensity']);
      expect((await post(h))['tonemap.exposure']).toBe(authored['tonemap.exposure']);
      expect(h.consoleLog.join('\n')).not.toContain('session values resumed');
    } finally {
      await second.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
