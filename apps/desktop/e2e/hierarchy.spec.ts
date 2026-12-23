// SC03 (decision 0014 Q21 slice, editor side): the Hierarchy panel and the entity inspector with a
// real mouse and keyboard. Add > Cube appears in the tree and is selected; a typed position and a
// drag-scrub in the inspector reach the OUTPUT window's scene state; Cmd/Ctrl+Z / +Shift+Z undo and
// redo there (not inside the code editor, which keeps its own history); F2 renames; dragging a row
// reparents it (a drop into its own child is refused); Cmd/Ctrl+D duplicates, Delete removes; a
// fresh app on the same sketch folder keeps the result. Pixels are SC02's: this checks state.
// The scene starts as the default scene (SC02: Particles, Grid, Capture Source); the cubes are
// added next to those entities, which every step leaves untouched. R412: after the restart the
// deleted Directional Light comes back from Add (its own id, as it was), Add > Point Light adds one.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { defaultScene } from '../../../packages/scene/src/defaults';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, expectSelected, toLayout } from './ui';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import {
  roleDataOf,
  rolePathOf,
  roleSubOf,
  roleTypeOf,
  rot,
} from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const entities = async (p: Page): Promise<Entity[]> => (await state(p))?.scene.entities ?? [];
const DEFAULTS = defaultScene().entities;
const DEFAULT_IDS = new Set(DEFAULTS.map((e) => e.id));
/** The entities this test added (everything but the default scene's). */
const added = async (p: Page): Promise<Entity[]> =>
  (await entities(p)).filter((e) => !DEFAULT_IDS.has(e.id));
/** The default entities, unchanged (and first, in their order). */
const expectDefaultsKept = async (p: Page) =>
  expect((await entities(p)).slice(0, DEFAULTS.length)).toEqual(DEFAULTS);
const entity = async (p: Page, id: string) => (await entities(p)).find((e) => e.id === id);
const row = (p: Page, id: string) => p.getByTestId(`hierarchy-row-${id}`);

/** Drag `from` onto `to` with the real mouse (`at` = fraction of `to`'s height). */
async function dragRow(p: Page, from: Locator, to: Locator, at = 0.5): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await p.mouse.move(a.x + a.width / 3, a.y + a.height / 2);
  await p.mouse.down();
  await p.mouse.move(a.x + a.width / 3, a.y + a.height / 2 + 6, { steps: 3 });
  await p.mouse.move(b.x + b.width / 3, b.y + b.height * at, { steps: 8 });
  await p.mouse.up();
}

/** Drag the number field horizontally by `dx` px; `escape` presses Escape before releasing. */
async function scrub(p: Page, field: Locator, dx: number, escape = false): Promise<void> {
  const box = (await field.boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(x + (dx * i) / 10, y);
  if (escape) await p.keyboard.press('Escape');
  await p.mouse.up();
}

test('hierarchy + inspector: add, edit, undo / redo, rename, reparent, duplicate, delete, restart, add a default back', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc03-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc03-sketches-')));
  let boxId = '';
  let cubeId = '';
  let shapeId = '';
  const TEAL = [0.1, 0.6, 0.5];
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      const tree = editor.getByTestId('hierarchy-tree');
      // the default scene's entities are the tree's first rows, in order, none selected
      await expect(editor.getByTestId('hierarchy-empty')).toHaveCount(0);
      await expect(tree.getByRole('treeitem')).toHaveCount(DEFAULTS.length);
      for (const [i, d] of DEFAULTS.entries()) {
        await expect(tree.getByRole('treeitem').nth(i)).toHaveAttribute('data-entity-id', d.id);
        await expect(editor.getByTestId(`hierarchy-name-${d.id}`)).toHaveText(d.name);
        await expect(row(editor, d.id)).toHaveAttribute('aria-selected', 'false');
      }

      // 1) Add > Cube: in the tree, selected, in the output's scene
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-cube').click();
      await expect.poll(async () => (await added(output)).length).toBe(1);
      const cube = (await added(output))[0]!;
      boxId = cube.id;
      expect(cube).toMatchObject({
        name: 'Cube',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      });
      expect([roleTypeOf(cube), roleSubOf(cube)]).toEqual(['mesh', 'cube']);
      await expect(row(editor, boxId)).toHaveAttribute('aria-selected', 'true');
      await expect(editor.getByTestId('inspector-section-entity-transform')).toBeVisible();
      await expect(editor.getByTestId('inspector-section-entity-a-mesh')).toBeVisible();

      // 2) typed position x -> the output has it (one undo step)
      const px = editor.getByTestId('inspector-transform-position-x');
      await px.click();
      await expect(px).toHaveAttribute('data-typing', 'true');
      await editor.keyboard.type('2.5');
      await editor.keyboard.press('Enter');
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[0]).toBe(2.5);

      // 3) drag-scrub position y (one coalesced step); a scrub cancelled with Escape changes nothing
      const py = editor.getByTestId('inspector-transform-position-y');
      await scrub(editor, py, 40);
      await expect
        .poll(async () => (await entity(output, boxId))?.transform.t[1])
        .toBeGreaterThan(0.2);
      const scrubbed = (await entity(output, boxId))!.transform.t[1];
      await scrub(editor, py, -80, true);
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[1]).toBe(scrubbed);
      // rotation is shown and stored in degrees (V606: as typed)
      const rx = editor.getByTestId('inspector-transform-rotation-x');
      await rx.click();
      await editor.keyboard.type('90');
      await editor.keyboard.press('Enter');
      await expect
        .poll(async () => (await entity(output, boxId))?.transform.r.map((v) => +v.toFixed(4)))
        .toEqual(rot(90).map((v) => +v.toFixed(4)));
      await expect(rx).toHaveAttribute('aria-valuenow', '90');

      // 4) undo / redo with the focus outside the code editor (the hierarchy)
      await row(editor, boxId).click();
      await editor.keyboard.press('Control+z'); // rotation
      await expect.poll(async () => (await entity(output, boxId))?.transform.r).toEqual(rot());
      await editor.keyboard.press('Control+z'); // the whole scrub = one step
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[1]).toBe(0);
      await editor.keyboard.press('Control+z'); // typed x
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[0]).toBe(0);
      await editor.keyboard.press('Control+Shift+z');
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[0]).toBe(2.5);
      await editor.keyboard.press('Control+Shift+z');
      await expect.poll(async () => (await entity(output, boxId))?.transform.t[1]).toBe(scrubbed);
      // in the code editor Cmd/Ctrl+Z is CodeMirror's: the scene is untouched
      const before = (await state(editor))!.scene;
      await activateTab(editor, 'Code');
      await editor.locator('.cm-content').click();
      await editor.keyboard.press('Control+z');
      await editor.keyboard.press('Control+Shift+z');
      expect((await state(editor))!.scene).toEqual(before);

      // 5) rename with F2 (Enter commits); Escape cancels a second rename
      await activateTab(editor, 'Hierarchy');
      await row(editor, boxId).click();
      await editor.keyboard.press('F2');
      const rename = editor.getByTestId('hierarchy-rename');
      await expect(rename).toBeFocused();
      await editor.keyboard.type('Box');
      await editor.keyboard.press('Enter');
      await expect.poll(async () => (await entity(output, boxId))?.name).toBe('Box');
      await row(editor, boxId).dblclick();
      await expect(rename).toBeFocused();
      await editor.keyboard.type('Nope');
      await editor.keyboard.press('Escape');
      await expect(rename).toHaveCount(0);
      expect((await entity(editor, boxId))!.name).toBe('Box');

      // 6) a second cube at the root (nothing selected), then drag it onto Box = Box's child
      await tree.click({ position: { x: 10, y: (await tree.boundingBox())!.height - 10 } });
      await expect(row(editor, boxId)).toHaveAttribute('aria-selected', 'false');
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-cube').click();
      await expect.poll(async () => (await added(output)).length).toBe(2);
      cubeId = (await added(output)).find((e) => e.id !== boxId)!.id;
      expect((await entity(output, cubeId))!).toMatchObject({ name: 'Cube', parent: null });
      await dragRow(editor, row(editor, cubeId), row(editor, boxId));
      await expect.poll(async () => (await entity(output, cubeId))?.parent).toBe(boxId);
      await expect(row(editor, cubeId)).toHaveAttribute('aria-level', '2');
      // into its own child: refused, nothing changes, the status line says why
      const undoable = (await state(editor))!.canUndo;
      await dragRow(editor, row(editor, boxId), row(editor, cubeId));
      await expect(editor.getByTestId('hierarchy-status')).toContainText('Cannot move');
      expect((await entity(editor, boxId))!.parent).toBeNull();
      expect((await state(editor))!.canUndo).toBe(undoable);
      // keyboard: Left on the child goes to its parent, Left again collapses it, Right expands
      await row(editor, cubeId).click();
      await editor.keyboard.press('ArrowLeft');
      await expect(row(editor, boxId)).toHaveAttribute('aria-selected', 'true');
      await editor.keyboard.press('ArrowLeft');
      await expect(row(editor, cubeId)).toHaveCount(0);
      await editor.keyboard.press('ArrowRight');
      await expect(row(editor, cubeId)).toBeVisible();
      await editor.keyboard.press('ArrowDown');
      await expect(row(editor, cubeId)).toHaveAttribute('aria-selected', 'true');

      // 7) Cmd/Ctrl+D duplicates the selection (new id, unique name), Delete removes it
      await editor.keyboard.press('Control+d');
      await expect.poll(async () => (await added(output)).length).toBe(3);
      const dup = (await added(output)).find((e) => e.id !== boxId && e.id !== cubeId)!;
      expect(dup).toMatchObject({ name: 'Cube 1', parent: boxId });
      await expect(row(editor, dup.id)).toHaveAttribute('aria-selected', 'true');
      await editor.keyboard.press('Delete');
      await expect.poll(async () => (await added(output)).length).toBe(2);
      await expectDefaultsKept(output);

      // 7b) M1a: Add > Sphere; the inspector switches its shape in one undo step, colour kept
      await tree.click({ position: { x: 10, y: (await tree.boundingBox())!.height - 10 } });
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-sphere').click();
      await expect.poll(async () => (await added(output)).length).toBe(3);
      const shape = (await added(output)).find((x) => x.id !== boxId && x.id !== cubeId)!;
      shapeId = shape.id;
      expect(shape).toMatchObject({ name: 'Sphere', parent: null });
      await editor.evaluate((op) => window.__renderRiffTest!.scene!.apply!([op]), {
        op: 'set' as const,
        id: shapeId,
        path: rolePathOf('mesh', 'color'),
        value: TEAL,
      });
      const mesh = async () => roleDataOf((await entity(output, shapeId))!);
      await expect.poll(mesh).toEqual({ kind: 'sphere', color: TEAL });
      await expectSelected(editor, 'inspector-actor-sub', 'sphere');
      await chooseOption(editor, 'inspector-actor-sub', 'plane');
      await expect.poll(mesh).toEqual({ kind: 'plane', color: TEAL });
      await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
      await expect.poll(mesh).toEqual({ kind: 'sphere', color: TEAL });
      await chooseOption(editor, 'inspector-actor-sub', 'plane');
      await expect.poll(mesh).toEqual({ kind: 'plane', color: TEAL });

      // the output mirrors the editor exactly; the autosave wrote it
      const e = (await state(editor))!;
      await expect.poll(async () => (await state(output))?.scene).toEqual(e.scene);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await app.close();
    }

    // 8) restart on the same sketch folder: the scene and the tree are back
    const again = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = again.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('file');
      await expect.poll(async () => (await entity(output, cubeId))?.parent).toBe(boxId);
      expect(await entity(editor, boxId)).toMatchObject({ name: 'Box', parent: null });
      expect((await entity(editor, boxId))!.transform.t[0]).toBe(2.5);
      await expectDefaultsKept(editor);
      expect((await added(editor)).map((x) => x.id).sort()).toEqual(
        [boxId, cubeId, shapeId].sort(),
      );
      const shape = (await entity(editor, shapeId))!; // M1a: the shape and its colour are saved
      expect(roleDataOf(shape)).toEqual({ kind: 'plane', color: TEAL });
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await expect(editor.getByTestId(`hierarchy-name-${boxId}`)).toHaveText('Box');
      await expect(row(editor, cubeId)).toHaveAttribute('aria-level', '2');

      // 9) R412: a deleted default comes back from the Add menu (no history after the restart)
      const sun = DEFAULTS.find((d) => d.id === 'sun')!;
      await row(editor, 'sun').click();
      await editor.keyboard.press('Delete');
      await expect.poll(async () => (await entity(output, 'sun')) ?? null).toBeNull();
      await editor.getByTestId('hierarchy-add').click();
      for (const slug of [
        'cube',
        'sphere',
        'plane',
        'sdf',
        'directional-light',
        'point-light',
        'grid',
        'particles',
        'iphone',
        'iphone-source',
      ])
        await expect(editor.getByTestId(`hierarchy-add-${slug}`)).toBeVisible();
      await editor.getByTestId('hierarchy-add-directional-light').click();
      await expect.poll(() => entity(output, 'sun')).toEqual(sun);
      await expect(row(editor, 'sun')).toHaveAttribute('aria-selected', 'true');
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-point-light').click();
      await expect
        .poll(async () => (await added(output)).filter((x) => roleTypeOf(x) === 'light').length)
        .toBe(1);
      const point = (await added(output)).find((x) => roleTypeOf(x) === 'light')!;
      expect(point).toMatchObject({ name: 'Point Light' });
      expect([roleTypeOf(point), roleSubOf(point)]).toEqual(['light', 'point']);
      await expect(row(editor, point.id)).toHaveAttribute('aria-selected', 'true');
      // 10) S401: Add > Input > iPhone adds the iPhone Source + iPhone Camera (one undo step) and
      // leaves the Main Camera's Live alone (the default scene has neither)
      expect(await entity(output, 'capture-source')).toBeUndefined();
      expect(await entity(output, 'iphone-camera')).toBeUndefined();
      const liveOf = async () => roleDataOf((await entity(output, 'main-camera'))!)['live'];
      const liveBefore = await liveOf();
      expect(liveBefore).toBeNull(); // C402: Live empty = the Main Camera's own view
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-iphone').click();
      await expect
        .poll(() => entity(output, 'capture-source'))
        .toMatchObject({ name: 'iPhone Source', parent: null });
      expect(roleTypeOf(await entity(output, 'capture-source'))).toBe('iphoneSource');
      expect(await entity(output, 'iphone-camera')).toMatchObject({
        name: 'iPhone Camera',
        parent: null,
      });
      expect(roleTypeOf(await entity(output, 'iphone-camera'))).toBe('iphoneCamera');
      expect(await liveOf()).toBe(liveBefore);
      await expect(row(editor, 'capture-source')).toHaveAttribute('aria-selected', 'true');
      await activateTab(editor, 'Hierarchy');
      await editor.keyboard.press('ControlOrMeta+Z');
      await expect.poll(() => entity(output, 'capture-source')).toBeUndefined();
      expect(await entity(output, 'iphone-camera')).toBeUndefined();
      // leave the shared layout as found: the Project tab in front
      await activateTab(editor, 'Project');
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
