// UI07 (decision 0017 addendum "design reference"): the design reference page's sections, the
// screenshot baselines of every kit part block / state row / screen, and the designed tab drag
// preview. A baseline is a picture of the DEFINED design: a change of the design changes these
// pictures, and the change must update them ON PURPOSE in the same commit:
//   npm run test:e2e -w @render-riff/desktop -- design-ref --update-snapshots
// then look at the changed PNGs in e2e/design-ref.spec.ts-snapshots/ (git diff --stat, an image
// viewer) before committing. Deterministic by construction: a fixed viewport at device scale 1,
// UTC, no animation / caret blink, the bundled fonts, fixture data, forced states (e2e/design-ref-page.ts).
// Baselines are macOS (`-darwin` suffix; Windows / Linux render text differently and have none).
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { blurPage, closeDesignRef, gotoSection, openDesignRef } from './design-ref-page';

const slug = (id: string) => id.replace(/^(gallery-|screen-)/, '').replace(/[^a-z0-9]+/gi, '-');

/** The `data-testid`s of every element matching `selector` (document order). */
const testIds = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));

/** A baseline tolerance for anti-aliasing noise only: a restyled part moves far more pixels. */
const SHOT = { maxDiffPixelRatio: 0.002 } as const;

test('design reference: sections and navigation by the kit tabs', async ({ hook }) => {
  const g = await openDesignRef(hook, 'parts');
  try {
    await expect(g.getByTestId('gallery-card-button')).toBeVisible();
    for (const s of ['tokens', 'states', 'screens', 'usage', 'parts'] as const) {
      await gotoSection(g, s);
      await expect(g.getByTestId(`design-ref-tab-${s}`)).toHaveAttribute('aria-selected', 'true');
      expect(await g.evaluate(() => location.hash)).toBe(`#${s}`);
    }
    // the hash picks the section at load
    const other = await openDesignRef(hook, 'usage');
    await expect(other.getByTestId('usage-map')).toBeVisible();
    await closeDesignRef(other);
  } finally {
    await closeDesignRef(g);
  }
});

test('design reference: the kit part blocks match their baselines', async ({ hook }) => {
  const g = await openDesignRef(hook, 'parts');
  try {
    const cards = await testIds(g, '[data-testid^="gallery-card-"]');
    expect(cards.length).toBeGreaterThanOrEqual(12);
    for (const id of cards)
      await expect(g.getByTestId(id)).toHaveScreenshot(`part-${slug(id)}.png`, SHOT);
    // the variant matrices (size x tone)
    const matrices = await testIds(g, '[data-testid^="gallery-matrix-"]');
    expect(matrices, matrices.join('|')).toHaveLength(5); // K1: the Density matrix is gone (one control height)
    for (const id of matrices)
      await expect(g.getByTestId(id)).toHaveScreenshot(`variants-${slug(id)}.png`, SHOT);
  } finally {
    await closeDesignRef(g);
  }
});

test('design reference: every part in every state (forced) matches its baseline', async ({
  hook,
}) => {
  const g = await openDesignRef(hook, 'states');
  try {
    const rows = await testIds(g, '[data-testid^="gallery-states-"]');
    expect(rows.length).toBeGreaterThanOrEqual(9);
    // a forced state is drawn by the same CSS as the real one: hover = the hover fill, focus = the ring
    const cell = (state: string) =>
      g.locator(`[data-testid="gallery-states-button"] [data-state="${state}"] .rr-btn`);
    expect(await cell('hover').evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe(
      await cell('default').evaluate((e) => getComputedStyle(e).backgroundColor),
    );
    expect(await cell('focus-visible').evaluate((e) => getComputedStyle(e).outlineStyle)).toBe(
      'solid',
    );
    for (const id of rows)
      await expect(g.getByTestId(id)).toHaveScreenshot(`states-${slug(id)}.png`, SHOT);
  } finally {
    await closeDesignRef(g);
  }
});

test('design reference: popups (Select list, Menu, Tooltip, Dialog) match their baselines', async ({
  hook,
}) => {
  const g = await openDesignRef(hook, 'parts');
  try {
    const select = g.getByTestId('gallery-select');
    await select.focus();
    await g.keyboard.press('ArrowDown');
    const list = g.locator('.rr-popup[role="listbox"]');
    await expect(list).toBeVisible();
    await expect(list).toHaveScreenshot('popup-select-list.png', SHOT);
    await g.keyboard.press('Escape');

    await g.getByTestId('gallery-menu-button').focus();
    await g.keyboard.press('ArrowDown');
    await expect(g.getByTestId('gallery-menu')).toBeVisible();
    await expect(g.getByTestId('gallery-menu')).toHaveScreenshot('popup-menu.png', SHOT);
    await g.keyboard.press('Escape');

    // the TreePicker popup (AT3): opens with the search field focused, the preferred leaf active
    await g.getByTestId('gallery-tree-button').click();
    const tree = g.getByTestId('gallery-tree');
    await expect(tree).toBeVisible();
    await expect(g.getByTestId('gallery-tree-search')).toBeFocused();
    await blurPage(g);
    await expect(tree).toHaveScreenshot('popup-tree-picker.png', SHOT);
    await g.getByTestId('gallery-tree-search').focus();
    await g.keyboard.press('Escape');
    await expect(tree).toHaveCount(0);

    await g.getByTestId('gallery-checkbox').focus();
    await g.getByTestId('gallery-tooltip-target').focus();
    await g.keyboard.press('Shift+Tab');
    await g.keyboard.press('Tab');
    const tip = g.getByRole('tooltip');
    await expect(tip).toBeVisible();
    await expect(tip).toHaveScreenshot('popup-tooltip.png', SHOT);
    await g.keyboard.press('Escape');

    // the ColorField picker popover (K3b): opened by the swatch, portaled to the body
    await g.getByTestId('gallery-colorfield-swatch').click();
    const picker = g.locator('.vn-color-popover');
    await expect(picker).toBeVisible();
    await blurPage(g);
    await expect(picker).toHaveScreenshot('popup-color-picker.png', SHOT);
    await picker.locator('[tabindex="0"]').first().focus(); // blurPage took the focus away
    await g.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);

    await g.getByTestId('gallery-dialog-open').click();
    const dialog = g.getByTestId('gallery-dialog');
    await expect(dialog).toBeVisible();
    await blurPage(g);
    await expect(dialog).toHaveScreenshot('popup-dialog.png', SHOT);
  } finally {
    await closeDesignRef(g);
  }
});

test('design reference: every editor screen (real component, fixture data) matches its baseline', async ({
  hook,
}) => {
  const g = await openDesignRef(hook, 'screens');
  try {
    await expect(g.getByTestId('screens')).toHaveAttribute('data-ready', 'true');
    const frames = await testIds(g, '[data-testid^="screen-"][data-testid$="-frame"]');
    // Details for several actor kinds, Hierarchy, Project, Console, Frame Debugger, Scene view
    // toolbar, title bar, folder picker, notice strip, MIDI / Show deck, Header
    for (const must of [
      'details-camera',
      'details-light',
      'details-mesh',
      'details-sdf',
      'details-particles',
      'vfx-values',
      'details-post',
      'details-material',
      'details-keys',
      'settings',
      'midi',
      'hierarchy',
      'project',
      'console',
      'frame-debugger',
      'scene-toolbar',
      'title-bar',
      'folder-picker',
      'notice-error',
      'notice-ask',
      'show-deck',
      'header-show',
      'header-tight',
      'header-narrow',
      'header-narrow-failure',
    ])
      expect(frames, must).toContain(`screen-${must}-frame`);
    await blurPage(g);
    // the material screen reads its file first
    await expect(g.getByTestId('material-param-level')).toBeVisible();
    for (const id of frames) {
      const frame: Locator = g.getByTestId(id);
      await frame.scrollIntoViewIfNeeded();
      await expect(frame).toHaveScreenshot(`screen-${slug(id).replace(/-frame$/, '')}.png`, SHOT);
    }
  } finally {
    await closeDesignRef(g);
  }
});

test('design reference: usage map comes from the source (panel -> kit parts, own controls)', async ({
  hook,
}) => {
  const g = await openDesignRef(hook, 'usage');
  try {
    const row = (panel: string) =>
      g.locator(`[data-testid="usage-table"] tr[data-panel="${panel}"]`);
    // a panel that is built on the kit shows its parts; the kit itself is not a row
    await expect(row('hierarchy')).toBeVisible();
    await expect(row('hierarchy').locator('td[data-used]').first()).toBeVisible();
    await expect(g.locator('[data-testid="usage-table"] tr[data-panel="kit"]')).toHaveCount(0);
    // UI10: no place draws its own control any more (scripts/check-handmade-controls.mjs keeps it
    // so); a place that did would be listed here with file:line
    const outside = g.getByTestId('usage-outside');
    await expect(outside).toHaveAttribute('data-count', '0');
    await expect(outside.locator('li')).toHaveText(['None']);
    await expect(g.getByTestId('usage-exempt')).toHaveAttribute('data-count', '0');
    await expect(g.locator('[data-testid="usage-table"] td[data-own]')).toHaveCount(0);
  } finally {
    await closeDesignRef(g);
  }
});

test('dock tab drag shows the designed drag preview, not the library ghost', async ({ hook }) => {
  const page = hook.editor;
  const tab = page.locator('.dv-tab').first();
  await expect(tab).toBeVisible();
  const images = await tab.evaluate((el) => {
    const seen: string[] = [];
    const dt = new DataTransfer();
    dt.setDragImage = (image: Element) => void seen.push(`${image.className}|${image.textContent}`);
    const start = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
    el.dispatchEvent(start);
    // the drag never really runs: end it so the dock forgets it
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return seen;
  });
  // dockview sets its clone of the tab first, the page's kit chip last (the last one is shown)
  expect(images.length).toBeGreaterThanOrEqual(1);
  expect(images[images.length - 1]).toMatch(/^rr-drag-preview\|\S/);
  expect(images.some((i) => i.includes('dv-tab-ghost-drag'))).toBe(true);
  await expect(page.getByTestId('kit-drag-preview')).toHaveCount(0); // removed again at once
});
