// UI04 (decision 0017): Open / New Project choose their folder in the in-app folder browser, never
// an OS dialog. No test answer is set (`__renderRiffProjectDialogs` unset), so main answers
// `project:choose` with the browser's start folder and the page draws it. The OS dialogs of main
// are replaced by recorders: any call fails the test. As in project-open.spec.ts the relaunch is
// replaced by recording the folder in `__renderRiffProjectSwitches`.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';

test.describe.configure({ mode: 'serial' });

const clickMenu = (hook: Hook, id: string) =>
  hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click();
  }, id);

const switches = (hook: Hook) =>
  hook.app.evaluate(
    () =>
      (globalThis as { __renderRiffProjectSwitches?: string[] }).__renderRiffProjectSwitches ?? [],
  );

/** Replace main's OS dialogs with recorders (the test fails if the app still opens one). */
const trapDialogs = (hook: Hook) =>
  hook.app.evaluate(({ dialog }) => {
    const g = globalThis as { __dialogCalls?: string[] };
    g.__dialogCalls = [];
    for (const name of ['showOpenDialog', 'showSaveDialog', 'showMessageBox'] as const)
      (dialog as unknown as Record<string, unknown>)[name] = () => {
        g.__dialogCalls!.push(name);
        return Promise.resolve({ canceled: true, filePaths: [], response: 1 });
      };
  });
const dialogCalls = (hook: Hook) =>
  hook.app.evaluate(() => (globalThis as { __dialogCalls?: string[] }).__dialogCalls ?? []);

const writeProjects = (userData: string, last: string | null, recent: string[]) =>
  writeFileSync(
    join(userData, 'projects.json'),
    JSON.stringify({ kind: 'render-riff.projects', version: 1, last, recent }),
  );

const entries = (p: Page) =>
  p
    .getByTestId('folder-picker')
    .getByTestId('folder-picker-entry')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset['name']));

/** A flow that offers the import question (current work exists): answer it so the flow goes on. */
async function answerImportIfAsked(editor: Page) {
  const create = editor.getByTestId('import-create');
  if (await create.isVisible().catch(() => false)) await create.click();
}

test('Open Project: the in-app browser lists folders, marks projects, hides dot folders, opens by typed path', async () => {
  test.setTimeout(180_000);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'rr-e2e-ui04-open-'))); // main answers canonical paths (/private/var on macOS)
  const userData = join(tmp, 'userData');
  mkdirSync(userData);
  const parent = join(tmp, 'shows');
  const proj = join(parent, 'proj-a');
  mkdirSync(proj, { recursive: true });
  writeFileSync(
    join(proj, 'project.json'),
    JSON.stringify({
      kind: 'render-riff.project',
      version: 1,
      project: { name: 'proj-a', settings: {} },
    }),
  );
  mkdirSync(join(parent, 'plain'));
  mkdirSync(join(parent, '.secret'));
  writeFileSync(join(parent, 'a-file.txt'), 'x');
  writeProjects(userData, proj, [proj]);
  const app = await launchApp({ userData, sketchRoot: seedSketchRoot(join(tmp, 'Current')) });
  try {
    const { hook } = app;
    const { editor } = hook;
    await trapDialogs(hook);

    await clickMenu(hook, 'project-open');
    const picker = editor.getByTestId('folder-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('heading')).toHaveText('Open Project');
    // starts at the last project's parent: folders only, no hidden ones, the project marked
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(parent);
    // (the path field shows the folder before its listing has loaded)
    await expect.poll(() => entries(editor)).toEqual(['plain', 'proj-a']);
    await expect(
      picker.locator('[data-testid="folder-picker-entry"][data-name="proj-a"]'),
    ).toHaveAttribute('data-project', 'true');
    await picker.getByTestId('folder-picker-hidden').click();
    await expect.poll(() => entries(editor)).toEqual(['.secret', 'plain', 'proj-a']);
    await picker.getByTestId('folder-picker-hidden').click();
    await expect.poll(() => entries(editor)).toEqual(['plain', 'proj-a']);

    // keyboard: the list takes arrows and Enter; Backspace goes up
    const list = picker.getByTestId('folder-picker-list');
    await list.focus();
    await list.press('ArrowDown');
    await list.press('ArrowDown');
    await list.press('Enter'); // into proj-a
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(proj);
    await expect(picker.getByTestId('folder-picker-count')).toContainText(
      'this folder is a project',
    );
    await picker.getByTestId('folder-picker-list').press('Backspace');
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(parent);

    // Escape: nothing happens
    await picker.press('Escape');
    await expect(picker).toHaveCount(0);
    expect(await switches(hook)).toEqual([]);

    // typed path, Choose: the project is switched to
    await clickMenu(hook, 'project-open');
    await expect(picker).toBeVisible();
    const path = picker.getByTestId('folder-picker-path');
    await path.fill(proj);
    await path.press('Enter');
    await expect(picker.getByTestId('folder-picker-choose')).toContainText('proj-a');
    await picker.getByTestId('folder-picker-choose').click();
    await expect(picker).toHaveCount(0);
    await expect.poll(() => switches(hook)).toEqual([proj]);
    // a bad typed path stays inside the browser with its reason
    await clickMenu(hook, 'project-open');
    await path.fill(join(tmp, 'nowhere'));
    await path.press('Enter');
    await expect(picker.getByTestId('folder-picker-error')).toHaveText(
      'That folder does not exist',
    );
    await picker.getByTestId('folder-picker-cancel').click();

    expect(await dialogCalls(hook)).toEqual([]); // no OS dialog was ever opened
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('New Project: New Folder creates the folder in the browser, the project is made in it; a non-empty folder is refused inside', async () => {
  test.setTimeout(180_000);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'rr-e2e-ui04-new-')));
  const userData = join(tmp, 'userData');
  mkdirSync(userData);
  const parent = join(tmp, 'work');
  mkdirSync(parent);
  const busy = join(parent, 'busy');
  mkdirSync(busy);
  writeFileSync(join(busy, 'mine.txt'), 'x');
  writeProjects(userData, join(parent, 'old'), [join(parent, 'old')]);
  const app = await launchApp({ userData, sketchRoot: seedSketchRoot(join(tmp, 'Current')) });
  try {
    const { hook } = app;
    const { editor } = hook;
    await trapDialogs(hook);

    await clickMenu(hook, 'project-new');
    const picker = editor.getByTestId('folder-picker');
    await expect(picker.getByRole('heading')).toHaveText('New Project');
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(parent);

    // a folder that is not empty is refused by main, inside the browser (nothing is written)
    await picker.locator('[data-testid="folder-picker-entry"][data-name="busy"]').dblclick();
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(busy);
    await picker.getByTestId('folder-picker-choose').click();
    await expect(picker.getByTestId('folder-picker-error')).toContainText('not empty');
    await expect(picker).toBeVisible();
    expect(await switches(hook)).toEqual([]);
    expect(readFileSync(join(busy, 'mine.txt'), 'utf8')).toBe('x');
    await picker.getByTestId('folder-picker-up').click();
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(parent);

    // New Folder: refused name, then a good one; the browser goes into it
    await picker.getByTestId('folder-picker-new-folder').click();
    const name = picker.getByTestId('folder-picker-new-name');
    await name.fill('bad/name');
    await name.press('Enter');
    await expect(picker.getByTestId('folder-picker-error')).toContainText('cannot contain');
    await name.fill('busy');
    await name.press('Enter');
    await expect(picker.getByTestId('folder-picker-error')).toContainText('already exists');
    await name.fill('Fresh Show');
    await name.press('Enter');
    const fresh = join(parent, 'Fresh Show');
    await expect(picker.getByTestId('folder-picker-path')).toHaveValue(fresh);
    expect(existsSync(fresh)).toBe(true);
    await expect(picker.getByTestId('folder-picker-choose')).toContainText('Fresh Show');
    await picker.getByTestId('folder-picker-choose').click();
    await expect(picker).toHaveCount(0);
    // the import question (when the current folder has work) is in-app too
    await expect
      .poll(async () => {
        await answerImportIfAsked(editor);
        return switches(hook);
      })
      .toEqual([fresh]);
    expect(JSON.parse(readFileSync(join(fresh, 'project.json'), 'utf8'))).toMatchObject({
      project: { name: 'Fresh Show' },
    });
    expect(existsSync(join(fresh, 'default', 'acceleration.glsl'))).toBe(true);
    expect(await dialogCalls(hook)).toEqual([]);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the first-start picker uses the in-app browser for Open Project', async () => {
  test.setTimeout(180_000);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'rr-e2e-ui04-first-')));
  const userData = join(tmp, 'userData');
  mkdirSync(userData);
  const app = await launchApp({
    userData,
    sketchRoot: seedSketchRoot(join(tmp, 'Current')),
    env: { RENDER_RIFF_FIRST_START_PICKER: '1' },
  });
  try {
    const { hook } = app;
    const { editor } = hook;
    await trapDialogs(hook);
    await editor.getByTestId('picker-open').click();
    const folderPicker = editor.getByTestId('folder-picker');
    await expect(folderPicker).toBeVisible();
    // no last project: it starts at a place of the home folder family and has the quick places
    await expect(folderPicker.getByTestId('folder-picker-place-Home')).toBeVisible();
    await folderPicker.press('Escape');
    await expect(folderPicker).toHaveCount(0);
    await expect(editor.getByTestId('project-picker')).toBeVisible(); // still there
    expect(await dialogCalls(hook)).toEqual([]);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
