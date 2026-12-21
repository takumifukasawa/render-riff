// U04 (decision 0013): the header bar, the Console panel, the error strip and the latching panics.
//  - the header chips say their state in text (MIDI, output), in both layouts; decision 0042: no
//    iPhone chip while the link needs no look (capture.spec.ts has the error chip opening the panel)
//  - Blackout latches and releases (header button and Cmd/Ctrl+Shift+.): output pixels black, then
//    not; the simulation keeps running; Safe latches with Cmd/Ctrl+. (U08: the UI names of Black /
//    Bypass, each with a description)
//  - a compile error shows the strip ("last good still running") and a console line; fixing it
//    clears the strip
//  - U08: the error line is a fixed slot ("OK" when nothing fails): an error appearing / clearing
//    moves neither the dock nor the code editor, in both layouts; no transport in the header
//    (playback is in the iPhone panel)
//  - decision 0042 (replaces U09's Source chip): Window > Panels > iPhone (command `panel.show`)
//    opens the iPhone panel in both layouts (Show: beside the deck, no layout switch)
import type { Page } from '@playwright/test';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import type { Hook } from './fixtures';
import {
  PANIC_BLACKOUT_SHOW_PLAYWRIGHT,
  PANIC_BYPASS_SHOW_PLAYWRIGHT,
} from '../src/shared/panic-keys';
import type { HostStats } from '../src/renderer/src/host/render-host';
import { activateTab, dockBoxes, dockTab, menuShowPanel, toLayout } from './ui';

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
    await editor.locator('[data-testid="header-layout-production"]').click();
    await expect.poll(() => uiLayout(editor)).toBe('production');
  }
  try {
    await body();
  } finally {
    if (start !== 'production') {
      await editor.locator(`[data-testid="header-layout-${start}"]`).click();
      await expect.poll(() => uiLayout(editor)).toBe(start);
    }
  }
}

test('header: status chips show text in both layouts; no transport, no Source chip, no iPhone chip while the link is fine', async ({
  hook,
}) => {
  const { editor } = hook;
  const header = editor.getByTestId('header');
  await expect(header).toBeVisible();
  const check = async () => {
    // decision 0042: the iPhone chip only when the link needs a look (this app never linked)
    await expect(header.getByTestId('chip-iphone')).toHaveCount(0);
    await expect(header.getByTestId('chip-midi')).toHaveText(/^MIDI: \S/);
    // background mode: off-screen; the fps comes with the 4 Hz HUD tick
    await expect(header.getByTestId('chip-output')).toHaveText(
      /^Output: .+ · (windowed|fullscreen) · \d+ fps$/,
      { timeout: 10_000 },
    );
    // U08: no Play / Pause / Stop / Rec in the header; decision 0042: no Source chip either
    await expect(header.getByTestId('chip-source')).toHaveCount(0);
    for (const id of ['transport-play', 'transport-pause', 'transport-stop', 'transport-record'])
      await expect(header.getByTestId(id), id).toHaveCount(0);
    // U08: the panics are Safe / Blackout, each saying what it does
    const safe = header.getByTestId('panic-bypass');
    const blackout = header.getByTestId('panic-black');
    await expect(safe).toHaveText('Safe');
    await expect(blackout).toHaveText('Blackout');
    await expect(safe).toHaveAttribute(
      'data-tip',
      /^Safe, latching panic: user code and post effects off/,
    );
    await expect(safe).toHaveAttribute('aria-description', /user code and post effects off/);
    await expect(blackout).toHaveAttribute(
      'data-tip',
      /^Blackout, latching panic: the output goes black/,
    );
    await expect(blackout).toHaveAttribute('aria-description', /the output goes black/);
    await expect(safe).toHaveAccessibleDescription(/user code and post effects off/);
  };
  await expect(header).toHaveAttribute('data-variant', 'slim');
  await check();
  await inProduction(editor, async () => {
    await expect(header).toHaveAttribute('data-variant', 'full');
    await check();
    await expect(header.getByTestId('header-project')).toHaveText('Sample');
    await expect(editor.getByTestId('console')).toBeVisible();
  });
});

test('decision 0042: Window > Panels > iPhone opens the iPhone panel in both layouts', async ({
  hook,
}) => {
  const { editor } = hook;
  const panel = editor.locator('[data-slot="source-panel"]');
  // Show: not placed by default; the menu opens it beside the deck without a layout switch
  await expect(dockTab(editor, 'iPhone')).toHaveCount(0);
  try {
    await menuShowPanel(hook, 'source');
    await expect(panel).toBeVisible();
    await expect(dockTab(editor, 'iPhone')).toHaveClass(/dv-active-tab/);
    expect(await uiLayout(editor)).toBe('show');
    await expect(editor.getByTestId('show-deck')).toBeVisible();
    // decision 0042 §1: the link and Record are in the panel
    await expect(panel.getByTestId('source-link')).toBeVisible();
    await expect(panel.getByTestId('source-record')).toHaveText(/^(Record|Stop rec)$/);
  } finally {
    // leave the Show dock as found: close the iPhone tab again
    const tab = dockTab(editor, 'iPhone');
    if ((await tab.count()) > 0) await tab.locator('.dv-default-tab-action').click();
    await expect(dockTab(editor, 'iPhone')).toHaveCount(0);
  }
  // Production: the iPhone tab of the left group comes to the front
  await inProduction(editor, async () => {
    await activateTab(editor, 'Project');
    await expect(panel).toBeHidden();
    try {
      await menuShowPanel(hook, 'source');
      await expect(panel).toBeVisible();
      await expect(dockTab(editor, 'iPhone')).toHaveClass(/dv-active-tab/);
      expect(await uiLayout(editor)).toBe('production');
    } finally {
      await activateTab(editor, 'Project');
    }
  });
});

test('panic Blackout latches and releases (button and Cmd/Ctrl+Shift+.); the editor and the simulation keep running', async ({
  hook,
}) => {
  const { editor } = hook;
  const black = editor.getByTestId('panic-black');
  expect(await meanCanvas(hook)).toBeGreaterThan(0);

  await black.click();
  await expect.poll(() => panicMode(hook)).toBe('blackout');
  await expect(black).toHaveAttribute('aria-pressed', 'true');
  await expect(black).toHaveText('BLACKOUT ON');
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
  await expect(editor.getByTestId('panic-bypass')).toHaveText('SAFE ON');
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
    await expect(black).toHaveText('Blackout');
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

test('U08: the error line is a fixed slot: OK when fine, red on error, and nothing below moves (both layouts)', async ({
  hook,
}) => {
  const { editor } = hook;
  const line = editor.getByTestId('error-line');
  try {
    for (const layout of ['show', 'production'] as const) {
      await toLayout(editor, layout);
      expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
      await expect(line).toHaveAttribute('data-state', 'ok');
      const ok = editor.getByTestId('error-line-ok');
      await expect(ok).toHaveText('OK');
      // decision 0013: never under 11 px (the contrast of the muted token is a unit test)
      expect(
        await ok.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
      ).toBeGreaterThanOrEqual(11);
      const before = await dockBoxes(editor);
      expect(before['line'], layout).not.toBeNull();

      expect((await hook.apply(UNDEFINED_VAR_GLSL)).status).toBe('compile-failed');
      await expect(line).toHaveAttribute('data-state', 'error');
      await expect(editor.getByTestId('error-strip-message')).toHaveText(/acceleration\.glsl:\d+/);
      await expect(ok).toHaveCount(0);
      expect(await dockBoxes(editor), `${layout}: error`).toEqual(before);
      // the details open over the dock, not above it
      await editor.getByTestId('error-strip-details').click();
      await expect(editor.getByTestId('error-strip-details-panel')).toBeVisible();
      expect(await dockBoxes(editor), `${layout}: details`).toEqual(before);
      await editor.getByTestId('error-strip-details').click();
      await expect(editor.getByTestId('error-strip-details-panel')).toHaveCount(0);

      expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
      await expect(line).toHaveAttribute('data-state', 'ok');
      expect(await dockBoxes(editor), `${layout}: fixed`).toEqual(before);
    }
  } finally {
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await toLayout(editor, 'show');
  }
});

// F411: the Output chip's rate ticks with the 4 Hz HUD ("0 fps" -> "121 fps" -> "120 fps"). Its
// width followed the digits, and at the e2e window width that pushed the header's right group onto a
// second row and back: the whole dock moved 21 px under the pointer (hierarchy.spec dropped a dragged
// row on the row above). The rate keeps one width for 0..999, so the header and the dock stay put.
test('F411: a ticking fps never changes the chip width, the header height or the dock (both layouts)', async ({
  hook,
}) => {
  const { editor } = hook;
  const chip = editor.getByTestId('chip-output');
  try {
    for (const layout of ['show', 'production'] as const) {
      await toLayout(editor, layout);
      await expect(chip).toHaveText(/ · \d+ fps$/, { timeout: 10_000 });
      // one synchronous pass (no HUD render in between): write each rate into the DOM text that
      // holds the digits, measure, put the original back
      const rows = await chip.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
        const all = nodes.map((n) => n.data).join('');
        const m = /(\d+)(?= fps$)/.exec(all);
        if (!m) return null;
        let at = m.index;
        const node = nodes.find((n) =>
          at < n.data.length ? true : ((at -= n.data.length), false),
        )!;
        const original = node.data;
        const header = document.querySelector('[data-testid=header]')!;
        const line = document.querySelector('[data-testid=error-line]')!;
        const out: { rate: string; chip: number; header: number; line: number }[] = [];
        for (const rate of ['0', '7', '60', '88', '120', '121', '999']) {
          node.data = original.slice(0, at) + rate + original.slice(at + m[1]!.length);
          out.push({
            rate,
            chip: Math.round(el.getBoundingClientRect().width * 2) / 2,
            header: Math.round(header.getBoundingClientRect().height),
            line: Math.round(line.getBoundingClientRect().y),
          });
        }
        node.data = original;
        return out;
      });
      expect(rows, layout).not.toBeNull();
      const [first] = rows!;
      for (const r of rows!)
        expect({ ...r, rate: first!.rate }, `${layout}: ${r.rate} fps`).toEqual(first);
    }
  } finally {
    await toLayout(editor, 'show');
  }
});
