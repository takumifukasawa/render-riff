// UI11 (decision 0017 Q136): ONE selection look. A selected Hierarchy row and a selected Project
// item draw the same fill and text colour (the kit ListRow's --vj-state-selected-* tokens), and
// the same quieter pair once their list lost the focus (--vj-state-selected-idle-*). Computed
// styles are compared with the tokens, never with literals.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';

/** The computed colours of a custom property, resolved the way a row resolves it. */
const resolved = (editor: Page, token: string) =>
  editor.evaluate((t) => {
    const probe = document.createElement('div');
    probe.style.background = `var(${t})`;
    document.body.append(probe);
    const bg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return bg;
  }, token);

const look = (row: Locator) =>
  row.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, fg: cs.color };
  });

test('selection look: Project and Hierarchy selected rows share one computed look, focused and idle', async () => {
  test.setTimeout(180_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-ui11-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-ui11-sketches-')));
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor } = app.hook;
      await toLayout(editor, 'production');
      const focusedBg = await resolved(editor, '--vj-state-selected-bg');
      const idleBg = await resolved(editor, '--vj-state-selected-idle-bg');
      expect(focusedBg).not.toBe(idleBg);

      // Hierarchy: a click selects a row and the tree holds the focus
      await activateTab(editor, 'Hierarchy');
      const hRow = editor.locator('[data-testid^="hierarchy-row-"]').first();
      await hRow.click();
      await expect(hRow).toHaveAttribute('aria-selected', 'true');
      const hFocused = await look(hRow);
      expect(hFocused.bg).toBe(focusedBg);

      // Project: a click selects an item and the list holds the focus
      await activateTab(editor, 'Project');
      const panel = editor.locator('[data-slot="project-panel"]');
      await panel.getByRole('button', { name: 'Refresh' }).click();
      const item = panel.locator('[data-slot="project-contents"] [role="option"]').first();
      await item.click();
      await expect(item).toHaveAttribute('aria-selected', 'true');
      const pFocused = await look(item);
      expect(pFocused).toEqual(hFocused);

      // the list lost the focus: both fall back to the same idle pair
      await editor.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect.poll(async () => (await look(item)).bg).toBe(idleBg);
      const pIdle = await look(item);
      await activateTab(editor, 'Hierarchy');
      await expect(hRow).toHaveAttribute('aria-selected', 'true');
      expect(await look(hRow)).toEqual(pIdle);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
