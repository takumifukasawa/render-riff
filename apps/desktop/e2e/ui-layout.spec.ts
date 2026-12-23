// U02 (decision 0013): the editor window's docking shell. F5 switches the named layouts Show <->
// Production (state on the root: `data-ui-layout`) without remounting the code editor; the layout
// is saved app-wide (`<userData>/ui-layout.json`) and restored on the next start; a corrupt file
// starts on the default (Production since U07). A closed tab stays closed after a restart (U07).
import { readFile, writeFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test } from './fixtures';
import { toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
const tab = (p: Page, title: string) => p.locator('.dv-tab', { hasText: title });
/** Optional: screenshots of both layouts (U02_SHOT=<dir>). */
const shot = process.env['U02_SHOT'];

test('F5 switches Show <-> Production; the code editor is not remounted', async ({ hook }) => {
  const { editor } = hook;
  await toLayout(editor, 'show'); // U07: the app starts in Production
  await expect(editor.locator('.cm-editor')).toHaveCount(1);
  await expect(tab(editor, 'Code')).toBeVisible();
  await expect(tab(editor, 'Deck')).toBeVisible(); // U06: the show deck under the stage
  await expect(tab(editor, 'Inspector')).toHaveCount(0); // U06: in Production only
  await expect(tab(editor, 'Controls')).toHaveCount(0); // U03: replaced by Inspector + Developer
  await expect(tab(editor, 'Developer')).toHaveCount(0); // no developer readouts in Show
  await expect(tab(editor, 'Hierarchy')).toHaveCount(0);
  // mark the live CodeMirror node: the same node must be shown after the switches
  await editor.evaluate(() => document.querySelector('.cm-editor')!.setAttribute('data-u02', '1'));
  const text = await editor.locator('.cm-content').textContent();
  if (shot) await editor.screenshot({ path: join(shot, 'u02-show.png') });

  // the key works while the code editor has focus (dispatched before CodeMirror)
  await editor.locator('.cm-content').click();
  await editor.keyboard.press('F5');
  await expect.poll(() => uiLayout(editor)).toBe('production');
  for (const t of ['Project', 'Hierarchy', 'Code', 'Scene view', 'Game view', 'Console'])
    await expect(tab(editor, t), t).toBeVisible();
  for (const t of ['Timeline', 'Developer', 'Inspector'])
    await expect(tab(editor, t), t).toBeVisible();
  await expect(tab(editor, 'Deck')).toHaveCount(0); // U06: Show only
  await expect(tab(editor, 'Controls')).toHaveCount(0);
  await expect(editor.locator('.cm-editor[data-u02="1"]')).toBeVisible();
  await expect(editor.locator('.cm-editor')).toHaveCount(1);
  expect(await editor.locator('.cm-content').textContent()).toBe(text);
  // the inspector is live; decision 0042: no capture bar under the code (Record is in the iPhone panel)
  await expect(editor.locator('[data-slot="inspector"]')).toBeVisible();
  await expect(editor.locator('[data-slot="capture-controls"]')).toHaveCount(0);
  // the stage's overlay / split toggle still works inside the Code panel
  const stage = () => editor.locator('[data-layout]').getAttribute('data-layout');
  const before = await stage();
  await editor.keyboard.press('Control+Shift+L');
  await expect.poll(stage).not.toBe(before);
  await editor.keyboard.press('Control+Shift+L');
  await expect.poll(stage).toBe(before);
  if (shot) await editor.screenshot({ path: join(shot, 'u02-production.png') });

  await editor.keyboard.press('F5');
  await expect.poll(() => uiLayout(editor)).toBe('show');
  await expect(tab(editor, 'Hierarchy')).toHaveCount(0);
  await expect(editor.locator('.cm-editor[data-u02="1"]')).toBeVisible();
});

test('the layout survives a restart; a corrupt layout file starts on the default', async () => {
  test.setTimeout(240_000);
  // our own user data dir (a launch without one deletes its temp dir on close)
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-u02-'));
  const file = join(userData, 'ui-layout.json');
  const savedActive = async () => {
    try {
      return (JSON.parse(await readFile(file, 'utf8')) as { active?: string }).active ?? null;
    } catch {
      return null;
    }
  };
  /** Launch on `userData`, run `body` with the editor page, quit. */
  const run = async (body: (editor: Page) => Promise<void>) => {
    const app = await launchApp({ userData });
    try {
      await body(app.hook.editor);
    } finally {
      await app.close();
    }
  };
  try {
    await run(async (editor) => {
      // first start (no file): Production (U07)
      await expect.poll(() => uiLayout(editor)).toBe('production');
      await expect(tab(editor, 'Hierarchy')).toBeVisible();
      // close the Console tab (U07): saved with the layout as closed
      await tab(editor, 'Console').locator('.dv-default-tab-action').click();
      await expect(tab(editor, 'Console')).toHaveCount(0);
      await editor.keyboard.press('F5');
      await expect.poll(() => uiLayout(editor)).toBe('show');
      await expect.poll(savedActive).toBe('show'); // saved (debounced) app-wide by main
    });
    await run(async (editor) => {
      await expect.poll(() => uiLayout(editor)).toBe('show');
      await editor.keyboard.press('F5');
      await expect.poll(() => uiLayout(editor)).toBe('production');
      // the saved Production dock (without the closed Console) is used, not the default
      await expect(tab(editor, 'Hierarchy')).toBeVisible();
      await expect(tab(editor, 'Timeline')).toBeVisible();
      await expect(tab(editor, 'Console')).toHaveCount(0);
      await expect.poll(savedActive).toBe('production');
      // MD1: quit right after the switch, inside the save's debounce: main asks for the save (the
      // page's own pagehide flush, which can be too late, is kept out)
      await editor.evaluate(() =>
        window.addEventListener('pagehide', (e) => e.stopImmediatePropagation(), true),
      );
      await editor.keyboard.press('F5');
    });
    expect(await savedActive()).toBe('show');
    await writeFile(file, '{ not json');
    await run(async (editor) => {
      await expect.poll(() => uiLayout(editor)).toBe('production');
      await expect(tab(editor, 'Console')).toBeVisible(); // the default again
      await expect(editor.locator('.cm-editor')).toHaveCount(1);
    });
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
