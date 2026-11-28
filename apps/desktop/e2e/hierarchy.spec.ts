// SC03 (decision 0014 Q21 slice, editor side): the Hierarchy panel and the entity inspector with a
// real mouse and keyboard. Add > Cube appears in the tree and is selected; a typed position and a
// drag-scrub in the inspector reach the OUTPUT window's scene state; Cmd/Ctrl+Z / +Shift+Z undo and
// redo there (not inside the code editor, which keeps its own history); F2 renames; dragging a row
// reparents it (a drop into its own child is refused); Cmd/Ctrl+D duplicates, Delete removes; a
// fresh app on the same sketch folder keeps the result. Pixels are SC02's: this checks state.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const entities = async (p: Page): Promise<Entity[]> => (await state(p))?.scene.entities ?? [];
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

test('hierarchy + inspector: add, edit, undo / redo, rename, reparent, duplicate, delete, restart', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc03-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc03-sketches-')));
  let boxId = '';
  let cubeId = '';
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      const tree = editor.getByTestId('hierarchy-tree');
      await expect(editor.getByTestId('hierarchy-empty')).toBeVisible();

      // 1) Add > Cube: in the tree, selected, in the output's scene
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-cube').click();
      await expect.poll(async () => (await entities(output)).length).toBe(1);
      const cube = (await entities(output))[0]!;
      boxId = cube.id;
      expect(cube).toMatchObject({
        name: 'Cube',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        components: { mesh: { primitive: 'cube' } },
      });
      await expect(row(editor, boxId)).toHaveAttribute('aria-selected', 'true');
      await expect(editor.getByTestId('inspector-section-entity-transform')).toBeVisible();
      await expect(editor.getByTestId('inspector-section-entity-c-mesh')).toBeVisible();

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
      // rotation is shown in degrees and stored as a quaternion
      const rx = editor.getByTestId('inspector-transform-rotation-x');
      await rx.click();
      await editor.keyboard.type('90');
      await editor.keyboard.press('Enter');
      await expect
        .poll(async () => (await entity(output, boxId))?.transform.r.map((v) => +v.toFixed(4)))
        .toEqual([0.7071, 0, 0, 0.7071]);
      await expect(rx).toHaveAttribute('aria-valuenow', '90');

      // 4) undo / redo with the focus outside the code editor (the hierarchy)
      await row(editor, boxId).click();
      await editor.keyboard.press('Control+z'); // rotation
      await expect
        .poll(async () => (await entity(output, boxId))?.transform.r)
        .toEqual([0, 0, 0, 1]);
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
      await expect.poll(async () => (await entities(output)).length).toBe(2);
      cubeId = (await entities(output)).find((e) => e.id !== boxId)!.id;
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
      await expect.poll(async () => (await entities(output)).length).toBe(3);
      const dup = (await entities(output)).find((e) => e.id !== boxId && e.id !== cubeId)!;
      expect(dup).toMatchObject({ name: 'Cube 1', parent: boxId });
      await expect(row(editor, dup.id)).toHaveAttribute('aria-selected', 'true');
      await editor.keyboard.press('Delete');
      await expect.poll(async () => (await entities(output)).length).toBe(2);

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
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await expect(editor.getByTestId(`hierarchy-name-${boxId}`)).toHaveText('Box');
      await expect(row(editor, cubeId)).toHaveAttribute('aria-level', '2');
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
