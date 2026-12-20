// UI03 (decision 0017, "everything designed"): no native context menu in text fields or the code
// editor (the kit Menu with Cut / Copy / Paste / Select All opens instead), one designed focus ring,
// designed scrollbars in the code editor and in any scroller. Real mouse / keyboard input.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { activateTab, toLayout, uiLayout } from './ui';

test.describe.configure({ mode: 'serial' });

/** Records whether the page cancelled each `contextmenu` (a native menu opens only when it did not). */
async function watchContextMenu(p: Page): Promise<void> {
  await p.evaluate(() => {
    const w = window as unknown as { __cmCancelled?: boolean[] };
    if (w.__cmCancelled) return;
    w.__cmCancelled = [];
    window.addEventListener('contextmenu', (e) => w.__cmCancelled!.push(e.defaultPrevented));
  });
}
const cancelled = (p: Page) =>
  p.evaluate(() => (window as unknown as { __cmCancelled: boolean[] }).__cmCancelled);

test('right-click in a text field opens the kit menu, never the native one', async ({ hook }) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    await toLayout(editor, 'production');
    await activateTab(editor, 'Project');
    await watchContextMenu(editor);
    const field = editor.getByTestId('project-search');
    await field.fill('hello');
    await field.click({ button: 'right' });
    const menu = editor.getByTestId('text-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText([/Cut/, /Copy/, /Paste/, /Select All/]);
    await expect(editor.getByTestId('text-menu-copy')).toHaveAttribute('aria-disabled', 'true');
    await editor.getByTestId('text-menu-selectAll').click();
    await expect(menu).toHaveCount(0);
    expect(
      await field.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!),
    ).toBe(5);
    expect((await cancelled(editor)).every(Boolean)).toBe(true);
    await field.fill('');
    // right-click on a plain area: nothing opens, still no native menu
    await editor
      .locator('[data-slot="project-contents"]')
      .click({ button: 'right', position: { x: 5, y: 5 } });
    await expect(editor.getByTestId('text-menu')).toHaveCount(0);
    expect((await cancelled(editor)).every(Boolean)).toBe(true);
  } finally {
    await toLayout(editor, was);
  }
});

test('right-click in the code editor opens the kit menu; Select All selects the code', async ({
  hook,
}) => {
  const { editor } = hook;
  await watchContextMenu(editor);
  const code = editor.locator('.cm-content');
  await code.click({ button: 'right' });
  const menu = editor.getByTestId('text-menu');
  await expect(menu).toBeVisible();
  await editor.getByTestId('text-menu-selectAll').click();
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => editor.evaluate(() => (window.getSelection()?.toString() ?? '').length))
    .toBeGreaterThan(10);
  expect((await cancelled(editor)).every(Boolean)).toBe(true);
  await editor.keyboard.press('ArrowLeft'); // drop the selection
});

test('keyboard focus shows the one designed ring; the code editor has no spellcheck', async ({
  hook,
}) => {
  const { editor } = hook;
  const ring = await editor.evaluate(() => {
    const probe = document.createElement('button');
    document.body.append(probe);
    probe.focus();
    const cs = getComputedStyle(probe);
    const out = {
      match: probe.matches(':focus-visible'),
      style: cs.outlineStyle,
      width: cs.outlineWidth,
      color: cs.outlineColor,
      token: getComputedStyle(document.documentElement).getPropertyValue('--vj-focus-ring').trim(),
    };
    probe.remove();
    return out;
  });
  expect(ring.match).toBe(true);
  expect(ring.style).toBe('solid');
  expect(ring.width).toBe('2px');
  const hex = ring.token.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');
  expect(ring.color).toBe(`rgb(${rgb})`);
  const attrs = await editor
    .locator('.cm-content')
    .evaluate((el) => [el.getAttribute('spellcheck'), el.getAttribute('autocorrect')]);
  expect(attrs).toEqual(['false', 'off']);
});

test('scrollbars are the designed ones: in the code editor and in any scroller', async ({
  hook,
}) => {
  const { editor } = hook;
  const w = await editor.evaluate(() => {
    const tokenPx = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--vj-size-scrollbar'),
    );
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:50px;overflow:scroll';
    box.innerHTML = '<div style="width:300px;height:300px"></div>';
    document.body.append(box);
    const synthetic = box.offsetWidth - box.clientWidth;
    box.remove();
    const scroller = document.querySelector('.cm-scroller');
    return {
      tokenPx,
      synthetic,
      cm: scroller ? getComputedStyle(scroller, '::-webkit-scrollbar').width : null,
    };
  });
  expect(w.tokenPx).toBeGreaterThan(0);
  expect(w.synthetic).toBe(w.tokenPx);
  expect(w.cm).toBe(`${w.tokenPx}px`);
});
