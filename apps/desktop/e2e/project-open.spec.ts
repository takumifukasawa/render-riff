// PJ02 (decision 0016): File > New Project / Open Project / Open Recent, the first-start picker,
// the header's project name. The native dialog cannot be driven, so main (e2e builds only) answers
// it from `globalThis.__renderRiffProjectDialogs`, and the relaunch is replaced by recording the
// folder in `globalThis.__renderRiffProjectSwitches` (the app keeps running, so the state the
// editor left behind is observable). Each app has its own userData (projects.json) and project.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import { expect, launchApp, test, type Hook, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { withLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const SAMPLE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../sketches');
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const projectsJson = (userData: string) =>
  readJson(join(userData, 'projects.json')) as { last: string | null; recent: string[] };

const cube: Entity = testEntity({
  id: 'pj02',
  name: 'pj02',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0.5, 0] },
  components: [],
});

const writeProjects = (userData: string, last: string | null, recent: string[]) =>
  writeFileSync(
    join(userData, 'projects.json'),
    JSON.stringify({ kind: 'render-riff.projects', version: 1, last, recent }),
  );

const clickMenu = (hook: Hook, id: string) =>
  hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click();
  }, id);

const menuItem = (hook: Hook, id: string) =>
  hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item ? { label: item.label, enabled: item.enabled } : null;
  }, id);

const answer = (
  hook: Hook,
  a: { new?: string | null; open?: string | null; import?: boolean | null },
) =>
  hook.app.evaluate((_e, v) => {
    (globalThis as { __renderRiffProjectDialogs?: unknown }).__renderRiffProjectDialogs = v;
  }, a);

const switches = (hook: Hook) =>
  hook.app.evaluate(
    () =>
      (globalThis as { __renderRiffProjectSwitches?: string[] }).__renderRiffProjectSwitches ?? [],
  );

const playState = (editor: Page) => editor.evaluate(() => window.__renderRiffPlay!.state());

test('File menu: New / Open / Open Recent switch the project, saving the scene and stopping Play first', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj02-'));
  const userData = join(tmp, 'userData');
  mkdirSync(userData);
  const root = seedSketchRoot(join(tmp, 'Current'));
  const other = join(tmp, 'other-show');
  mkdirSync(other);
  const gone = join(tmp, 'gone-show');
  writeProjects(userData, null, [other, gone]);
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    const { hook } = app;
    const { editor } = hook;

    // the header shows the project's name (project.json "Sample"); no picker without the force
    await withLayout(editor, 'production', async () => {
      await expect(editor.getByTestId('header-project')).toHaveText('Sample');
    });
    await expect(editor.getByTestId('project-picker')).toHaveCount(0);

    // Open Recent: the existing folder is enabled, the missing one greyed
    expect(await menuItem(hook, 'project-new')).toMatchObject({ label: 'New Project...' });
    expect(await menuItem(hook, 'project-open')).toMatchObject({ label: 'Open Project...' });
    expect(await menuItem(hook, 'project-recent:0')).toMatchObject({ enabled: true });
    expect(await menuItem(hook, 'project-recent:0')).toMatchObject({
      label: expect.stringContaining('other-show'),
    });
    expect(await menuItem(hook, 'project-recent:1')).toMatchObject({ enabled: false });
    expect(await menuItem(hook, 'project-remove-missing')).toMatchObject({ enabled: true });

    // Open Recent -> relaunch into it; project.json is written into the folder that had none
    await clickMenu(hook, 'project-recent:0');
    await expect.poll(() => switches(hook)).toEqual([other]);
    expect(existsSync(join(other, 'project.json'))).toBe(true);
    expect(projectsJson(userData)).toMatchObject({ last: other });

    // New Project: the dialog's answer is the new folder; it is a copy of the sample + a project.json
    const fresh = join(tmp, 'New Show');
    // this test is about the sample copy (RV01: an untouched autosaved scene is not offered anyway)
    await answer(hook, { new: fresh, import: false });
    await clickMenu(hook, 'project-new');
    await expect.poll(() => switches(hook)).toEqual([other, fresh]);
    expect(readJson(join(fresh, 'project.json'))).toEqual({
      kind: 'render-riff.project',
      version: 1,
      project: { name: 'New Show', settings: { surfaceMigrated: true } },
    });
    expect(existsSync(join(fresh, 'default', 'acceleration.glsl'))).toBe(true);
    expect(existsSync(join(fresh, 'scenes'))).toBe(false); // local work is not part of the sample
    expect(projectsJson(userData)).toMatchObject({ last: fresh, recent: [fresh, other, gone] });

    // a cancelled dialog changes nothing
    await answer(hook, { open: null });
    await clickMenu(hook, 'project-open');
    await editor.waitForTimeout(500);
    expect(await switches(hook)).toEqual([other, fresh]);

    // before a switch: an unsaved scene edit is flushed, Play is stopped
    await editor.evaluate(
      (e) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [e] }]),
      cube,
    );
    await editor.evaluate(() => window.__renderRiffPlay!.run('toggle'));
    expect(await playState(editor)).toEqual({ mode: 'play', target: 'pie' });
    const third = join(tmp, 'third');
    mkdirSync(third);
    await answer(hook, { open: third });
    await clickMenu(hook, 'project-open');
    await expect.poll(() => switches(hook)).toEqual([other, fresh, third]);
    expect(await playState(editor)).toEqual({ mode: 'edit', target: null });
    const scene = readJson(join(root, 'scenes', 'main.scene.json')) as {
      scene: { entities: { id: string }[] };
    };
    expect(scene.scene.entities.some((e) => e.id === 'pj02')).toBe(true);

    // Remove Missing drops the vanished folder, Clear Recent empties the list (menu rebuilt)
    await clickMenu(hook, 'project-remove-missing');
    await expect.poll(() => projectsJson(userData).recent).not.toContain(gone);
    await clickMenu(hook, 'project-clear-recent');
    await expect.poll(() => projectsJson(userData).recent).toEqual([]);
    await expect
      .poll(() => menuItem(hook, 'project-clear-recent').then((i) => i?.enabled))
      .toBe(false);
    expect(projectsJson(userData).last).toBe(third);
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a project made by New Project shows its name in the header', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj02-name-'));
  const project = join(tmp, 'Night Set');
  const first = await launchApp({ sketchRoot: seedSketchRoot(join(tmp, 'a')) });
  try {
    await answer(first.hook, { new: project });
    await clickMenu(first.hook, 'project-new');
    await expect.poll(() => switches(first.hook)).toEqual([project]);
  } finally {
    await first.close();
  }
  const second = await launchApp({ sketchRoot: project });
  try {
    await withLayout(second.hook.editor, 'production', async () => {
      await expect(second.hook.editor.getByTestId('header-project')).toHaveText('Night Set');
    });
  } finally {
    await second.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the first-start picker shows when forced: recent list, New, Open, the sample project', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj02-picker-'));
  const userData = join(tmp, 'userData');
  mkdirSync(userData);
  const a = join(tmp, 'show-a');
  mkdirSync(a);
  const gone = join(tmp, 'show-gone');
  writeProjects(userData, null, [a, gone]);
  const app = await launchApp({
    userData,
    sketchRoot: seedSketchRoot(join(tmp, 'Current')),
    env: { RENDER_RIFF_FIRST_START_PICKER: '1' },
  });
  try {
    const { hook } = app;
    const { editor } = hook;
    const picker = editor.getByTestId('project-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('picker-new')).toBeVisible();
    await expect(picker.getByTestId('picker-open')).toBeVisible();
    await expect(picker.getByTestId('picker-sample')).toBeVisible();
    await expect(picker.getByTestId('picker-recent-0')).toContainText('show-a');
    await expect(picker.getByTestId('picker-recent-0')).toBeEnabled();
    await expect(picker.getByTestId('picker-recent-1')).toBeDisabled(); // missing: greyed
    // a missing entry can be removed
    await picker.getByTestId('picker-remove-1').click();
    await expect(picker.getByTestId('picker-recent-1')).toHaveCount(0);
    expect(projectsJson(userData).recent).toEqual([a]);
    // Open Recent from the picker switches
    await picker.getByTestId('picker-recent-0').click();
    await expect.poll(() => switches(hook)).toEqual([a]);
    // the sample project (dev: the repo's sketches/)
    await picker.getByTestId('picker-sample').click();
    await expect.poll(() => switches(hook)).toEqual([a, SAMPLE]);

    // RV01 (review try-out F2): a failed choice says why inside the picker (and in the Console)
    const busy = join(tmp, 'busy');
    mkdirSync(busy);
    writeFileSync(join(busy, 'mine.txt'), 'x');
    await answer(hook, { new: busy, import: false });
    await picker.getByTestId('picker-new').click();
    await expect(picker.getByTestId('picker-error')).toContainText('folder is not empty');
    await expect(picker.getByTestId('picker-error')).not.toContainText('Error invoking');
    expect(await switches(hook)).toEqual([a, SAMPLE]);
    expect(readFileSync(join(busy, 'mine.txt'), 'utf8')).toBe('x'); // nothing written into it
    // RV01 (F5): File > Clear Recent reaches the picker's list at once
    await clickMenu(hook, 'project-clear-recent');
    await expect(picker.getByTestId('picker-recent-empty')).toBeVisible();
    // RV01 (F2): "Continue without a project" closes the picker, the app stays on its folder
    await picker.getByTestId('picker-continue').click();
    await expect(editor.getByTestId('project-picker')).toHaveCount(0);
    expect(await switches(hook)).toEqual([a, SAMPLE]);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
