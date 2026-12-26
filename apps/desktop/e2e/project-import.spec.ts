// PJ04 (decision 0016 Q105): New Project from the fallback root offers importing the work that
// lives there. The temp sketch root (RENDER_RIFF_SKETCH_ROOT, an e2e override counts as the
// fallback root) gets an extra SDF map, an edited shader and the scene the editor autosaves; the
// native confirm is answered by `__renderRiffProjectDialogs.import` (default on).
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test, type Hook } from './fixtures';
import { flatPng } from './material-textures-ui-check';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, openInspector, toLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const cube: Entity = testEntity({
  id: 'pj04',
  name: 'pj04',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0.5, 0] },
  components: [],
});
const EDITED =
  'vec3 acceleration(vec3 position, vec3 velocity, float time) { return vec3(7.0); }\n';
const SDF = 'float sdfCustom(vec3 p) { return length(p) - 0.5; }\n';

const answer = (hook: Hook, a: { new?: string | null; import?: boolean | null }) =>
  hook.app.evaluate((_e, v) => {
    (globalThis as { __renderRiffProjectDialogs?: unknown }).__renderRiffProjectDialogs = v;
  }, a);
const clickNew = (hook: Hook) =>
  hook.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.getMenuItemById('project-new')?.click(),
  );
const switches = (hook: Hook) =>
  hook.app.evaluate(
    () =>
      (globalThis as { __renderRiffProjectSwitches?: string[] }).__renderRiffProjectSwitches ?? [],
  );
const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;

/** path -> sha1 of every file under `dir` (to prove the old root is untouched). */
function snapshot(dir: string, rel = '', out: Record<string, string> = {}) {
  for (const n of readdirSync(join(dir, rel))) {
    const r = rel === '' ? n : `${rel}/${n}`;
    if (statSync(join(dir, r)).isDirectory()) snapshot(dir, r, out);
    else
      out[r] = createHash('sha1')
        .update(readFileSync(join(dir, r)))
        .digest('hex');
  }
  return out;
}

async function workedApp(tmp: string) {
  const root = seedSketchRoot(join(tmp, 'Current'));
  const app = await launchApp({ sketchRoot: root });
  writeFileSync(join(root, 'default', 'acceleration.glsl'), EDITED); // an edited sample shader
  mkdirSync(join(root, 'sdf'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'custom.glsl'), SDF);
  await app.hook.editor.evaluate(
    (e) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [e] }]),
    cube,
  );
  return { root, app };
}

test('New Project with import on: the new project holds the work and opens the imported scene', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj04-on-'));
  const project = join(tmp, 'Imported');
  const { root, app } = await workedApp(tmp);
  try {
    await answer(app.hook, { new: project, import: true });
    await clickNew(app.hook);
    await expect.poll(() => switches(app.hook)).toEqual([project]);
    // the scene autosave was flushed into the old root before the copy
    const before = snapshot(root);
    expect(before['scenes/main.scene.json']).toBeDefined();
    expect(readFileSync(join(project, 'sdf', 'custom.glsl'), 'utf8')).toBe(SDF);
    expect(readFileSync(join(project, 'default', 'acceleration.glsl'), 'utf8')).toBe(EDITED);
    expect(existsSync(join(project, 'field', 'fieldUpdate.glsl'))).toBe(true); // sample part
    expect(existsSync(join(project, 'scenes', 'main.scene.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(project, 'project.json'), 'utf8'))).toMatchObject({
      project: { name: 'Imported' },
    });
    expect(snapshot(root)).toEqual(before); // nothing moved or deleted in the old root
    await app.close();
    const second = await launchApp({ sketchRoot: project });
    try {
      const s = await state(second.hook.editor);
      expect(s!.scene.entities.some((x) => x.id === 'pj04')).toBe(true); // opens on the imported scene
    } finally {
      await second.close();
    }
  } finally {
    await app.close().catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('New Project with import off: the sample only; the old root is unchanged', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj04-off-'));
  const project = join(tmp, 'Plain');
  const { root, app } = await workedApp(tmp);
  try {
    await answer(app.hook, { new: project, import: false });
    await clickNew(app.hook);
    await expect.poll(() => switches(app.hook)).toEqual([project]);
    const before = snapshot(root);
    expect(existsSync(join(project, 'sdf'))).toBe(false);
    expect(existsSync(join(project, 'scenes'))).toBe(false);
    expect(readFileSync(join(project, 'default', 'acceleration.glsl'), 'utf8')).not.toBe(EDITED);
    expect(before['sdf/custom.glsl']).toBeDefined();
    expect(readFileSync(join(root, 'default', 'acceleration.glsl'), 'utf8')).toBe(EDITED);
    expect(snapshot(root)).toEqual(before);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('cancelling the import question cancels New Project', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pj04-cancel-'));
  const project = join(tmp, 'Nope');
  const { app } = await workedApp(tmp);
  try {
    await answer(app.hook, { new: project, import: null });
    await clickNew(app.hook);
    await app.hook.editor.waitForTimeout(800);
    expect(await switches(app.hook)).toEqual([]);
    expect(existsSync(project)).toBe(false);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('RV01: a fresh folder whose only extra file is the autosaved default scene offers nothing to import', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-rv01-fresh-'));
  const project = join(tmp, 'First');
  const root = seedSketchRoot(join(tmp, 'Fresh'));
  const app = await launchApp({ sketchRoot: root });
  try {
    // the app wrote the default scene itself (first start of the folder)
    await expect
      .poll(() => existsSync(join(root, 'scenes', 'main.scene.json')), { timeout: 30_000 })
      .toBe(true);
    await answer(app.hook, { new: project }); // the import answer would default to on
    await clickNew(app.hook);
    await expect.poll(() => switches(app.hook)).toEqual([project]);
    expect(existsSync(join(project, 'scenes'))).toBe(false); // nothing was imported
    expect(existsSync(join(project, 'default', 'acceleration.glsl'))).toBe(true);
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

// RENDER_RIFF_SHOTS=<folder>: also a picture of the panel.
test('M4U: an image file dropped on the Project panel is copied into textures/ and can be chosen', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-m4u-drop-'));
  const root = seedSketchRoot(join(tmp, 'Show'));
  for (const dir of ['materials', 'textures']) mkdirSync(join(root, dir), { recursive: true });
  const own = flatPng([255, 0, 0]);
  writeFileSync(join(root, 'textures', 'wood.png'), own);
  const material = join(root, 'materials', 'paint.material.json');
  writeFileSync(material, JSON.stringify({ version: 1, id: 'paint' }));
  const dropped = join(tmp, 'wood.png');
  writeFileSync(dropped, flatPng([0, 255, 0]));
  writeFileSync(join(tmp, 'My bark.JPG'), 'not looked at here');
  writeFileSync(join(tmp, 'notes.txt'), 'x');
  const app = await launchApp({ sketchRoot: root });
  try {
    const { editor } = app.hook;
    await toLayout(editor, 'production');
    await openInspector(editor);
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    await expect(panel).toBeVisible();
    // files with a path of the OS: an <input type=file> gives them, a drop event carries them
    await editor.evaluate(() => {
      const input = document.createElement('input');
      Object.assign(input, { type: 'file', multiple: true, id: 'm4u-files' });
      document.body.append(input);
    });
    await editor
      .locator('#m4u-files')
      .setInputFiles([dropped, join(tmp, 'My bark.JPG'), join(tmp, 'notes.txt')]);
    await editor.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#m4u-files')!;
      const dataTransfer = new DataTransfer();
      for (const f of input.files!) dataTransfer.items.add(f);
      const target = document.querySelector('[data-slot="project-panel"]')!;
      for (const type of ['dragover', 'drop'])
        target.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
        );
      input.remove();
    });
    await expect(panel.locator('[data-slot="project-op-error"]')).toContainText(
      'Copied 2 images into textures/; 1 not copied: notes.txt: not an image',
    );
    // the one that was there stays as it was
    expect(readdirSync(join(root, 'textures')).sort()).toEqual([
      'My-bark.jpg',
      'wood-2.png',
      'wood.png',
    ]);
    expect(readFileSync(join(root, 'textures', 'wood.png'))).toEqual(own);
    await panel.locator('[data-item-folder="textures"]').dblclick();
    const item = panel.locator('[data-file-path="textures/wood-2.png"]');
    await expect(item).toBeVisible();
    const shots = process.env['RENDER_RIFF_SHOTS'];
    if (shots) await panel.screenshot({ path: join(shots, 'M4U-project.png') });

    // chosen for a material: by its Select, and dragged from the panel onto the row
    await panel.locator('[data-crumb-path=""]').click();
    await panel.locator('[data-item-folder="materials"]').dblclick();
    await panel.locator('[data-file-path="materials/paint.material.json"]').click();
    const texture = editor.getByTestId('material-texture-color');
    await texture.scrollIntoViewIfNeeded();
    await chooseOption(editor, 'material-texture-color', 'wood-2.png');
    const textures = () =>
      (JSON.parse(readFileSync(material, 'utf8')) as { textures?: unknown }).textures;
    await expect.poll(textures).toEqual({ color: 'wood-2.png' });
    await panel.locator('[data-crumb-path=""]').click();
    await panel.locator('[data-item-folder="textures"]').dblclick();
    await item.dragTo(editor.getByTestId('material-texture-metallic-field'));
    await expect.poll(textures).toEqual({ color: 'wood-2.png', metallic: 'wood-2.png' });
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
