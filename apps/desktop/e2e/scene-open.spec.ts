// PB03 (decision 0016 Q122, "Implemented (PB03)"): open another scene of the project without a
// relaunch. New Scene / Open Scene from the palette, the edits of each scene kept in its own file,
// undo history reset, the output follows (its mirror's name), Play stopped by a switch (the Play
// edits thrown away), the open scene remembered per project in userData (an editor reload and an
// app restart reopen it; a missing file falls back to main with a line). Own app: it changes the
// open scene.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import { expect, launchApp, test, type Hook, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { play, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const cube = (id: string): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0.5, 0] } },
  components: {},
});

const ids = (scene: { entities: { id: string }[] }) => scene.entities.map((e) => e.id);
const fileIds = (root: string, name: string) =>
  ids(
    (
      JSON.parse(readFileSync(join(root, 'scenes', `${name}.scene.json`), 'utf8')) as {
        scene: { entities: { id: string }[] };
      }
    ).scene,
  );
const editorState = (editor: Page) =>
  editor.evaluate(() => window.__renderRiffTest!.scene!.state()!);
const outputName = (hook: Hook) =>
  hook.page.evaluate(() => window.__renderRiffTest!.scene!.state()?.name ?? null);
const add = (editor: Page, e: Entity) =>
  editor.evaluate((x) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [x] }]), e);
const flush = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
const open = (editor: Page, rel: string) =>
  editor.evaluate((p) => window.__renderRiffTest!.scene!.open!(p), rel);

async function palette(editor: Page, query: string) {
  await editor.keyboard.press('Control+K');
  await expect(editor.getByTestId('palette')).toBeVisible();
  await editor.getByTestId('palette-input').fill(query);
}

test('New Scene / Open Scene switch scenes in place; each keeps its edits; Play stops; remembered', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pb03-'));
  const userData = join(tmp, 'userData');
  const root = seedSketchRoot(join(tmp, 'show'));
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    let { hook } = app;
    let { editor } = hook;
    await toLayout(editor, 'production');
    await expect.poll(async () => (await editorState(editor)).name).toBe('main');

    // New Scene from the palette: a bad name is refused in place, a good one creates + opens it
    await palette(editor, 'scene.new bad/name');
    await expect(editor.getByTestId('palette-row').first()).toContainText('letters, digits');
    await editor.getByTestId('palette-input').fill('scene.new second');
    await editor.keyboard.press('Enter');
    await expect(editor.getByTestId('palette')).toBeHidden();
    await expect.poll(async () => (await editorState(editor)).name).toBe('second');
    expect(existsSync(join(root, 'scenes', 'second.scene.json'))).toBe(true);
    await expect.poll(() => outputName(hook)).toBe('second');

    // edit the second scene
    await add(editor, cube('pb03-b'));
    await flush(editor);
    expect(fileIds(root, 'second')).toContain('pb03-b');

    // Open Scene from the palette lists the project's scenes; back to main
    await palette(editor, 'scene.open ');
    const rows = editor.getByTestId('palette-row');
    await expect(rows).toHaveCount(2);
    await editor.getByTestId('palette-input').fill('scene.open scenes/main.scene.json');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => (await editorState(editor)).name).toBe('main');
    const main = await editorState(editor);
    expect(main.undoDepth).toBe(0); // the history of the other scene is gone
    expect(ids(main.scene)).not.toContain('pb03-b');
    await expect.poll(() => outputName(hook)).toBe('main');

    // an edit in main is flushed by the switch (no explicit save)
    await add(editor, cube('pb03-a'));
    expect(await open(editor, 'scenes/second.scene.json')).toEqual({ ok: true, name: 'second' });
    expect(fileIds(root, 'main')).toContain('pb03-a');
    expect(ids((await editorState(editor)).scene)).toContain('pb03-b');
    expect(ids((await editorState(editor)).scene)).not.toContain('pb03-a');
    // and back: the first scene's edits are intact
    expect(await open(editor, 'scenes/main.scene.json')).toEqual({ ok: true, name: 'main' });
    expect(ids((await editorState(editor)).scene)).toContain('pb03-a');
    expect(fileIds(root, 'second')).toContain('pb03-b');
    // a file that is not a scene is refused with its reason
    expect(await open(editor, 'sdf/x.glsl')).toMatchObject({ ok: false });

    // Play during a switch: stopped first, the Play edit is never saved
    await play(hook, 'standalone');
    await add(editor, cube('pb03-play'));
    expect(await open(editor, 'scenes/second.scene.json')).toEqual({ ok: true, name: 'second' });
    expect(await editor.evaluate(() => window.__renderRiffPlay!.state())).toEqual({
      mode: 'edit',
      target: null,
    });
    await expect
      .poll(() => hook.page.evaluate(() => window.__renderRiffTest!.play!.playing()))
      .toBe(false);
    expect(fileIds(root, 'main')).not.toContain('pb03-play');
    expect(fileIds(root, 'main')).toContain('pb03-a');

    // remembered per project in userData (not in the project folder)
    const state = readdirSync(join(userData, 'project-state'));
    expect(state).toHaveLength(1);
    expect(
      JSON.parse(readFileSync(join(userData, 'project-state', state[0]!), 'utf8')),
    ).toMatchObject({ openScene: 'second' });
    expect(readFileSync(join(root, 'project.json'), 'utf8')).not.toContain('second');

    // an editor reload reopens the open scene
    await editor.reload();
    await editor.waitForFunction(() => window.__renderRiffTest?.scene?.state()?.name != null);
    expect((await editorState(editor)).name).toBe('second');

    // the app restarted on the same project reopens it too
    await app.close();
    app = await launchApp({ userData, sketchRoot: root });
    ({ hook } = app);
    ({ editor } = hook);
    await expect.poll(async () => (await editorState(editor)).name).toBe('second');
    expect(ids((await editorState(editor)).scene)).toContain('pb03-b');
    await expect.poll(() => outputName(hook)).toBe('second');

    // its file gone: main opens, with a line saying why
    await app.close();
    app = null;
    unlinkSync(join(root, 'scenes', 'second.scene.json'));
    app = await launchApp({ userData, sketchRoot: root });
    ({ hook } = app);
    ({ editor } = hook);
    await expect.poll(async () => (await editorState(editor)).name).toBe('main');
    expect(ids((await editorState(editor)).scene)).toContain('pb03-a');
    expect(hook.consoleLog.join('\n')).toContain('scenes/second.scene.json is missing');
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
