// Stage-1 operator UX (docs/spec/lidar-livecoding.md): Cmd+S save without apply, external file
// change reload, Cmd+Shift+L layout toggle, Cmd+1..9 preset switch. Real keyboard input against
// the built app. The dev app reads/writes <repo>/sketches/default/acceleration.glsl, so the file
// is backed up before and restored after every test.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { BASE_GLSL, FAST_GLSL, expect, test } from './fixtures';

const sketchFile = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../sketches/default/acceleration.glsl',
);

test.describe.configure({ mode: 'serial' });

/**
 * Drain the sketch-file watcher before a test starts. Earlier writes (the previous test's restore,
 * another spec's restore) are debounced 100 ms and compared with the last content the watcher saw,
 * so their event can land inside the next test and replace its notice / swallow its own write as an
 * echo. Two writes of distinct text, each awaited on the app's own observable reload (the editor
 * showing it), collapse every pending event into one the editor has already processed.
 */
async function settleWatcher(page: Page) {
  const editor = page.locator('.cm-content');
  await writeFile(sketchFile, `${BASE_GLSL}\n// sync-a\n`);
  await expect(editor).toContainText('// sync-a', { timeout: 10_000 });
  await writeFile(sketchFile, BASE_GLSL);
  await expect(editor).not.toContainText('// sync-a', { timeout: 10_000 });
}

let original = '';
test.beforeEach(async ({ hook }) => {
  original = await readFile(sketchFile, 'utf8');
  // Known applied state, and the editor adopts BASE_GLSL as its clean (loaded) text.
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
  await hook.waitFrames(5);
  await settleWatcher(hook.page);
});
test.afterEach(async () => {
  await writeFile(sketchFile, original);
});

test('Cmd+S saves the file without applying', async ({ hook }) => {
  const { page } = hook;
  const revBefore = (await hook.stats()).computeRevision;

  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(FAST_GLSL);
  await page.keyboard.press('Meta+s');

  await expect.poll(() => readFile(sketchFile, 'utf8'), { timeout: 10_000 }).toBe(FAST_GLSL);
  await expect(page.locator('[data-slot="notice"]')).toHaveText('Saved');
  await hook.waitFrames(10);
  expect((await hook.stats()).computeRevision).toBe(revBefore);
});

test('an external file change reloads a clean editor without applying', async ({ hook }) => {
  const { page } = hook;
  const revBefore = (await hook.stats()).computeRevision;

  await writeFile(sketchFile, FAST_GLSL);

  await expect(page.locator('.cm-content')).toContainText('* 4.0', { timeout: 10_000 });
  await expect(page.locator('[data-slot="notice"]')).toHaveText('Reloaded from disk');
  await hook.waitFrames(10);
  expect((await hook.stats()).computeRevision).toBe(revBefore);
});

test('Cmd+Shift+L toggles the layout', async ({ hook }) => {
  const { page } = hook;
  const layout = () => page.locator('[data-layout]').getAttribute('data-layout');
  const start = await layout();
  expect(['overlay', 'split']).toContain(start);
  await page.keyboard.press('Meta+Shift+L');
  await expect.poll(layout).not.toBe(start);
  await page.keyboard.press('Meta+Shift+L');
  await expect.poll(layout).toBe(start);
});

test('Cmd+2 switches the look preset (CSS vars on the document root change)', async ({ hook }) => {
  const { page } = hook;
  const fontSize = () =>
    page.evaluate(() => document.documentElement.style.getPropertyValue('--vj-font-size'));
  await page.keyboard.press('Meta+1');
  await expect.poll(fontSize).toBe('16px');
  await page.keyboard.press('Meta+2');
  await expect.poll(fontSize).toBe('12px');
  await page.keyboard.press('Meta+1'); // leave the persisted preset at the default
  await expect.poll(fontSize).toBe('16px');
});
