// U04 (decision 0013): the header bar, the Console panel, the error strip and the latching panics.
//  - the header chips say their state in text (iPhone, MIDI, output), in both layouts
//  - Black latches and releases (header button and Cmd/Ctrl+Shift+.): output pixels black, then
//    not; the simulation keeps running; Bypass latches with Cmd/Ctrl+.
//  - a compile error shows the strip ("last good still running") and a console line; fixing it
//    clears the strip
import type { Page } from '@playwright/test';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import type { Hook } from './fixtures';
import {
  PANIC_BLACKOUT_SHOW_PLAYWRIGHT,
  PANIC_BYPASS_SHOW_PLAYWRIGHT,
} from '../src/shared/panic-keys';
import type { HostStats } from '../src/renderer/src/host/render-host';
import { toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

// U07: the app starts in Production; these tests start from Show (the slim header, the strip
// above the code) and switch to Production where they say so
test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'show');
});

const uiLayout = (p: Page) => p.locator('[data-ui-layout]').getAttribute('data-ui-layout');
const panicMode = async (h: Hook): Promise<HostStats['panic']> =>
  (await h.page.evaluate(() => window.__renderRiffTest!.graph.failure.stats())).panic;
const meanCanvas = async (h: Hook) =>
  (await h.page.evaluate(() => window.__renderRiffTest!.graph.compareCanvas('stage1', 'stage1')))
    .meanCanvas;

/** Run `body` in the Production layout, then go back to the layout the test found. */
async function inProduction(editor: Page, body: () => Promise<void>) {
  const start = await uiLayout(editor);
  if (start !== 'production') {
    await editor.locator('[data-testid="header-layout"]').click();
    await expect.poll(() => uiLayout(editor)).toBe('production');
  }
  try {
    await body();
  } finally {
    if (start !== 'production') {
      await editor.locator('[data-testid="header-layout"]').click();
      await expect.poll(() => uiLayout(editor)).toBe(start);
    }
  }
}

test('header: status chips show text in both layouts; record is a disabled placeholder', async ({
  hook,
}) => {
  const { editor } = hook;
  const header = editor.getByTestId('header');
  await expect(header).toBeVisible();
  const check = async () => {
    await expect(header.getByTestId('chip-iphone')).toHaveText(/^iPhone: \S/);
    await expect(header.getByTestId('chip-midi')).toHaveText(/^MIDI: \S/);
    // background mode: off-screen; the fps comes with the 4 Hz HUD tick
    await expect(header.getByTestId('chip-output')).toHaveText(
      /^Output: .+ · (windowed|fullscreen) · \d+ fps$/,
      { timeout: 10_000 },
    );
    await expect(header.getByTestId('panic-bypass')).toHaveText('Bypass');
    await expect(header.getByTestId('panic-black')).toHaveText('Black');
    await expect(header.getByTestId('transport-state')).toHaveText('stopped');
  };
  await expect(header).toHaveAttribute('data-variant', 'slim');
  await check();
  await inProduction(editor, async () => {
    await expect(header).toHaveAttribute('data-variant', 'full');
    await check();
    await expect(header.getByTestId('header-project')).toHaveText(/^sketches\//);
    await expect(header.getByTestId('transport-record')).toBeDisabled();
    await expect(editor.getByTestId('console')).toBeVisible();
  });
});

test('panic Black latches and releases (button and Cmd/Ctrl+Shift+.); the editor and the simulation keep running', async ({
  hook,
}) => {
  const { editor } = hook;
  const black = editor.getByTestId('panic-black');
  expect(await meanCanvas(hook)).toBeGreaterThan(0);

  await black.click();
  await expect.poll(() => panicMode(hook)).toBe('blackout');
  await expect(black).toHaveAttribute('aria-pressed', 'true');
  await expect(black).toHaveText('BLACK ON');
  await hook.waitFrames(3);
  expect(await meanCanvas(hook)).toBe(0);
  const a = await hook.particles(8);
  await hook.waitFrames(10);
  expect(await hook.particles(8)).not.toEqual(a); // the pipeline did not stop
  await expect(editor.locator('.cm-editor')).toBeVisible(); // the editor is untouched
  await hook.waitFrames(5);
  expect(await meanCanvas(hook)).toBe(0); // latched: still black without holding anything

  await black.click(); // release
  await expect.poll(() => panicMode(hook)).toBe('off');
  await expect(black).toHaveAttribute('aria-pressed', 'false');
  await hook.waitFrames(3);
  expect(await meanCanvas(hook)).toBeGreaterThan(0);

  // the show keys: Cmd/Ctrl+Shift+. black, Cmd/Ctrl+. bypass (also with the code editor focused)
  await editor.locator('.cm-content').click();
  const code = await editor.locator('.cm-content').textContent();
  await editor.keyboard.press(PANIC_BLACKOUT_SHOW_PLAYWRIGHT);
  await expect.poll(() => panicMode(hook)).toBe('blackout');
  await hook.waitFrames(3);
  expect(await meanCanvas(hook)).toBe(0);
  await editor.keyboard.press(PANIC_BLACKOUT_SHOW_PLAYWRIGHT);
  await expect.poll(() => panicMode(hook)).toBe('off');
  await hook.waitFrames(3);
  expect(await meanCanvas(hook)).toBeGreaterThan(0);
  await editor.keyboard.press(PANIC_BYPASS_SHOW_PLAYWRIGHT);
  await expect.poll(() => panicMode(hook)).toBe('bypass');
  await expect(editor.getByTestId('panic-bypass')).toHaveText('BYPASS ON');
  await editor.keyboard.press(PANIC_BYPASS_SHOW_PLAYWRIGHT);
  await expect.poll(() => panicMode(hook)).toBe('off');
  // the code was not changed by the keys
  expect(await editor.locator('.cm-content').textContent()).toBe(code);
});

test('V02: panics latch: a held key (auto-repeat) does not flip them; two quick clicks are on then off', async ({
  hook,
}) => {
  const { editor } = hook;
  const black = editor.getByTestId('panic-black');
  /** Key auto-repeat as the OS sends it while Cmd/Ctrl+Shift+. is held. */
  const repeats = (n: number) =>
    editor.evaluate((count) => {
      for (let i = 0; i < count; i++)
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: '>',
            code: 'Period',
            ctrlKey: true,
            shiftKey: true,
            repeat: true,
            bubbles: true,
            cancelable: true,
          }),
        );
    }, n);
  try {
    await editor.keyboard.down('Control');
    await editor.keyboard.down('Shift');
    await editor.keyboard.down('Period'); // the first keydown latches Black
    await repeats(7); // an odd count: as toggles they would leave it off
    await editor.keyboard.up('Period');
    await editor.keyboard.up('Shift');
    await editor.keyboard.up('Control');
    await expect.poll(() => panicMode(hook)).toBe('blackout');
    await hook.waitFrames(5);
    expect(await panicMode(hook)).toBe('blackout');
    await expect(black).toHaveAttribute('aria-pressed', 'true');

    // release, then two clicks faster than the HUD (250 ms): on, then off, as the button shows
    await black.click();
    await expect.poll(() => panicMode(hook)).toBe('off');
    await black.click();
    await expect(black).toHaveAttribute('aria-pressed', 'true'); // at once, before the HUD
    await black.click();
    await expect(black).toHaveAttribute('aria-pressed', 'false');
    await hook.waitFrames(5);
    await expect.poll(() => panicMode(hook)).toBe('off');
    await expect(black).toHaveText('Black');
  } finally {
    await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('off'));
  }
});

test('a compile error shows the error strip and a console line; fixing it clears the strip', async ({
  hook,
}) => {
  const { editor } = hook;
  const strip = editor.getByTestId('error-strip');
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
  await expect(strip).toHaveCount(0);

  const bad = await hook.apply(UNDEFINED_VAR_GLSL);
  expect(bad.status).toBe('compile-failed');
  // Show layout: the strip is above the code
  await expect(strip).toBeVisible();
  await expect(strip.getByTestId('error-strip-message')).toHaveText(/acceleration\.glsl:\d+ .+/);
  await expect(strip.getByTestId('error-strip-last-good')).toHaveText('last good still running');
  const stripBox = await strip.boundingBox();
  const codeBox = await editor.locator('.cm-editor').boundingBox();
  expect(stripBox!.y + stripBox!.height).toBeLessThanOrEqual(codeBox!.y + 1);

  await inProduction(editor, async () => {
    await expect(strip).toBeVisible(); // both layouts
    const line = editor
      .getByTestId('console-line')
      .filter({ hasText: /acceleration\.glsl:\d+/ })
      .last();
    await expect(line).toHaveAttribute('data-level', 'error');
    await expect(line).toHaveAttribute('data-source', 'compile');
    await expect(line).toContainText('ERROR');
  });

  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
  await expect(strip).toHaveCount(0);
  await inProduction(editor, async () => {
    await expect(
      editor.getByTestId('console-line').filter({ hasText: 'errors cleared' }).last(),
    ).toBeVisible();
    // Clear empties the console
    await editor.getByTestId('console-clear').click();
    await expect(editor.getByTestId('console-line')).toHaveCount(0);
  });
});
