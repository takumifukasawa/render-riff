// U06 (decision 0013 "Show"): the Show layout's performance deck under the stage, in place of the
// inspector strip. MIDI fader banks A / B generated from the params MIDI bindings (+ Learn through
// the existing `midi.learn` path), editor look buttons (the same command as Cmd/Ctrl+1..9), the
// output state, and reserved (disabled, labelled) places for later stages. Show sizes: targets
// >= 32 px, text >= 12 px; the deck never overflows horizontally (1440 and 760 px editor width).
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test, type Hook } from './fixtures';
import { dockTab, menuShowPanel, toLayout, uiLayout } from './ui';

test.describe.configure({ mode: 'serial' });

/** Optional: screenshots of the Show layout at both widths (U06_SHOT=<dir>). */
const shot = process.env['U06_SHOT'];

const deck = (p: Page) => p.getByTestId('show-deck');
const fader = (p: Page, slot: number) => deck(p).getByTestId(`deck-fader-${slot}`);
const label = (p: Page, slot: number) => deck(p).getByTestId(`deck-fader-label-${slot}`);

/** Editor window content width (main process): sets it, returns the previous one. */
async function setEditorWidth(hook: Hook, width: number | null): Promise<number> {
  return hook.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [cw, ch] = win.getContentSize() as [number, number];
    if (w !== null) win.setContentSize(w, ch);
    return cw;
  }, width);
}

/** Sets the editor window content size (main process). */
async function setEditorSize(hook: Hook, size: [number, number]): Promise<void> {
  await hook.app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    win.setContentSize(s[0], s[1]);
  }, size);
}

test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'show');
  await expect(deck(hook.editor)).toBeVisible();
});

test('the deck shows bank A: one fader per slot 1-8 with its bound param label, value and CC', async ({
  hook,
}) => {
  const { editor } = hook;
  await expect(deck(editor).getByTestId('deck-bank-A')).toHaveAttribute('aria-pressed', 'true');
  await expect(deck(editor).locator('[data-testid^="deck-fader-label-"]')).toHaveCount(8);
  for (let i = 0; i < 8; i++) await expect(fader(editor, i), `slot ${i + 1}`).toBeVisible();
  await expect(fader(editor, 8)).toHaveCount(0);
  // midi/targets.config.json slots 0..7, labelled with the params' declared labels
  await expect(label(editor, 0)).toHaveText('pointcloud Throttle');
  await expect(fader(editor, 0)).toHaveAttribute('data-param', 'vfx.pointcloud.throttle');
  await expect(label(editor, 1)).toHaveText('person opacity');
  await expect(label(editor, 2)).toHaveText('background opacity');
  await expect(label(editor, 7)).toHaveText('field on');
  // the slot number, its CC (default nanoKONTROL2 mapping: knobs CC 16..23) and the value
  await expect(fader(editor, 0)).toContainText('ch1 cc16');
  await expect(fader(editor, 0).locator('[data-slot="fader-slot"]')).toHaveText('1');
  await expect(fader(editor, 0)).toContainText(/\d+%/);
  await expect(fader(editor, 0).getByRole('meter')).toHaveAttribute('aria-valuenow', /^\d+$/);
});

test('the bank switch shows bank B (slots 9-16) and back', async ({ hook }) => {
  const { editor } = hook;
  const b = deck(editor).getByTestId('deck-bank-B');
  try {
    await b.click();
    await expect(b).toHaveAttribute('aria-pressed', 'true');
    await expect(deck(editor).getByTestId('deck-bank-A')).toHaveAttribute('aria-pressed', 'false');
    await expect(fader(editor, 0)).toHaveCount(0);
    for (let i = 8; i < 16; i++) await expect(fader(editor, i), `slot ${i + 1}`).toBeVisible();
    await expect(label(editor, 8)).toHaveText('crop offset');
    await expect(fader(editor, 8)).toContainText('ch1 cc0');
    await expect(label(editor, 11)).toHaveText('panic');
    await expect(label(editor, 12)).toHaveText('unbound');
  } finally {
    await deck(editor).getByTestId('deck-bank-A').click();
  }
  await expect(fader(editor, 0)).toBeVisible();
});

test('Learn arms the faders; a fader then starts MIDI learn for its slot; Learn again cancels', async ({
  hook,
}) => {
  const { editor } = hook;
  const learn = deck(editor).getByTestId('deck-learn');
  await expect(learn).toHaveAttribute('aria-pressed', 'false');
  await expect(fader(editor, 2)).toBeDisabled(); // not armed: a click does nothing
  try {
    await learn.click();
    await expect(learn).toHaveAttribute('aria-pressed', 'true');
    await fader(editor, 2).click();
    // the output side's MIDI input reports the learning slot back (`midi.state`)
    await expect(fader(editor, 2)).toHaveAttribute('aria-pressed', 'true');
    await expect(fader(editor, 2)).toContainText('learning');
  } finally {
    if ((await learn.getAttribute('aria-pressed')) === 'true') await learn.click();
  }
  await expect(learn).toHaveAttribute('aria-pressed', 'false');
  await expect(fader(editor, 2)).toHaveAttribute('aria-pressed', 'false');
});

test('V02: leaving Show cancels Learn (armed deck and the slot being learnt)', async ({ hook }) => {
  const { editor } = hook;
  const learn = deck(editor).getByTestId('deck-learn');
  try {
    await learn.click();
    await fader(editor, 3).click();
    await expect(fader(editor, 3)).toHaveAttribute('aria-pressed', 'true');
    await toLayout(editor, 'production');
    await toLayout(editor, 'show');
    // the next MIDI CC must not bind slot 4 while the user is in Production
    await expect(fader(editor, 3)).toHaveAttribute('aria-pressed', 'false');
    await expect(learn).toHaveAttribute('aria-pressed', 'false');
    await expect(fader(editor, 3)).toBeDisabled();
  } finally {
    if ((await fader(editor, 3).getAttribute('aria-pressed')) === 'true')
      await fader(editor, 3).click();
    if ((await learn.getAttribute('aria-pressed')) === 'true') await learn.click();
  }
});

test('an editor look button changes the look like Cmd/Ctrl+2 (command look.preset)', async ({
  hook,
}) => {
  const { editor } = hook;
  const fontSize = () =>
    editor.evaluate(() => document.documentElement.style.getPropertyValue('--vj-font-size'));
  const dense = deck(editor).getByTestId('deck-look-dense');
  const clear = deck(editor).getByTestId('deck-look-clear');
  const project = deck(editor).getByTestId('deck-look-project');
  await expect(dense).toHaveAttribute('data-tip', /Cmd\/Ctrl\+2/);
  await clear.click();
  await expect.poll(fontSize).toBe('16px');
  try {
    await dense.click();
    await expect.poll(fontSize).toBe('12px'); // the Dense preset, as Cmd/Ctrl+2 sets it
    await expect(dense).toHaveAttribute('aria-pressed', 'true');
    await expect(clear).toHaveAttribute('aria-pressed', 'false');
    // and the key drives the same state the buttons show
    await editor.keyboard.press('ControlOrMeta+1');
    await expect(clear).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await project.click(); // UI06: back to the project's own look (the presets are session cues)
  }
  await expect.poll(fontSize).toBe('12px'); // the project's look is Dense unless edited
  await expect(project).toHaveAttribute('aria-pressed', 'true');
});

test('reserved places (set list / Go, BPM / Tap, audio level, elapsed) are disabled and labelled', async ({
  hook,
}) => {
  const { editor } = hook;
  const want: Record<string, RegExp> = {
    setlist: /Set list/,
    bpm: /BPM/,
    audio: /Audio level/,
    elapsed: /Elapsed/,
  };
  for (const [id, text] of Object.entries(want)) {
    const r = deck(editor).getByTestId(`deck-reserved-${id}`);
    await expect(r, id).toBeDisabled();
    await expect(r, id).toHaveText(text);
    await expect(r, id).toHaveAttribute('data-tip', /later/);
  }
  await expect(deck(editor).getByTestId('deck-reserved-setlist')).toHaveAttribute(
    'data-tip',
    /Option\+1\.\.9.*Enter/,
  );
  // the output state (from the placement + the HUD fps), and no second copy of the panics
  await expect(deck(editor).getByTestId('deck-output-state')).toContainText(/windowed|fullscreen/);
  await expect(deck(editor).getByTestId('panic-bypass')).toHaveCount(0);
  await expect(deck(editor).getByTestId('panic-black')).toHaveCount(0);
});

test('Show sizes: deck targets >= 32 px, deck text >= 12 px', async ({ hook }) => {
  const { editor } = hook;
  const bad = await deck(editor).evaluate((root) => {
    const small: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('button')) {
      const r = el.getBoundingClientRect();
      if (r.height < 32 || r.width < 32)
        small.push(`${el.dataset['testid'] ?? el.textContent}: ${r.width}x${r.height}`);
    }
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      const hasText = [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
      );
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (hasText && px < 12) small.push(`text "${el.textContent}": ${px}px`);
    }
    return small;
  });
  expect(bad).toEqual([]);
});

/**
 * Parts of the Show window whose sizes other review-fix tasks own (V02 wrote this test over the
 * whole window): remove a row when its task has landed. Never add one to make a failure pass.
 */
const SIZED_ELSEWHERE: readonly { selector: string; owner: string }[] = [];

/** Every visible target of the Show window under 32 x 32 px (V02), `SIZED_ELSEWHERE` skipped. */
function smallTargets(editor: Page): Promise<string[]> {
  return editor.evaluate(
    (skip) => {
      const small: string[] = [];
      const targets = document.querySelectorAll<HTMLElement>(
        'button, select, input, textarea, a[href], [role="tab"], [role="button"]',
      );
      for (const el of targets) {
        if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        if (el.closest('[aria-hidden="true"]')) continue; // measuring copies
        if (skip.some((sel) => el.closest(sel))) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.height < 32 || r.width < 32)
          small.push(
            `${el.dataset['testid'] ?? el.getAttribute('aria-label') ?? el.textContent?.trim()}: ${Math.round(r.width)}x${Math.round(r.height)}`,
          );
      }
      return small;
    },
    SIZED_ELSEWHERE.map((x) => x.selector),
  );
}

test('V02: Show sizes: every target of the Show window (header, code panel, deck) >= 32 px', async ({
  hook,
}) => {
  const { editor } = hook;
  await expect(editor.getByTestId('header')).toHaveAttribute('data-variant', 'slim');
  expect(await smallTargets(editor)).toEqual([]);
  // the layout switch and the panics are counted (not skipped as invisible); U08: the transport
  // left the header for the Source panel
  for (const id of ['header-layout', 'panic-bypass', 'panic-black'])
    expect((await editor.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(32);
});

test('U08: Window > Panels > Source opens it in Show (beside the deck, no layout switch), targets >= 32 px', async ({
  hook,
}) => {
  const { editor } = hook;
  const panel = editor.locator('[data-slot="source-panel"]');
  // Show does not place it by default
  await expect(dockTab(editor, 'Source')).toHaveCount(0);
  try {
    await menuShowPanel(hook, 'source');
    await expect(panel).toBeVisible();
    expect(await uiLayout(editor)).toBe('show');
    await expect(deck(editor)).toBeVisible();
    // beside the deck: same row band, to its right
    const d = (await deck(editor).boundingBox())!;
    const p = (await panel.boundingBox())!;
    expect(p.x).toBeGreaterThanOrEqual(d.x + d.width - 1);
    expect(p.y + p.height).toBeGreaterThan(d.y);
    for (const id of ['source-input-live', 'source-input-clip', 'source-input-none'])
      await expect(panel.getByTestId(id), id).toBeVisible();
    await expect(panel.getByTestId('source-play')).toBeVisible();
    expect(await smallTargets(editor)).toEqual([]);
  } finally {
    // leave the Show dock as found: close the Source tab again
    const tab = dockTab(editor, 'Source');
    if ((await tab.count()) > 0) await tab.locator('.dv-default-tab-action').click();
    await expect(dockTab(editor, 'Source')).toHaveCount(0);
    await expect(deck(editor)).toBeVisible();
  }
});

test('V02: no developer readouts in Show; Production keeps them', async ({ hook }) => {
  const { editor } = hook;
  const status = editor.locator('[data-slot="engine-status"]');
  const bar = editor.locator('[data-slot="capture-controls"]');
  // Show: no fps / particle count over the code, no capture debug link, clip list or seek
  await expect(status).toHaveCount(0);
  for (const slot of [
    'capture-conn',
    'capture-conn-detail',
    'play-seek',
    'play-state',
    'play-pause',
  ])
    await expect(bar.locator(`[data-slot="${slot}"]`), slot).toHaveCount(0);
  await expect(bar.getByRole('combobox', { name: 'Recorded clip' })).toHaveCount(0);
  // what a performer needs stays: recording (start / stop, elapsed) here, the iPhone link in the header
  await expect(bar.getByRole('button', { name: /^(Record|Stop rec)$/ })).toBeVisible();
  await expect(bar.locator('[data-slot="rec-elapsed"]')).toBeVisible();
  await expect(editor.getByTestId('chip-iphone')).toHaveText(/^iPhone: /);
  await expect(editor.getByTestId('chip-source')).toHaveText(/^Source: /);
  await toLayout(editor, 'production');
  try {
    await expect(status).toHaveText(/fps · [\d,]+ particles/);
    await expect(bar.locator('[data-slot="capture-conn"]')).toBeVisible();
    // U08: the clip list and seek are the Source panel's (left group), not the capture bar's
    for (const slot of ['play-seek', 'play-state', 'play-pause'])
      await expect(bar.locator(`[data-slot="${slot}"]`), slot).toHaveCount(0);
    await expect(dockTab(editor, 'Source')).toBeVisible();
  } finally {
    await toLayout(editor, 'show');
  }
});

test('U09: at 1440x900 the deck does not scroll (its default group height fits the content)', async () => {
  // a fresh app: the shared one already built (and saved) its Show dock at another window size,
  // and dockview scales a group with the window, so only a Show dock first built at 1440x900 shows
  // the default height there
  const { hook: h, close } = await launchApp();
  try {
    const { editor } = h;
    await setEditorSize(h, [1440, 900]);
    await expect
      .poll(() => editor.evaluate(() => [window.innerWidth, window.innerHeight]))
      .toEqual([1440, 900]);
    await toLayout(editor, 'show');
    await expect(deck(editor)).toBeVisible();
    const scroll = () =>
      editor.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-testid="show-deck"]')!;
        const host = root.closest<HTMLElement>('[data-panel="show-deck"]')!;
        return {
          deck: root.scrollHeight - root.clientHeight,
          host: host.scrollHeight - host.clientHeight,
        };
      });
    await expect.poll(scroll).toEqual({ deck: 0, host: 0 });
  } finally {
    await close();
  }
});

test('no horizontal overflow of the deck at 1440 and at 760 px editor width', async ({ hook }) => {
  const { editor } = hook;
  const was = await setEditorWidth(hook, null);
  try {
    for (const width of [1440, 760]) {
      await setEditorWidth(hook, width);
      await expect.poll(() => editor.evaluate(() => window.innerWidth)).toBe(width);
      await expect.poll(() => uiLayout(editor)).toBe('show');
      // the deck and its dock panel host: nothing wider than the box, no child past its right edge
      const over = async () =>
        editor.evaluate(() => {
          const root = document.querySelector<HTMLElement>('[data-testid="show-deck"]')!;
          const host = root.closest<HTMLElement>('[data-panel="show-deck"]')!;
          const right = root.getBoundingClientRect().right + 0.5;
          const out = [...root.querySelectorAll<HTMLElement>('*')]
            .filter((el) => el.getBoundingClientRect().right > right)
            .map((el) => el.dataset['testid'] ?? el.tagName);
          return {
            deck: root.scrollWidth - root.clientWidth,
            host: host.scrollWidth - host.clientWidth,
            out,
          };
        });
      await expect.poll(over, { message: `${width} px` }).toEqual({ deck: 0, host: 0, out: [] });
      for (let i = 0; i < 8; i++) await expect(fader(editor, i)).toBeVisible();
      await expect(deck(editor).getByTestId('deck-reserved-elapsed')).toBeVisible();
      if (shot) await editor.screenshot({ path: join(shot, `u06-show-${width}.png`) });
    }
  } finally {
    await setEditorWidth(hook, was);
  }
});
