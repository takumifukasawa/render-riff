// P401 (decision 0015 addendum Q68): the Post Process Volume actor holds the Post / Grade settings.
//  - the Add menu offers Post Process Volume; the global Post Process section selects the volume;
//  - an inspector edit of bloom intensity is a scene edit: the game view changes, Cmd+Z restores
//    it (readback), and a restart keeps it (scene file);
//  - a palette `param.set` (the MIDI path: the same live params) moves the look live, creates no
//    undo step and leaves the authored value; the row shows the live value;
//  - deleting the volume falls back to the neutral post (bloom off); undo brings it back;
//  - a scene file of version 3 (no volume) migrates to a volume holding the values the app had:
//    the game view is identical before / after (readback).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { defaultScene, LEGACY_VFX_LANES, POST_PROCESS_ACTOR } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openSettings, toLayout } from './ui';
import { roleDataOf, rolePathOf, roleTypeOf } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const postValues = (page: Page) =>
  page.evaluate(() => window.__renderRiffTest!.graph.failure.postValues());
const post = async (page: Page, id: string) => (await postValues(page))[id];
const volume = async (editor: Page) =>
  (await state(editor))!.scene.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR);
const authored = async (editor: Page, group: string, key: string) =>
  (roleDataOf(await volume(editor))[group] as Record<string, unknown> | undefined)?.[key];

/** The stage-3 view open (a restart may have reopened it already: R413). */
async function openStage3(editor: Page, page: Page): Promise<void> {
  const open = () => page.evaluate(() => window.__renderRiffStage3 !== undefined);
  const t0 = Date.now();
  while (!(await open()) && Date.now() - t0 < 8_000) await page.waitForTimeout(250);
  if (!(await open())) await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  // F403: the hook is installed before the first stage-3 frame and graph.json() describes the
  // LAST frame's views: wait until a frame with the game view ran before reading it
  await page.waitForFunction(
    () => window.__renderRiffTest?.graph.json()?.views.some((v) => v.name === 'game') === true,
    null,
    { timeout: 30_000 },
  );
}

/** The game view's `encoded`: a centre block of texels + the whole-image mean. */
const gameSig = (page: Page): Promise<string> =>
  page.evaluate(async () => {
    const t = window.__renderRiffTest!;
    const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
    const box = await t.graph.read('game', 'encoded', {
      x: Math.floor(size.width / 2) - 100,
      y: Math.floor(size.height / 2) - 60,
      width: 200,
      height: 120,
    });
    const mean = (await t.graph.sample('game', 'encoded')).mean;
    return JSON.stringify([mean, box.data]);
  });

/** The settled game-view signature (two equal readbacks in a row). */
async function settledSig(page: Page): Promise<string> {
  let last = await gameSig(page);
  await expect
    .poll(
      async () => {
        const next = await gameSig(page);
        const same = next === last;
        last = next;
        return same;
      },
      { timeout: 30_000, intervals: [300] },
    )
    .toBe(true);
  return last;
}

async function typeNumber(editor: Page, testId: string, v: string): Promise<void> {
  await editor.getByTestId(testId).click();
  await editor.keyboard.type(v);
  await editor.keyboard.press('Enter');
}

test('the volume authors the look: inspector edit (undo, restart), palette live move, delete = neutral', async () => {
  test.setTimeout(400_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-p401-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-p401-sk-')));
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = app.hook;
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      // the Add menu offers it (Effects)
      await editor.getByTestId('hierarchy-add').click();
      await expect(editor.getByTestId('hierarchy-add-post-process-volume')).toBeVisible();
      await editor.keyboard.press('Escape');
      await expect(editor.getByTestId('hierarchy-add-post-process-volume')).toBeHidden();

      // the global Post Process section names the default volume and selects it
      await openSettings(editor);
      await expect(editor.getByTestId('inspector-post-volume-name')).toHaveText(
        'Post Process Volume',
      );
      await editor.getByTestId('inspector-post-volume-select').click();
      await expect(editor.getByTestId('inspector-section-entity-a-postProcess')).toBeVisible();

      await openStage3(editor, page);
      // bloom from every pixel, so its intensity shows in the picture
      await typeNumber(editor, 'inspector-post-bloom-threshold', '0');
      await expect.poll(() => post(page, 'bloom.threshold')).toBe(0);
      const base = await settledSig(page);
      const steps = (await state(editor))!.undoDepth!;

      await typeNumber(editor, 'inspector-post-bloom-intensity', '6');
      await expect.poll(() => authored(editor, 'bloom', 'intensity')).toBe(6);
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(6);
      expect((await state(editor))!.undoDepth).toBe(steps + 1);
      const brighter = await settledSig(page);
      expect(brighter, 'the game view changes with the bloom intensity').not.toBe(base);

      // Cmd+Z (Hierarchy focused: a scene edit scope) restores the authored value and the picture
      await activateTab(editor, 'Hierarchy');
      await editor.keyboard.press('ControlOrMeta+Z');
      await expect.poll(() => authored(editor, 'bloom', 'intensity')).toBe(1);
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(1);
      expect(await settledSig(page)).toBe(base);

      // an edit kept for the restart
      await typeNumber(editor, 'inspector-post-bloom-intensity', '2.5');
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(2.5);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await app.close();
    }

    const again = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = again.hook;
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('file');
      expect(await authored(editor, 'bloom', 'intensity')).toBe(2.5);
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(2.5);
      await toLayout(editor, 'production');
      await openSettings(editor);
      await editor.getByTestId('inspector-post-volume-select').click();

      // the palette (`param.set`, the path MIDI takes too) moves the live value: no undo step,
      // the scene keeps its authored value, the row shows the live one
      const steps = (await state(editor))!.undoDepth!;
      await editor.locator('.cm-content').click();
      await editor.keyboard.press('Control+K');
      await expect(editor.getByTestId('palette-input')).toBeFocused();
      await editor.getByTestId('palette-input').fill('bloom.intensity 4');
      await editor.keyboard.press('Enter');
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(4);
      expect((await state(editor))!.undoDepth).toBe(steps);
      expect(await authored(editor, 'bloom', 'intensity')).toBe(2.5);
      await expect(editor.getByTestId('inspector-post-bloom-intensity-live')).toHaveText(
        /live 4\.0/,
        { timeout: 10_000 },
      );
      // an unrelated scene edit does not reset the live move
      await editor.evaluate(
        (path) =>
          window.__renderRiffTest!.scene!.apply!([{ op: 'set', id: 'grid', path, value: false }]),
        rolePathOf('grid', 'enabled'),
      );
      await page.waitForTimeout(300);
      expect(await post(page, 'bloom.intensity')).toBe(4);

      // deleting the volume: the neutral post (bloom off); undo brings the volume back
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-row-post-process').click();
      await editor.keyboard.press('Delete');
      await expect.poll(async () => (await volume(editor)) === undefined).toBe(true);
      await expect.poll(() => post(page, 'bloom.enabled')).toBe(false);
      await openSettings(editor);
      await expect(editor.getByTestId('inspector-post-volume-add')).toBeVisible();
      await editor.keyboard.press('ControlOrMeta+Z');
      await expect.poll(async () => (await volume(editor)) !== undefined).toBe(true);
      await expect.poll(() => post(page, 'bloom.enabled')).toBe(true);
      await expect.poll(() => post(page, 'bloom.intensity')).toBe(2.5); // a new winner: all its values
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

test('a version-3 scene file migrates to a volume: the game view is identical (readback)', async () => {
  test.setTimeout(400_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-p401-mig-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-p401-mig-sk-')));
  try {
    let before: string;
    let beforePost: Record<string, unknown>;
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = app.hook;
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await openStage3(editor, page);
      before = await settledSig(page);
      beforePost = await postValues(page);
    } finally {
      await app.close();
    }
    // the scene file as a pre-P401 build wrote it: scene version 3, no volume (and no VFX lane
    // entities: those came with scene version 8, G1d)
    const laneIds = new Set(LEGACY_VFX_LANES.map((l) => l.lane));
    const v3 = {
      version: 3,
      entities: defaultScene().entities.filter(
        (e) => roleTypeOf(e) !== POST_PROCESS_ACTOR && !laneIds.has(e.id),
      ),
    };
    mkdirSync(join(sketchRoot, 'scenes'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'scenes', 'main.scene.json'),
      `${JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: v3 }, null, 2)}\n`,
    );
    const again = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = again.hook;
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('file');
      const vol = await volume(editor);
      expect(vol?.id).toBe('post-process');
      expect((await state(editor))!.scene).toEqual(defaultScene());
      await openStage3(editor, page);
      expect(await postValues(page)).toEqual(beforePost);
      expect(await settledSig(page)).toBe(before);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
