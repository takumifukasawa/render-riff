// UI06 (decision 0017 addendum "the code overlay look"): the look of the code over the image is the
// PROJECT's (project.json `settings.look`, Dense when absent) and is edited in Details > Editor look.
//  - a new project opens with the Dense values (nothing stored yet);
//  - changing the font size and the line background in Details changes the overlay at once and
//    project.json holds the values; a restart on the same project shows the same look;
//  - "Start from: Glow" (after the question) replaces the values; Cancel changes nothing;
//  - a preset key / deck button is a show cue: shown, never written to project.json.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test } from './fixtures';
import { toLayout } from './ui';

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
      // Dense: 12 px, line background black at 0.8, dark outline; nothing stored yet
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('12px');
      expect(await rootVar(editor, '--vj-line-bg')).toBe('rgb(0 0 0 / 0.8)');
      expect(stored(root)).toBeUndefined();
      await expect(editor.getByTestId('look-fontSize-input')).toHaveValue('12');
      await expect(editor.getByTestId('look-line-bg')).toHaveValue('#000000');
      await expect(editor.getByTestId('look-preset-project')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect.poll(() => line(editor)).toMatchObject({ fontSize: '12px' });

      // font size + line background colour (and its opacity)
      await type(editor, 'look-fontSize-input', '30');
      await type(editor, 'look-line-bg', '#112233');
      await type(editor, 'look-lineBgAlpha-input', '0.5');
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

      // a preset key is a show cue: shown, never written
      await editor.keyboard.press('Meta+1');
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('16px');
      expect(stored(root)).toMatchObject({ fontSize: 30 });
      await editor.getByTestId('look-preset-project').click();
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('30px');
    } finally {
      await first.close().catch(() => {});
    }

    // restart on the same project (same user data): the same look
    const second = await launchApp({ userData });
    try {
      const { editor } = second.hook;
      const root = second.hook.sketchRoot;
      await toLayout(editor, 'production');
      await expect.poll(() => rootVar(editor, '--vj-font-size')).toBe('30px');
      expect(await rootVar(editor, '--vj-line-bg')).toBe('rgb(17 34 51 / 0.5)');
      await expect(editor.getByTestId('look-fontSize-input')).toHaveValue('30');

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
