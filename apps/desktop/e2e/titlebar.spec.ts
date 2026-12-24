// U11 (decision 0013 addendum): the editor header doubles as the title bar on macOS (UI04: Windows / Linux get their own designed bar, window-chrome.spec.ts). The app runs in
// background mode here (frameless off-screen, no system buttons), so the page is told which
// buttons it would have by setting `<html data-titlebar>` (what main.tsx does from the window's
// `?titlebar=` query in foreground). That checks what only the page owns: the reserved width, the
// drag region and its no-drag holes, and the wrapped header. The native frame (traffic lights,
// overlay, double-click) is NOT checked here: foreground cannot be launched by an agent.
import type { Page } from '@playwright/test';
import { TITLE_BAR_HEIGHT } from '../src/shared/title-bar';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const setKind = (p: Page, kind: 'none' | 'mac' | 'win' | 'linux') =>
  p.evaluate((k) => {
    document.documentElement.dataset['titlebar'] = k;
  }, kind);

const region = (p: Page, testId: string) =>
  p
    .getByTestId(testId)
    .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'));

async function setWidth(hook: Hook, width: number) {
  await hook.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [, height] = win.getContentSize() as [number, number];
    win.setContentSize(w, height);
  }, width);
  await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(width);
}

/** Left / right edges of every direct and nested header control and the title, as a rect list. */
const rects = (p: Page) =>
  p.getByTestId('header').evaluate((h) => {
    const hb = h.getBoundingClientRect();
    const out = [
      ...h.querySelectorAll(
        'button, [data-testid="header-project"], [data-testid="header-scene"], [data-testid^="chip-"]',
      ),
    ].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.getAttribute('data-testid') ?? el.tagName, l: r.left, r: r.right, t: r.top };
    });
    return { width: hb.width, top: hb.top, out };
  });

test('background mode: no inset, no drag region (the window is frameless off-screen, as before)', async ({
  hook,
}) => {
  const { editor } = hook;
  expect(await editor.evaluate(() => document.documentElement.dataset['titlebar'])).toBe('none');
  await expect(editor.getByTestId('header-inset')).toBeHidden();
  expect(await region(editor, 'header')).not.toBe('drag');
  // UD1: the app's name is not in the header
  await expect(editor.getByTestId('header')).not.toContainText('render-riff');
});

for (const layout of ['production', 'show'] as const) {
  test(`macOS: the ${layout} header reserves the traffic lights, drags, and keeps controls clickable`, async ({
    hook,
  }) => {
    const { editor } = hook;
    await toLayout(editor, layout);
    await setKind(editor, 'mac');
    try {
      await expect(editor.getByTestId('header-inset')).toBeVisible();
      expect((await editor.getByTestId('header-inset').boundingBox())!.width).toBe(78);
      const hb = (await editor.getByTestId('header').boundingBox())!;
      expect(hb.height).toBe(TITLE_BAR_HEIGHT); // the lights are centred in it
      // the first item starts after the inset; nothing in the first row is under the lights
      const { out, top } = await rects(editor);
      const first = out.filter((o) => Math.abs(o.t - top) < 20);
      for (const o of first) expect(o.l, o.id).toBeGreaterThanOrEqual(78);
      expect(await region(editor, 'header')).toBe('drag');
      for (const id of [
        'header-layout-production',
        'header-layout-show',
        'header-restart',
        'panic-bypass',
        'panic-black',
      ])
        expect(await region(editor, id), id).toBe('no-drag');
      // a click on a control still works (the other layout's tab switches, WS01)
      const before = await editor.locator('[data-ui-layout]').getAttribute('data-ui-layout');
      await editor
        .getByTestId(`header-layout-${before === 'show' ? 'production' : 'show'}`)
        .click();
      await expect
        .poll(() => editor.locator('[data-ui-layout]').getAttribute('data-ui-layout'))
        .not.toBe(before);
    } finally {
      await setKind(editor, 'none');
      await toLayout(editor, layout);
    }
  });
}

for (const kind of ['win', 'linux'] as const) {
  test(`${kind}: the frameless window has its own title bar (UI04), the header reserves nothing and does not drag`, async ({
    hook,
  }) => {
    const { editor } = hook;
    await setKind(editor, kind);
    try {
      await expect(editor.getByTestId('titlebar')).toBeVisible();
      await expect(editor.getByTestId('header-inset')).toBeHidden();
      expect(await region(editor, 'titlebar')).toBe('drag');
      expect(await region(editor, 'header')).not.toBe('drag');
      for (const layout of ['production', 'show'] as const) {
        await toLayout(editor, layout);
        for (const width of [1440, 760]) {
          await setWidth(hook, width);
          const { out, width: hw } = await rects(editor);
          for (const o of out)
            expect(o.r, `${layout} ${width} ${o.id}`).toBeLessThanOrEqual(hw + 0.5);
          expect(await region(editor, 'header-restart')).toBe('no-drag');
        }
      }
    } finally {
      await setWidth(hook, 1280);
      await setKind(editor, 'none');
      await toLayout(editor, 'production');
    }
    await expect(editor.getByTestId('titlebar')).toHaveCount(0);
  });
}

test('narrow macOS Show: the wrapped header keeps row one clear of the lights, targets stay >= 18 px', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  await setKind(editor, 'mac');
  try {
    await setWidth(hook, 760);
    const { out, top } = await rects(editor);
    for (const o of out.filter((x) => Math.abs(x.t - top) < 20))
      expect(o.l, o.id).toBeGreaterThanOrEqual(78);
    for (const id of ['header-layout', 'header-restart', 'panic-bypass', 'panic-black']) {
      const b = (await editor.getByTestId(id).boundingBox())!;
      expect(b.height, id).toBeGreaterThanOrEqual(18); // K1: one 18 px height
    }
  } finally {
    await setWidth(hook, 1280);
    await setKind(editor, 'none');
    await toLayout(editor, 'production');
  }
});
