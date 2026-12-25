// SV1: a scene file changed outside the app is not overwritten: an edit brings the notice, Reload
// takes the file (one undo step), Keep mine writes the editor's scene; a quit right after an edit
// (inside the autosave's debounce) saves it, and with an open question keeps it in a copy. DA2: that
// quit happens during Play, and the copy has the value marked "Keep after Stop" (only that one).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, play, toLayout } from './ui';

type Placed = { id: string; name: string; transform: { t: number[]; s: number[] } };
type SceneJson = { scene: { entities: Placed[] } };

const rename = (editor: Page, name: string) =>
  editor.evaluate((value) => {
    const hook = window.__renderRiffTest!.scene!;
    const id = hook.state()!.scene.entities[0]!.id;
    hook.apply!([{ op: 'set', id, path: ['name'], value }]);
  }, name);
const shown = (editor: Page) =>
  editor.evaluate(() => window.__renderRiffTest!.scene!.state()!.scene.entities[0]!.name);

test('SV1: outside change -> edit -> notice -> Reload and Keep mine; quit loses nothing', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-sv1-'));
  const userData = join(tmp, 'userData');
  const root = seedSketchRoot(join(tmp, 'show'));
  const file = join(root, 'scenes', 'main.scene.json');
  const nameIn = (path: string) =>
    (JSON.parse(readFileSync(path, 'utf8')) as SceneJson).scene.entities[0]!.name;
  /** What another program does: the same file with another name in it. */
  const outside = (name: string) => {
    const doc = JSON.parse(readFileSync(file, 'utf8')) as SceneJson;
    doc.scene.entities[0]!.name = name;
    writeFileSync(file, JSON.stringify(doc));
  };
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    let { editor } = app.hook;
    await toLayout(editor, 'production');
    const notice = editor.locator('[data-slot="scene-notice"]');
    await rename(editor, 'first');
    await expect.poll(() => nameIn(file)).toBe('first'); // the app's own save asks nothing

    outside('theirs');
    await rename(editor, 'mine');
    await expect(notice).toContainText('scenes/main.scene.json changed outside the app');
    expect(nameIn(file)).toBe('theirs');
    await editor.getByTestId('scene-notice-reload').click();
    await expect(notice).toBeHidden();
    expect(await shown(editor)).toBe('theirs');
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    expect(await shown(editor)).toBe('mine');
    await expect.poll(() => nameIn(file)).toBe('mine');

    outside('theirs 2');
    await rename(editor, 'mine 2');
    await expect(notice).toBeVisible();
    await editor.getByTestId('scene-notice-mine').click();
    await expect(notice).toBeHidden();
    await expect.poll(() => nameIn(file)).toBe('mine 2');

    // quit at once: the edit is still in the debounce
    await rename(editor, 'last');
    await app.close();
    app = null;
    expect(nameIn(file)).toBe('last');

    app = await launchApp({ userData, sketchRoot: root });
    ({ editor } = app.hook);
    outside('theirs 3');
    await rename(editor, 'mine 3');
    await expect(editor.locator('[data-slot="scene-notice"]')).toBeVisible();
    await play(app.hook);
    await editor.evaluate(() =>
      window.__renderRiffTest!.scene!.apply!([
        { op: 'set', id: 'particles', path: ['transform', 't'], value: [7, 0, 0] },
        { op: 'set', id: 'particles', path: ['transform', 's'], value: [3, 3, 3] },
      ]),
    );
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-particles').click();
    await editor.getByTestId('inspector-keep-transform-position').click();
    await app.close();
    app = null;
    expect(nameIn(file)).toBe('theirs 3');
    expect(nameIn(`${file}.mine1`)).toBe('mine 3');
    const mine = JSON.parse(readFileSync(`${file}.mine1`, 'utf8')) as SceneJson;
    const kept = mine.scene.entities.find((e) => e.id === 'particles')!.transform;
    expect(kept.t).toEqual([7, 0, 0]);
    expect(kept.s).not.toEqual([3, 3, 3]);
    expect(readdirSync(join(root, 'scenes')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
