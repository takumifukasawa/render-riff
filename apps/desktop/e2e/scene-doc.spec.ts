// SC01 (decision 0014): the editor window owns the scene document. Edits made through the
// editor's test hook (the same store functions the UI uses) reach the output window's mirror over
// the port (snapshot on link, then op batches); undo / redo too. The scene is autosaved to
// `<sketch folder>/scenes/main.scene.json` and a fresh app on the same sketch folder restores it;
// a corrupt file is kept as `.bad` and the editor starts from the scene the output last rendered
// (last-good.json), or from the default scene when last-good has none (SC05).
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { defaultScene } from '../../../packages/scene/src/defaults';
import { expect, lastGoodFileOf, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import {
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[], layer?: 'scene' | 'runtime') =>
  p.evaluate(([o, l]) => window.__renderRiffTest!.scene!.apply!(o, l), [ops, layer] as const);
const cube = (id: string, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 0.5, 0] },
    components: [],
  });

/** The output mirror shows exactly the editor's document (both layers). */
async function expectInSync(editor: Page, output: Page): Promise<void> {
  const e = await state(editor);
  expect(e).not.toBeNull();
  await expect
    .poll(async () => {
      const o = await state(output);
      return o && { scene: o.scene, runtime: o.runtime, source: o.source };
    })
    .toEqual({ scene: e!.scene, runtime: e!.runtime, source: 'editor' });
}

test('editor edits reach the output; the scene survives a restart; a bad file falls back to last-good, else the default', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc01-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc01-sketches-')));
  const file = join(sketchRoot, 'scenes', 'main.scene.json');
  const lastGoodFile = lastGoodFileOf(userData, sketchRoot);
  const run = async (body: (editor: Page, output: Page) => Promise<void>) => {
    const app = await launchApp({ userData, sketchRoot });
    try {
      await body(app.hook.editor, app.hook.page);
    } finally {
      await app.close();
    }
  };
  let expected: SceneStateView['scene'] | null = null;
  try {
    // 1) first start: no scene file -> created (default scene); edits, a coalesced drag, undo / redo
    await run(async (editor, output) => {
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
        kind: 'render-riff.scene',
        version: 3,
        // SC02: the default scene holds the particles / grid / capture source entities
        scene: defaultScene(),
      });
      await apply(editor, [{ op: 'add', entities: [cube('a'), cube('b', 'a')] }]);
      await apply(editor, [{ op: 'add', entities: [cube('c')] }]);
      await apply(editor, [{ op: 'reparent', id: 'c', parent: 'a' }]);
      await editor.evaluate(() => {
        const h = window.__renderRiffTest!.scene!;
        h.begin!('Move', true);
        for (let i = 1; i <= 30; i++)
          h.apply!([{ op: 'set', id: 'b', path: ['transform', 't', 0], value: i / 10 }]);
        h.commit!();
      });
      await apply(
        editor,
        [{ op: 'add', entities: [withRole(cube('spark'), roleSpec('empty', undefined, {}))] }],
        'runtime',
      );
      await expectInSync(editor, output);
      expect((await state(output))!.scene.entities.find((x) => x.id === 'b')!.transform.t[0]).toBe(
        3,
      );
      // one undo step for the whole drag
      await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
      await expectInSync(editor, output);
      expect((await state(output))!.scene.entities.find((x) => x.id === 'b')!.transform.t[0]).toBe(
        0,
      );
      await editor.evaluate(() => window.__renderRiffTest!.scene!.redo!());
      await apply(editor, [
        { op: 'set', id: 'a', path: rolePathOf('mesh', 'color'), value: [0, 1, 0] },
      ]);
      await expectInSync(editor, output);
      expected = (await state(editor))!.scene;
      // autosave (debounced) wrote it; the runtime layer is not in the file
      await expect
        .poll(async () => (JSON.parse(await readFile(file, 'utf8')) as { scene: unknown }).scene)
        .toEqual(expected);
      // the output saved it in last-good (HUD tick, at most once a second)
      await expect
        .poll(async () => {
          try {
            return (JSON.parse(await readFile(lastGoodFile, 'utf8')) as { scene?: unknown }).scene;
          } catch {
            return null;
          }
        })
        .toEqual({ name: 'main', scene: expected });
    });

    // 2) restart on the same sketch folder: the editor loads the file, the output gets it
    await run(async (editor, output) => {
      await expect.poll(async () => (await state(editor))?.origin).toBe('file');
      const e = (await state(editor))!;
      expect(e.scene).toEqual(expected);
      expect(e.runtime.entities).toEqual([]); // the runtime layer is never saved
      expect(e.canUndo).toBe(false); // history starts fresh
      await expectInSync(editor, output);
    });

    // 3) a corrupt file: kept as .bad, the editor starts from the last-good scene and saves it
    await writeFile(file, '{ corrupt');
    await run(async (editor, output) => {
      await expect.poll(async () => (await state(editor))?.origin).toBe('last-good');
      expect((await state(editor))!.scene).toEqual(expected);
      expect(await readFile(`${file}.bad`, 'utf8')).toBe('{ corrupt');
      await expectInSync(editor, output);
      await expect
        .poll(async () => (JSON.parse(await readFile(file, 'utf8')) as { scene: unknown }).scene)
        .toEqual(expected);
    });

    // 4) a corrupt file and no last-good: the default scene (SC05), saved over the bad file
    await rm(lastGoodFile, { force: true });
    await writeFile(file, '{ corrupt again');
    await run(async (editor, output) => {
      await expect.poll(async () => (await state(editor))?.origin).toBe('default');
      expect((await state(editor))!.scene).toEqual(defaultScene());
      expect(await readFile(`${file}.bad`, 'utf8')).toBe('{ corrupt again');
      await expectInSync(editor, output);
      await expect
        .poll(async () => (JSON.parse(await readFile(file, 'utf8')) as { scene: unknown }).scene)
        .toEqual(defaultScene());
    });
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

test('an output reload gets a fresh snapshot of the editor scene', async () => {
  test.setTimeout(240_000);
  const app = await launchApp(); // own app: the reload must not disturb the shared one
  try {
    const { editor, page: output } = app.hook;
    await expect.poll(async () => (await state(editor)) !== null).toBe(true);
    await apply(editor, [{ op: 'add', entities: [cube('reload-me')] }]);
    await expectInSync(editor, output);
    await output.reload();
    await output.waitForFunction(() => window.__renderRiffTest?.scene !== undefined, null, {
      timeout: 90_000,
    });
    await expectInSync(editor, output);
  } finally {
    await app.close();
  }
});
