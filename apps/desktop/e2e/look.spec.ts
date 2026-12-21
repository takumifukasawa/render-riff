// UI06 (decision 0017 addendum "the code overlay look"): the look of the code over the image is the
// PROJECT's (project.json `settings.look`, Dense when absent) and is edited in Details > Editor look.
//  - a new project opens with the Dense values (nothing stored yet);
//  - changing the font size and the line background in Details changes the overlay at once and
//    project.json holds the values; a restart on the same project shows the same look;
//  - "Start from: Glow" (after the question) replaces the values; Cancel changes nothing;
//  - UI09: there are no show cues: Cmd/Ctrl+1 changes nothing and project.json is not touched.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test } from './fixtures';
import { openSettings, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

type StoredLook = Record<string, unknown> | undefined;
const stored = (root: string): StoredLook => {
  const file = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as {
    project: { settings: { look?: Record<string, unknown> } };
  };
  return file.project.settings.look;
};
const rootVar = (p: Page, name: string) =>
  p.evaluate((n) => document.documentElement.style.getPropertyValue(n), name);
/** What the audience sees: the code line's own computed style. */
const line = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-line:not(.cm-activeLine)');
    if (!el) return null;
    const c = getComputedStyle(el);
    return { fontSize: c.fontSize, background: c.backgroundColor, shadow: c.textShadow };
  });
// R7: a Slider is the kit NumberField (bar): a click turns the spinbutton into the typing input
const typeNum = async (p: Page, testId: string, text: string) => {
  await p.getByTestId(testId).click();
  await p.keyboard.press('ControlOrMeta+a');
  await p.keyboard.type(text);
  await p.keyboard.press('Enter');
};
const type = async (p: Page, testId: string, text: string) => {
  const f = p.getByTestId(testId);
  await f.fill(text);
  await f.press('Enter');
};

test('a new project is Dense; edits show at once, land in project.json and survive a restart; Start from replaces them', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-look-'));
  try {
    const first = await launchApp({ userData });
    try {
      const { editor } = first.hook;
      const root = first.hook.sketchRoot;
      await toLayout(editor, 'production');
      await openSettings(editor);
      // Dense: 12 px, line background black at 0.8, dark outline; nothing stored yet
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('12px');
      expect(await rootVar(editor, '--vj-line-bg')).toBe('rgb(0 0 0 / 0.8)');
      expect(stored(root)).toBeUndefined();
      await expect(editor.getByTestId('look-fontSize-slider')).toHaveAttribute(
        'aria-valuenow',
        '12',
      );
      await expect(editor.getByTestId('look-line-bg')).toHaveValue('#000000');
      await expect(editor.getByTestId('look-preset-project')).toHaveCount(0); // UI09
      await expect.poll(() => line(editor)).toMatchObject({ fontSize: '12px' });

      // font size + line background colour (and its opacity)
      await typeNum(editor, 'look-fontSize-slider', '30');
      await type(editor, 'look-line-bg', '#112233');
      await typeNum(editor, 'look-lineBgAlpha-slider', '0.5');
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('30px');
      await expect.poll(() => rootVar(editor, '--vj-line-bg')).toBe('rgb(17 34 51 / 0.5)');
      await expect
        .poll(() => line(editor))
        .toMatchObject({ fontSize: '30px', background: 'rgba(17, 34, 51, 0.5)' });
      // saved to project.json (after the short delay), the rest of the file kept
      await expect
        .poll(() => stored(root), { timeout: 15_000 })
        .toMatchObject({ fontSize: 30, lineBg: '#112233', lineBgAlpha: 0.5, textShadow: 'dark' });
      // a junk colour is refused and reverts
      await type(editor, 'look-line-bg', 'not a colour');
      await expect(editor.getByTestId('look-line-bg')).toHaveValue('#112233');

      // K3b: the swatch opens the picker; the popover is not clipped by the Inspector's scroll
      // container (it sits inside the window, fully), and Escape closes it keeping the colour
      await editor.getByTestId('look-line-bg-swatch').click();
      const pop = editor.locator('.vn-color-popover');
      await expect(pop).toBeVisible();
      const fit = await pop.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          onTop: !!hit && el.contains(hit),
          wide: r.width > 100 && r.height > 60,
        };
      });
      expect(fit).toEqual({ inside: true, onTop: true, wide: true });
      await editor.keyboard.press('Escape');
      await expect(pop).toHaveCount(0);
      await expect(editor.getByTestId('look-line-bg')).toHaveValue('#112233');

      // UI09: Cmd/Ctrl+1 is unbound: the look and project.json stay as they are
      await editor.keyboard.press('Meta+1');
      await editor.keyboard.press('Control+1');
      expect(await rootVar(editor, '--vj-font-size')).toBe('30px');
      expect(stored(root)).toMatchObject({ fontSize: 30 });
    } finally {
      await first.close().catch(() => {});
    }

    // restart on the same project (same user data): the same look
    const second = await launchApp({ userData });
    try {
      const { editor } = second.hook;
      const root = second.hook.sketchRoot;
      await toLayout(editor, 'production');
      await openSettings(editor);
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('30px');
      expect(await rootVar(editor, '--vj-line-bg')).toBe('rgb(17 34 51 / 0.5)');
      await expect(editor.getByTestId('look-fontSize-slider')).toHaveAttribute(
        'aria-valuenow',
        '30',
      );

      // Start from: Glow asks first; Cancel changes nothing, Replace copies the Glow values
      await editor.getByTestId('look-start-glow').click();
      await expect(editor.locator('[data-slot="look-start-notice"]')).toContainText('Glow');
      await editor.getByTestId('look-start-cancel').click();
      await expect(editor.locator('[data-slot="look-start-notice"]')).toBeHidden();
      expect(await rootVar(editor, '--vj-font-size')).toBe('30px');
      await editor.getByTestId('look-start-glow').click();
      await editor.getByTestId('look-start-confirm').click();
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('20px');
      expect(await rootVar(editor, '--vj-fg')).toBe('#d6fff0');
      await expect(editor.getByTestId('look-fg')).toHaveValue('#d6fff0');
      await expect(editor.getByTestId('look-text-shadow')).toHaveAttribute('data-value', 'glow');
      await expect
        .poll(() => stored(root), { timeout: 15_000 })
        .toMatchObject({
          fg: '#d6fff0',
          fontSize: 20,
          lineBg: '#000000',
          lineBgAlpha: 0.25,
          textShadow: 'glow',
        });

      // leave the project as a new one is: Start from Dense
      await editor.getByTestId('look-start-dense').click();
      await editor.getByTestId('look-start-confirm').click();
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('12px');
      await expect.poll(() => stored(root), { timeout: 15_000 }).toMatchObject({ fontSize: 12 });
    } finally {
      await second.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
