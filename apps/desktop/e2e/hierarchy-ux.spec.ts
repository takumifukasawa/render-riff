// SC06 (decision 0014 addendum, SC03 UX answers) with a real mouse and keyboard:
// - Add > Cube goes to the root even with an entity selected; the row context menu (right-click,
//   Shift+F10) adds a cube as a child, renames, duplicates and deletes; it is keyboard driven and
//   Escape closes it with the focus back on the tree.
// - The entity keys (Delete / Backspace, Mod+D, F2) never act from the inspector (number fields
//   focused or being typed into).
// - Rotation typed near |y| = 90 stays as typed; an undo / redo of it shows the quaternion's degrees.
// - A collapsed row stays collapsed after a restart (localStorage `rr.hierarchy`, pruned of ids
//   that are no longer in the scene).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { defaultScene } from '../../../packages/scene/src/defaults';
import { eulerDegToQuat, quatToEulerDeg } from '../src/renderer/src/scene/rotation';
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
const DEFAULT_IDS = new Set(defaultScene().entities.map((e) => e.id));
const added = async (p: Page): Promise<Entity[]> =>
  (await entities(p)).filter((e) => !DEFAULT_IDS.has(e.id));
const entity = async (p: Page, id: string) => (await entities(p)).find((e) => e.id === id);
const row = (p: Page, id: string) => p.getByTestId(`hierarchy-row-${id}`);
const treeSetting = (p: Page) =>
  p.evaluate(
    () => JSON.parse(localStorage.getItem('rr.hierarchy') ?? 'null') as unknown,
  ) as Promise<{
    version: number;
    collapsed: Record<string, string[]>;
  } | null>;
const newId = async (p: Page, known: readonly string[]) =>
  (await added(p)).find((e) => !known.includes(e.id))?.id ?? '';
const shownRotation = async (p: Page) =>
  Promise.all(
    ['x', 'y', 'z'].map(async (n) =>
      Number(
        await p.getByTestId(`inspector-transform-rotation-${n}`).getAttribute('aria-valuenow'),
      ),
    ),
  );

test('hierarchy UX: root add, row menu, key scope, Euler hint, saved collapse', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc06-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc06-sketches-')));
  let a = '';
  let c = '';
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      const tree = editor.getByTestId('hierarchy-tree');
      const menu = editor.getByTestId('hierarchy-menu');

      // 1) Add > Cube goes to the root, also with an entity selected
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-cube').click();
      await expect.poll(async () => (await added(editor)).length).toBe(1);
      a = (await added(editor))[0]!.id;
      await row(editor, a).click();
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-cube').click();
      await expect.poll(async () => (await added(editor)).length).toBe(2);
      const b = await newId(editor, [a]);
      expect(await entity(editor, b)).toMatchObject({ parent: null, name: 'Cube 1' });

      // 2) right-click a row: the menu opens on it, the row is selected, the first item focused
      await row(editor, a).click({ button: 'right' });
      await expect(menu).toBeVisible();
      await expect(menu).toHaveAttribute('data-menu-for', a);
      await expect(row(editor, a)).toHaveAttribute('aria-selected', 'true');
      await expect(editor.getByTestId('hierarchy-menu-add-child')).toBeFocused();
      await editor.getByTestId('hierarchy-menu-add-child').click();
      await expect(menu).toHaveCount(0);
      await expect.poll(async () => (await added(editor)).length).toBe(3);
      c = await newId(editor, [a, b]);
      expect(await entity(editor, c)).toMatchObject({ parent: a, name: 'Cube 2' });
      await expect(row(editor, c)).toHaveAttribute('aria-selected', 'true');
      await expect(row(editor, c)).toHaveAttribute('aria-level', '2');
      await expect(tree).toBeFocused();
      await expect.poll(async () => (await entity(output, c))?.parent).toBe(a);

      // 3) keyboard: Shift+F10 opens it on the selected row; arrows move; Escape closes it and
      // the focus is back on the tree; nothing changed
      await row(editor, b).click();
      const before = (await state(editor))!.scene;
      await editor.keyboard.press('Shift+F10');
      await expect(menu).toHaveAttribute('data-menu-for', b);
      await expect(editor.getByTestId('hierarchy-menu-add-child')).toBeFocused();
      await editor.keyboard.press('ArrowDown');
      await expect(editor.getByTestId('hierarchy-menu-rename')).toBeFocused();
      await editor.keyboard.press('End');
      await expect(editor.getByTestId('hierarchy-menu-delete')).toBeFocused();
      await editor.keyboard.press('ArrowDown'); // wraps
      await expect(editor.getByTestId('hierarchy-menu-add-child')).toBeFocused();
      await editor.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(tree).toBeFocused();
      expect((await state(editor))!.scene).toEqual(before);
      // Rename from the menu with the keyboard (Down, Enter): the field takes the focus
      await editor.keyboard.press('Shift+F10');
      await editor.keyboard.press('ArrowDown');
      await editor.keyboard.press('Enter');
      const rename = editor.getByTestId('hierarchy-rename');
      await expect(rename).toBeFocused();
      await editor.keyboard.type('Bee');
      await editor.keyboard.press('Enter');
      await expect.poll(async () => (await entity(editor, b))?.name).toBe('Bee');
      // Duplicate, then Delete the copy, from the menu
      await row(editor, b).click({ button: 'right' });
      await editor.getByTestId('hierarchy-menu-duplicate').click();
      await expect.poll(async () => (await added(editor)).length).toBe(4);
      const dup = await newId(editor, [a, b, c]);
      await expect(row(editor, dup)).toHaveAttribute('aria-selected', 'true');
      await row(editor, dup).click({ button: 'right' });
      await editor.getByTestId('hierarchy-menu-delete').click();
      await expect.poll(async () => (await added(editor)).length).toBe(3);
      await expect(menu).toHaveCount(0);
      // a click elsewhere closes it without doing anything
      await row(editor, b).click({ button: 'right' });
      await expect(menu).toBeVisible();
      await editor.getByTestId('hierarchy-status').click();
      await expect(menu).toHaveCount(0);
      expect((await added(editor)).length).toBe(3);

      // 4) the entity keys never act from the inspector (number field focused / being typed)
      await row(editor, a).click();
      const px = editor.getByTestId('inspector-transform-position-x');
      await px.focus();
      await expect(px).toBeFocused();
      for (const k of ['Backspace', 'Delete', 'Control+d', 'F2']) await editor.keyboard.press(k);
      await expect(rename).toHaveCount(0);
      expect((await added(editor)).length).toBe(3);
      await px.click();
      await expect(px).toHaveAttribute('data-typing', 'true');
      await editor.keyboard.press('Backspace');
      await editor.keyboard.press('Delete');
      await editor.keyboard.press('Escape');
      expect((await added(editor)).length).toBe(3);
      await expect(row(editor, a)).toHaveAttribute('aria-selected', 'true');

      // 5) rotation typed near the lock stays as typed; undo / redo shows the stored rotation's
      // degrees. V605: the order is the scene's YXZ, so the lock is at |x| = 90, and the stored
      // value is degrees (compared in principal form: the same rotation)
      const typeRot = async (n: string, v: string) => {
        const f = editor.getByTestId(`inspector-transform-rotation-${n}`);
        await f.click();
        await expect(f).toHaveAttribute('data-typing', 'true');
        await editor.keyboard.type(v);
        await editor.keyboard.press('Enter');
        await expect(f).not.toHaveAttribute('data-typing', 'true');
      };
      await typeRot('x', '90');
      await typeRot('y', '30');
      await typeRot('z', '20');
      const principal = (r: readonly number[]) => quatToEulerDeg(eulerDegToQuat(r));
      const want = principal([90, 30, 20]);
      await expect
        .poll(async () => principal((await entity(output, a))?.transform.r ?? [0, 0, 0]))
        .toEqual(want);
      expect(await shownRotation(editor)).toEqual([90, 30, 20]);
      // without the hint the same rotation shows other degrees (the jump the hint avoids)
      expect(principal((await entity(editor, a))!.transform.r)).not.toEqual([90, 30, 20]);
      await row(editor, a).click();
      await editor.keyboard.press('Control+z');
      await expect.poll(async () => (await shownRotation(editor))[2]).not.toBe(20);
      await editor.keyboard.press('Control+Shift+z');
      await expect
        .poll(async () => principal((await entity(editor, a))?.transform.r ?? [0, 0, 0]))
        .toEqual(want);
      const recomputed = principal((await entity(editor, a))!.transform.r);
      const shown = await shownRotation(editor);
      for (const [i, v] of recomputed.entries()) expect(shown[i]).toBeCloseTo(v, 4);

      // 6) collapse A: saved per scene name; a stale id is pruned on the next start
      await editor.getByTestId(`hierarchy-toggle-${a}`).click();
      await expect(row(editor, c)).toHaveCount(0);
      await expect(row(editor, a)).toHaveAttribute('aria-expanded', 'false');
      const name = (await state(editor))!.name!;
      await expect.poll(async () => (await treeSetting(editor))?.collapsed[name]).toEqual([a]);
      await editor.evaluate(
        ([n, id]) =>
          localStorage.setItem(
            'rr.hierarchy',
            JSON.stringify({ version: 1, collapsed: { [n]: [id, 'e-gone000000'] } }),
          ),
        [name, a] as const,
      );
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await app.close();
    }

    // 7) restart: A is still collapsed, the stale id is gone; expanding it is saved again
    const again = await launchApp({ userData, sketchRoot });
    try {
      const { editor } = again.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('file');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await expect(row(editor, a)).toHaveAttribute('aria-expanded', 'false');
      await expect(row(editor, c)).toHaveCount(0);
      const name = (await state(editor))!.name!;
      await expect.poll(async () => (await treeSetting(editor))?.collapsed[name]).toEqual([a]);
      await editor.getByTestId(`hierarchy-toggle-${a}`).click();
      await expect(row(editor, c)).toBeVisible();
      await expect.poll(async () => (await treeSetting(editor))?.collapsed).toEqual({});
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
