// UI01 (decision 0017): the designed kit in the real app. The gallery (kit/Gallery.tsx) is opened
// in its own hidden window (`?kit=1`, honoured by e2e builds only; never shown, never focused) and
// Select, Checkbox, Slider, Menu and Tooltip are driven by the keyboard alone. The window is
// closed afterwards: the shared app instance stays as it was. UI07: the gallery is the Parts /
// Tokens sections of the design reference page (e2e/design-ref-page.ts opens it).
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { closeDesignRef, gotoSection, openDesignRef } from './design-ref-page';

const openGallery = (hook: Hook) => openDesignRef(hook, 'parts');
const closeGallery = (_hook: Hook, page: Page) => closeDesignRef(page);

test('kit gallery: Select, Checkbox, Slider, Menu, Tooltip by keyboard', async ({ hook }) => {
  const g = await openGallery(hook);
  try {
    // the bundled UI font is what the gallery text uses (not the OS sans)
    const fam = await g
      .getByTestId('kit-gallery')
      .evaluate((el) => getComputedStyle(el).fontFamily);
    expect(fam).toContain('RenderRiffSans');
    expect(await g.evaluate(() => document.fonts.check('12px RenderRiffSans'))).toBe(true);

    // Select: open with ArrowDown, skip the disabled option, type-ahead, Enter chooses, Escape closes
    const select = g.getByTestId('gallery-select');
    await select.focus();
    await expect(select).toHaveAttribute('aria-expanded', 'false');
    await g.keyboard.press('ArrowDown');
    await expect(select).toHaveAttribute('aria-expanded', 'true');
    const list = g.getByRole('listbox', { name: /.*/ }).first();
    await expect(list).toBeVisible();
    await expect(g.getByTestId('gallery-select-option-bloom')).toHaveAttribute(
      'data-active',
      'true',
    );
    await g.keyboard.press('ArrowDown'); // blur
    await g.keyboard.press('ArrowDown'); // grain is disabled -> vignette
    const activeId = await select.getAttribute('aria-activedescendant');
    expect(await g.locator(`[id="${activeId}"]`).textContent()).toBe('Vignette');
    await g.keyboard.press('Home');
    await g.keyboard.press('Enter');
    await expect(select).toHaveAttribute('aria-expanded', 'false');
    await expect(g.getByTestId('gallery-select-value')).toHaveText('none');
    await g.keyboard.press('b'); // type-ahead opens on "Bloom"
    await expect(select).toHaveAttribute('aria-expanded', 'true');
    await g.keyboard.press('Escape');
    await expect(select).toHaveAttribute('aria-expanded', 'false');
    await expect(g.getByTestId('gallery-select-value')).toHaveText('none');

    // Checkbox (role checkbox, Space toggles) and Toggle (role switch)
    const cb = g.getByRole('checkbox', { name: 'Show grid' });
    await expect(cb).toHaveAttribute('aria-checked', 'true');
    await cb.focus();
    await g.keyboard.press('Space');
    await expect(cb).toHaveAttribute('aria-checked', 'false');
    const sw = g.getByRole('switch', { name: 'Blackout' });
    await sw.focus();
    await g.keyboard.press('Space');
    await expect(sw).toHaveAttribute('aria-checked', 'true');

    // Slider: arrows step 0.05, End / Home, typed value
    const slider = g.getByRole('slider', { name: 'Gain' });
    await slider.focus();
    await expect(slider).toHaveAttribute('aria-valuenow', '0.5');
    await g.keyboard.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuenow', '0.55');
    await g.keyboard.press('End');
    await expect(slider).toHaveAttribute('aria-valuenow', '1');
    await g.keyboard.press('Home');
    await expect(slider).toHaveAttribute('aria-valuenow', '0');
    const typed = g.getByRole('textbox', { name: 'Gain value' });
    await typed.fill('0.25');
    await typed.press('Enter');
    await expect(slider).toHaveAttribute('aria-valuenow', '0.25');

    // Menu: ArrowDown opens the dropdown, the disabled item is skipped, Enter runs, focus returns
    const trigger = g.getByTestId('gallery-menu-button');
    await trigger.focus();
    await g.keyboard.press('ArrowDown');
    const menu = g.getByRole('menu', { name: 'Actions' });
    await expect(menu).toBeVisible();
    await expect(g.getByRole('menuitem', { name: /Rename/ })).toBeFocused();
    await g.keyboard.press('ArrowDown');
    await g.keyboard.press('ArrowDown'); // Delete is disabled -> Reveal
    await expect(g.getByRole('menuitem', { name: 'Reveal' })).toBeFocused();
    await g.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(g.getByTestId('gallery-menu-ran')).toHaveText('reveal');
    await expect(trigger).toBeFocused();
    await g.keyboard.press('ArrowDown');
    await g.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    // the context menu key opens a context menu on the focused area
    await g.getByTestId('gallery-context-area').click({ button: 'right' });
    await expect(g.getByRole('menu', { name: 'Context actions' })).toBeVisible();
    await g.keyboard.press('Escape');

    // TreePicker (AT3): the field has the focus, typing filters over the raw id, Enter takes the
    // active leaf, the focus returns to the button
    const treeButton = g.getByTestId('gallery-tree-button');
    await treeButton.focus();
    await g.keyboard.press('Enter');
    const search = g.getByTestId('gallery-tree-search');
    await expect(search).toBeFocused();
    await g.keyboard.type('vfx.free size');
    await expect(g.getByTestId('gallery-tree').getByRole('option')).toHaveCount(1);
    await g.keyboard.press('Enter');
    await expect(g.getByTestId('gallery-tree')).toHaveCount(0);
    await expect(g.getByTestId('gallery-tree-picked')).toHaveText('p:vfx.free.size');
    await expect(treeButton).toBeFocused();

    // Tooltip: keyboard focus shows it after the delay, linked by aria-describedby; Escape hides it
    const target = g.getByTestId('gallery-tooltip-target');
    expect(await target.getAttribute('title')).toBeNull();
    await g.getByTestId('gallery-checkbox').focus();
    await g.keyboard.press('Tab'); // next focusable by keyboard moves along the page
    await target.focus();
    await g.keyboard.press('Shift+Tab');
    await g.keyboard.press('Tab'); // keyboard focus on the target -> :focus-visible
    await expect(target).toBeFocused();
    const tip = g.getByRole('tooltip');
    await expect(tip).toHaveText('Reloads the project tree');
    expect(await target.getAttribute('aria-describedby')).toBe(await tip.getAttribute('id'));
    await g.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
  } finally {
    await closeGallery(hook, g);
  }
});

test('kit gallery: variants follow the tokens, the token sheet is live, Japanese uses the bundled face', async ({
  hook,
}) => {
  const g = await openGallery(hook);
  try {
    // Noto Sans JP is bundled: the whole face loads for Japanese text, no OS fallback
    const jp = await g.evaluate(async () => {
      await document.fonts.load('12px RenderRiffSansJP', 'あ漢');
      return document.fonts.check('12px RenderRiffSansJP', 'あ漢');
    });
    expect(jp).toBe(true);

    // size variants are driven by --vj-size-control-*
    const heights = await g.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const px = (n: string) => parseFloat(root.getPropertyValue(n));
      const h = (label: string) =>
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.getBoundingClientRect()
          .height;
      return {
        tokens: [
          px('--vj-size-control-sm'),
          px('--vj-size-control-md'),
          px('--vj-size-control-lg'),
        ],
        sel: [h('Select sm'), h('Select md'), h('Select lg')],
        text: [h('Text sm'), h('Text md'), h('Text lg')],
      };
    });
    expect(heights.sel).toEqual(heights.tokens);
    expect(heights.text).toEqual(heights.tokens);

    // density re-points the active height for a subtree
    const dens = await g.evaluate(() => {
      const h = (label: string) =>
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.getBoundingClientRect()
          .height;
      return [h('Text compact'), h('Text default'), h('Text comfortable')];
    });
    expect(dens[0]).toBeLessThan(dens[1]!);
    expect(dens[2]).toBeGreaterThan(dens[1]!);

    // the token sheet lists names from the source and reads live values: a runtime change shows
    await gotoSection(g, 'tokens');
    const sheet = g.getByTestId('token-sheet');
    await expect(sheet.locator('[data-token="--vj-panel"]')).toBeVisible();
    await expect(g.getByTestId('token-group-type')).toContainText('--vj-type-size-sm');
    await g.evaluate(() =>
      document.documentElement.style.setProperty('--vj-size-control-md', '40px'),
    );
    await expect(sheet.locator('[data-token="--vj-size-control-md"]')).toContainText('40px');
    await gotoSection(g, 'parts');
    await expect(g.locator('[aria-label="Select md"]')).toHaveCSS('min-height', '40px');
  } finally {
    await closeDesignRef(g);
  }
});
