// PB07 (decision 0016 Q130): a fixed function's file (here a lane's update.glsl) is stored per
// project in project.json, so a Project panel Rename of it survives a restart: after the app
// starts again on the same project, the lane uses the renamed file with the user's code, nothing
// is created under the old name (not by the editor's Code tab, not by the stage-3 loader of the
// output window), and the rename asked no question.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { expect, launchApp, test, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const LANE = 'vfx.pointcloud.update';
const USER = '// pb07-user-lane-code\n';
const fnList = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.functions!.list());
const laneEntry = async (editor: Page) => (await fnList(editor)).find((f) => f.id === LANE);
const functionFiles = (root: string): unknown =>
  (
    JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as {
      project: { settings: { functionFiles?: unknown } };
    }
  ).project.settings.functionFiles;

test('a renamed lane file is kept across a restart: the lane uses it, the old name is not re-created', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pb07-'));
  const root = seedSketchRoot(join(tmp, 'show'));
  mkdirSync(join(root, 'vfx-pointcloud'), { recursive: true });
  writeFileSync(join(root, 'vfx-pointcloud', 'update.glsl'), USER);
  const userData = join(tmp, 'userData');
  mkdirSync(userData, { recursive: true });
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    {
      const { editor } = app.hook;
      await toLayout(editor, 'production');
      await activateTab(editor, 'Project');
      const panel = editor.locator('[data-slot="project-panel"]');
      const contents = panel.locator('[data-slot="project-contents"]');
      const input = panel.getByTestId('project-rename-input');
      const confirm = panel.locator('[data-slot="project-confirm"]');
      await panel.getByRole('button', { name: 'Refresh' }).click();
      expect(await laneEntry(editor)).toMatchObject({ file: 'update.glsl' });
      expect(functionFiles(root)).toBeUndefined(); // an old project: every default

      await contents.locator('[data-item-folder="vfx-pointcloud"]').dblclick();
      const lane = contents.locator('[data-file-path="vfx-pointcloud/update.glsl"]');
      await lane.focus();
      await editor.keyboard.press('F2');
      await input.fill('mine.glsl');
      await input.press('Enter');
      await expect(input).toHaveCount(0);
      await expect(confirm).toHaveCount(0); // no "this session only" question any more
      await expect(panel.locator('[data-slot="project-op-status"]')).toContainText(
        'Renamed vfx-pointcloud/update.glsl to vfx-pointcloud/mine.glsl',
      );
      await expect(panel.locator('[data-slot="project-op-error"]')).toHaveCount(0);
      await expect.poll(() => laneEntry(editor).then((f) => f?.file)).toBe('mine.glsl');
      // main wrote it into project.json
      expect(functionFiles(root)).toEqual({ [LANE]: 'vfx-pointcloud/mine.glsl' });
      expect(readFileSync(join(root, 'vfx-pointcloud', 'mine.glsl'), 'utf8')).toBe(USER);
      expect(existsSync(join(root, 'vfx-pointcloud', 'update.glsl'))).toBe(false);
    }
    await app.close();
    app = null;

    // ---- restart on the same project ----
    app = await launchApp({ userData, sketchRoot: root });
    {
      const { editor, page } = app.hook;
      await toLayout(editor, 'production');
      await expect.poll(() => laneEntry(editor).then((f) => f?.file)).toBe('mine.glsl');
      expect(await laneEntry(editor)).toMatchObject({ sketch: 'vfx-pointcloud' });
      await editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), LANE);
      await expect
        .poll(() => editor.evaluate((id) => window.__renderRiffTest!.functions!.text(id), LANE))
        .toBe(USER);
      // the output window's stage-3 loader reads the mapped file too
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await editor.waitForTimeout(2000); // a fallback re-creation of the old name would show by now
      expect(existsSync(join(root, 'vfx-pointcloud', 'update.glsl'))).toBe(false);
      expect(readFileSync(join(root, 'vfx-pointcloud', 'mine.glsl'), 'utf8')).toBe(USER);
      expect(functionFiles(root)).toEqual({ [LANE]: 'vfx-pointcloud/mine.glsl' });
    }
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
