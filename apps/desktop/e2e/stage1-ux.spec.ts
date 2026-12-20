// Stage-1 operator UX (docs/spec/lidar-livecoding.md): Cmd+S save without apply, external file
// change reload, Cmd+Shift+L layout toggle, Cmd+1..9 preset switch. Real keyboard input against
// the built app. The app runs on a temp sketch root (hook.sketchRoot, seeded from the tracked
// sketches/), so the repo tree is never written; the file is still reset after every test so the
// tests stay independent.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { BASE_GLSL, FAST_GLSL, UNDEFINED_VAR_GLSL, expect, test } from './fixtures';

let sketchFile = '';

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
  sketchFile = join(hook.sketchRoot, 'default/acceleration.glsl');
  original = await readFile(sketchFile, 'utf8');
  // Known applied state, and the editor adopts BASE_GLSL as its clean (loaded) text.
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
  await hook.waitFrames(5);
  await settleWatcher(hook.editor);
});
test.afterEach(async ({ hook }) => {
  await writeFile(sketchFile, original);
  // Wait for the editor to adopt the restored text: the watcher event is debounced (100 ms) and
  // would otherwise land inside the next spec of the shared app (ui-layout.spec read the editor
  // text while it swapped back to the default sketch: UIF5).
  const head = original
    .split('\n')
    .find((l) => l.trim() !== '')
    ?.trim();
  if (head)
    await expect(hook.editor.locator('.cm-content')).toContainText(head, { timeout: 10_000 });
});

test('Cmd+S saves the file without applying', async ({ hook }) => {
  const { editor: page } = hook;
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
  const { editor: page } = hook;
  const revBefore = (await hook.stats()).computeRevision;

  await writeFile(sketchFile, FAST_GLSL);

  await expect(page.locator('.cm-content')).toContainText('* 4.0', { timeout: 10_000 });
  await expect(page.locator('[data-slot="notice"]')).toHaveText('Reloaded from disk');
  await hook.waitFrames(10);
  expect((await hook.stats()).computeRevision).toBe(revBefore);
});

test('Cmd+Shift+L toggles the layout', async ({ hook }) => {
  const { editor: page } = hook;
  const layout = () => page.locator('[data-layout]').getAttribute('data-layout');
  const start = await layout();
  expect(['overlay', 'split']).toContain(start);
  await page.keyboard.press('Meta+Shift+L');
  await expect.poll(layout).not.toBe(start);
  await page.keyboard.press('Meta+Shift+L');
  await expect.poll(layout).toBe(start);
});

test('Cmd/Ctrl+1..9 do not switch the look any more (UI09: no show cues)', async ({ hook }) => {
  const { editor: page } = hook;
  const fontSize = () =>
    page.evaluate(() => document.documentElement.style.getPropertyValue('--vj-font-size'));
  await expect.poll(fontSize).toBe('12px'); // Dense: the project's default look
  await page.keyboard.press('Meta+1');
  await page.keyboard.press('Meta+3');
  await page.keyboard.press('Control+1');
  await page.waitForTimeout(300);
  expect(await fontSize()).toBe('12px');
});

test('after the compiler crash cap, "Restart compiler" recovers the apply path', async ({
  hook,
}) => {
  const { editor: page } = hook;
  await hook.forceCompilerCap();
  const down = await hook.apply(FAST_GLSL);
  expect(down.status).toBe('host-error');
  const button = page.locator('[data-slot="restart-compiler"]');
  await expect(button).toBeVisible();
  await expect(button).toHaveText('Restart compiler');

  await button.click();
  // The restart re-applies the editor's text: the diagnostics clear and applies work again.
  await expect(button).toHaveCount(0, { timeout: 20_000 });
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
});

test('an error underline (CodeMirror data: SVG) raises no Content-Security-Policy violation', async ({
  hook,
}) => {
  const { editor: page } = hook;
  await page.evaluate(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI.slice(0, 40)}`),
    );
  });
  await hook.apply(UNDEFINED_VAR_GLSL);
  await expect.poll(() => hook.underlines().then((u) => u.length)).toBeGreaterThan(0);
  await hook.apply(BASE_GLSL);
  const events = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  expect(events).toEqual([]);
  // The violation is not always echoed to the console: the DOM event above is the authority.
  const csp = hook.consoleLog.filter((l) =>
    /content security policy|violates the following/i.test(l),
  );
  expect(csp).toEqual([]);
});
