// U10 (decision 0015 addendum Q88): the stage-3 status line, orientation control, key hint and VFX
// lane HUD are the "Stage 3" panel in Production (bottom group), never drawn over the code tab.
// Show keeps them over the image: collapsed to one line (remembered), 18 px targets (K1; was 32).
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { expect, test } from './fixtures';
import { activateTab, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

type Box = { x: number; y: number; width: number; height: number };
const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const READOUT_IDS = ['stage3-status', 'stage3-status-line', 'orientation-mode', 'vfx-hud'];

/** Boxes of every stage-3 readout element that is laid out (a hidden tab has none). */
async function readoutBoxes(editor: Page): Promise<Box[]> {
  const boxes: Box[] = [];
  for (const id of READOUT_IDS) {
    const loc = editor.getByTestId(id);
    for (let i = 0; i < (await loc.count()); i++) {
      if (!(await loc.nth(i).isVisible())) continue;
      const b = await loc.nth(i).boundingBox();
      if (b) boxes.push(b);
    }
  }
  return boxes;
}

async function openStage3(editor: Page): Promise<void> {
  if ((await editor.locator('[data-slot="stage3"]').count()) === 0)
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect(editor.locator('[data-slot="stage3"]')).toHaveCount(1, { timeout: 30_000 });
}

test('Production: with the Code tab in front nothing of the stage-3 readouts touches the code editor', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  await openStage3(editor);
  await activateTab(editor, 'Code');
  expect((await editor.locator('.cm-editor').first().boundingBox())!.width).toBeGreaterThan(100);
  // The panel is the bottom group's tab: bring it up, the code editor stays visible above it
  await activateTab(editor, 'Stage 3');
  await expect(editor.getByTestId('stage3-status')).toBeVisible();
  const boxes = await readoutBoxes(editor);
  expect(boxes.length).toBeGreaterThan(0);
  const codeNow = (await editor.locator('.cm-editor').first().boundingBox())!;
  for (const b of boxes) expect(intersects(b, codeNow), JSON.stringify(b)).toBe(false);
  // another bottom tab in front: the readouts are not laid out at all
  await activateTab(editor, 'Console');
  expect(await readoutBoxes(editor)).toEqual([]);
});

test('Stage 3 panel: orientation mode, the hint toggle and a VFX HUD control work', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  await openStage3(editor);
  await activateTab(editor, 'Stage 3');
  await expect(editor.getByTestId('stage3-status-line')).toContainText('stage 3');
  await editor.getByTestId('orientation-mode-lock').click();
  await expect(editor.getByTestId('orientation-mode-lock')).toHaveAttribute('aria-pressed', 'true');
  await editor.getByTestId('orientation-mode-landscape').click();
  await expect(editor.getByTestId('orientation-mode-landscape')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const hint = editor.getByTestId('stage3-hint');
  await expect(hint).toHaveCount(0);
  await editor.getByTestId('stage3-hint-toggle').click();
  await expect(hint).toBeVisible();
  await editor.getByTestId('stage3-hint-toggle').click();
  await expect(hint).toHaveCount(0);
  await expect(editor.getByTestId('vfx-hud')).toBeVisible({ timeout: 30_000 });
  const toggle = editor.getByTestId('lane-toggle-voxels');
  const before = await toggle.getAttribute('aria-pressed');
  await toggle.click();
  await expect(toggle).not.toHaveAttribute('aria-pressed', before!);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', before!);
  await activateTab(editor, 'Console');
});

test('Show: the readouts are over the image, collapsed by default, expand with an 18 px toggle and stay expanded after a reload', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  await openStage3(editor);
  const toggle = editor.getByTestId('stage3-readouts-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(editor.getByTestId('vfx-hud')).toHaveCount(0);
  await expect(editor.getByTestId('orientation-mode')).toHaveCount(0);
  await expect(editor.getByTestId('stage3-status-line')).toBeVisible();
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(18);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(editor.getByTestId('vfx-hud')).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByTestId('orientation-mode')).toBeVisible();
  for (const id of ['orientation-mode-lock', 'stage3-hint-toggle', 'lane-toggle-voxels'])
    expect((await editor.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(18);

  await editor.reload();
  await editor.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
    timeout: 90_000,
  });
  await expect(editor.getByTestId('stage3-readouts-toggle')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // back to the default for the next specs
  await editor.getByTestId('stage3-readouts-toggle').click();
  await expect(editor.getByTestId('stage3-readouts-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await toLayout(editor, 'production');
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect(editor.locator('[data-slot="stage3"]')).toHaveCount(0);
});
