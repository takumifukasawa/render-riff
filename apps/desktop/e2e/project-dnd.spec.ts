// PB04 (decision 0016 Q122-Q123, "Implemented (PB04)"): the Project panel like UE5's Content
// Browser: a click selects, a double-click acts (a scene opens, a LUT applies to the Post Process
// Volume), and HTML5 drag and drop (custom MIME type) places items: an SDF map dragged onto the
// Hierarchy becomes an SDF Object (one undo step), a LUT dragged onto the Details LUT field sets
// it, a wrong-type drop does nothing (dragover sets the no-drop drop effect). Own app:
// it opens another scene and adds files to the project.
//
// The Hierarchy shares a tab group with the Project panel in the Production layout, so these
// drags are dispatched (dragstart on the item with a DataTransfer from the page, then dragenter /
// dragover / drop on the target) the way the browser sends them; the Inspector field gets a real
// mouse drag (`dragTo`) where both are on screen. PB05 (0016 Q127): spring-loaded tabs: a Project
// drag held ~500 ms over the Hierarchy tab header activates it and the drop lands in it; a short
// hover, a release on the header, or a drag without the Project MIME type does not switch.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JSHandle, Locator, Page } from '@playwright/test';
import { expect, launchApp, test, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, dockTab, openSettings, toLayout } from './ui';
import { roleDataOf, roleTypeOf } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const MAP = `float map(vec3 p) {\n    return length(p) - 0.5;\n}\n`;

const state = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.state()!);
const selection = (editor: Page) =>
  editor.evaluate(() =>
    Array.from(
      document.querySelectorAll('[data-testid^="hierarchy-row-"][aria-selected="true"]'),
    ).map((el) => (el as HTMLElement).dataset['entityId']),
  );

async function startDrag(editor: Page, source: Locator): Promise<JSHandle<DataTransfer>> {
  const dt = await editor.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer: dt });
  return dt;
}

/**
 * dragenter + dragover on `target`: whether the target accepts the drop (its
 * `data-project-drop` mark, set with the drop effect: 'ok' = copy cursor, 'refused' = the
 * no-drop cursor). Chromium ignores dropEffect writes outside a real drag session, so the mark
 * is what a dispatched drag can read.
 */
async function dragOver(target: Locator, dt: JSHandle<DataTransfer>): Promise<boolean> {
  const mark = await target.evaluate((el, d) => {
    const init = { dataTransfer: d, bubbles: true, cancelable: true };
    el.dispatchEvent(new DragEvent('dragenter', init));
    el.dispatchEvent(new DragEvent('dragover', init));
    return (
      (el.closest('[data-project-drop]') as HTMLElement | null)?.dataset['projectDrop'] ?? null
    );
  }, dt);
  expect(['ok', 'refused']).toContain(mark);
  return mark === 'ok';
}

async function drop(target: Locator, source: Locator | null, dt: JSHandle<DataTransfer>) {
  await target.dispatchEvent('drop', { dataTransfer: dt });
  if (source && (await source.count()) > 0)
    await source.dispatchEvent('dragend', { dataTransfer: dt });
}

test('Project panel: double-click opens a scene and applies a LUT; drag and drop places / sets items; wrong types do nothing', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pb04-'));
  const root = seedSketchRoot(join(tmp, 'show'));
  mkdirSync(join(root, 'sdf'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'pb04-blob.glsl'), MAP);
  mkdirSync(join(root, 'looks'), { recursive: true });
  const rows: string[] = [];
  for (let b = 0; b < 2; b++)
    for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${r} ${g} ${b}`);
  writeFileSync(join(root, 'looks', 'pb04.cube'), `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
  writeFileSync(join(root, 'looks', 'pb04-b.cube'), `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData: join(tmp, 'userData'), sketchRoot: root });
    const { editor } = app.hook;

    await toLayout(editor, 'production');
    await expect.poll(async () => (await state(editor)).name).toBe('main');
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    const contents = panel.locator('[data-slot="project-contents"]');
    await panel.getByRole('button', { name: 'Refresh' }).click();

    // ---- double-click a LUT: the only Post Process Volume takes it (nothing selected) ----
    const looks = contents.locator('[data-item-folder="looks"]');
    // a single click only selects (UE5): the folder does not open
    await looks.click();
    await expect(looks).toHaveAttribute('aria-selected', 'true');
    await expect(contents).toHaveAttribute('data-folder', '');
    await looks.dblclick();
    await expect(contents).toHaveAttribute('data-folder', 'looks');
    const lut = contents.locator('[data-lut-path="looks/pb04.cube"]');
    await lut.click();
    const lutOf = async () =>
      (
        roleDataOf(
          (await state(editor)).scene.entities.find((e) => roleTypeOf(e) === 'postProcess'),
        )['grade'] as { lut?: { path?: string } } | undefined
      )?.lut?.path ?? '';
    expect(await lutOf()).toBe(''); // a click did not apply it
    await lut.dblclick();
    await expect.poll(lutOf).toBe('looks/pb04.cube');
    await expect(lut).toHaveAttribute('aria-current', 'true', { timeout: 20_000 });

    // ---- drag a LUT onto the Details LUT field (a real mouse drag: both are on screen) ----
    await openSettings(editor);
    await editor.getByTestId('inspector-post-volume-select').click();
    const lutField = editor.getByTestId('inspector-post-grade-lut-path');
    await expect(lutField).toHaveValue('looks/pb04.cube');
    const lutB = contents.locator('[data-lut-path="looks/pb04-b.cube"]');
    const depth0 = (await state(editor)).undoDepth ?? 0;
    await lutB.dragTo(lutField);
    if ((await lutField.inputValue()) !== 'looks/pb04-b.cube') {
      // Electron's drag loop may not run under automation: send the events as the browser does
      const dt = await startDrag(editor, lutB);
      expect(await dragOver(lutField, dt)).toBe(true);
      await drop(lutField, lutB, dt);
    }
    await expect(lutField).toHaveValue('looks/pb04-b.cube');
    expect((await state(editor)).undoDepth).toBe(depth0 + 1);

    // ---- wrong type onto the LUT field: an SDF map is refused, nothing changes ----
    await panel.locator('[data-crumb-path=""]').click();
    await contents.locator('[data-item-folder="sdf"]').dblclick();
    const sdfItem = contents.locator('[data-file-path="sdf/pb04-blob.glsl"]');
    await expect(sdfItem).toBeVisible();
    const wrong = await startDrag(editor, sdfItem);
    expect(await dragOver(lutField, wrong)).toBe(false);
    await drop(lutField, sdfItem, wrong);
    await expect(lutField).toHaveValue('looks/pb04-b.cube');
    expect((await state(editor)).undoDepth).toBe(depth0 + 1);

    // ---- drag an SDF map onto the Hierarchy's empty area: a new SDF Object, selected ----
    const before = (await state(editor)).scene.entities.length;
    const dt = await startDrag(editor, sdfItem);
    await activateTab(editor, 'Hierarchy');
    const tree = editor.getByTestId('hierarchy-tree');
    expect(await dragOver(tree, dt)).toBe(true);
    await drop(tree, null, dt);
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before + 1);
    const s1 = await state(editor);
    const added = s1.scene.entities.find(
      (e) => roleTypeOf(e) === 'sdf' && roleDataOf(e)['map'] === 'pb04-blob.glsl',
    );
    expect(added).toBeTruthy();
    expect(added!.parent).toBeNull();
    await expect.poll(() => selection(editor)).toEqual([added!.id]);
    // one undo step removes it
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);

    // ---- dropped on a row: it becomes that row's child ----
    await activateTab(editor, 'Project');
    const dt2 = await startDrag(editor, sdfItem);
    await activateTab(editor, 'Hierarchy');
    const parentId = s1.scene.entities.find((e) => roleTypeOf(e) === 'postProcess')!.id;
    const row = editor.getByTestId(`hierarchy-row-${parentId}`);
    expect(await dragOver(row, dt2)).toBe(true);
    await drop(row, null, dt2);
    await expect
      .poll(async () =>
        (await state(editor)).scene.entities.some(
          (e) => roleTypeOf(e) === 'sdf' && e.parent === parentId,
        ),
      )
      .toBe(true);
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);

    // ---- wrong type onto the Hierarchy: a shader is refused, nothing is added ----
    await activateTab(editor, 'Project');
    await panel.locator('[data-crumb-path=""]').click();
    await contents.locator('[data-item-folder="default"]').dblclick();
    const shader = contents.locator('[data-file-path$=".glsl"]').first();
    await expect(shader).toBeVisible();
    const dt3 = await startDrag(editor, shader);
    await activateTab(editor, 'Hierarchy');
    expect(await dragOver(tree, dt3)).toBe(false);
    await drop(tree, null, dt3);
    await expect(editor.getByTestId('hierarchy-status')).toContainText(/cannot be placed/);
    expect((await state(editor)).scene.entities.length).toBe(before);

    // ---- PB05 spring-loaded tabs: a short hover over the Hierarchy tab header does not switch;
    // a release on the header does nothing ----
    await activateTab(editor, 'Project');
    await panel.locator('[data-crumb-path=""]').click();
    await contents.locator('[data-item-folder="sdf"]').dblclick();
    await expect(sdfItem).toBeVisible();
    const hierarchyTab = dockTab(editor, 'Hierarchy');
    const projectTab = dockTab(editor, 'Project');
    const hoverTab = (dtx: JSHandle<DataTransfer>) =>
      hierarchyTab.evaluate((el, d) => {
        const init = { dataTransfer: d, bubbles: true, cancelable: true };
        el.dispatchEvent(new DragEvent('dragenter', init));
        el.dispatchEvent(new DragEvent('dragover', init));
      }, dtx);
    const dt5 = await startDrag(editor, sdfItem);
    await hoverTab(dt5);
    await editor.waitForTimeout(150);
    // the drag moves on (over the Project panel's contents) before ~500 ms: cancelled
    await contents.evaluate((el, d) => {
      const init = { dataTransfer: d, bubbles: true, cancelable: true };
      el.dispatchEvent(new DragEvent('dragenter', init));
      el.dispatchEvent(new DragEvent('dragover', init));
    }, dt5);
    await editor.waitForTimeout(800);
    await expect(projectTab).toHaveClass(/dv-active-tab/);
    await expect(hierarchyTab).not.toHaveClass(/dv-active-tab/);
    // released on the tab header (before the delay): nothing is added, no switch afterwards
    await hoverTab(dt5);
    await drop(hierarchyTab, sdfItem, dt5);
    await editor.waitForTimeout(800);
    await expect(projectTab).toHaveClass(/dv-active-tab/);
    expect((await state(editor)).scene.entities.length).toBe(before);
    // a drag without the Project MIME type (e.g. dockview's own) hovering the header: no switch
    const plain = await editor.evaluateHandle(() => {
      const d = new DataTransfer();
      d.setData('text/plain', 'x');
      return d;
    });
    await hoverTab(plain);
    await editor.waitForTimeout(800);
    await expect(projectTab).toHaveClass(/dv-active-tab/);

    // ---- a hover held ~500 ms activates the Hierarchy; the drag goes on into it ----
    const dt6 = await startDrag(editor, sdfItem);
    await hoverTab(dt6);
    await expect(hierarchyTab).toHaveClass(/dv-active-tab/, { timeout: 5_000 });
    await expect(tree).toBeVisible();
    expect(await dragOver(tree, dt6)).toBe(true);
    await drop(tree, null, dt6);
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before + 1);
    expect(
      (await state(editor)).scene.entities.some(
        (e) => roleTypeOf(e) === 'sdf' && roleDataOf(e)['map'] === 'pb04-blob.glsl' && !e.parent,
      ),
    ).toBe(true);
    // the activated tab stays active after the drag (UE5)
    await expect(hierarchyTab).toHaveClass(/dv-active-tab/);
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);

    // ---- an SDF map onto the Scene view: placed on the ground plane (y = 0), selected ----
    await activateTab(editor, 'Project');
    await panel.locator('[data-crumb-path=""]').click();
    await contents.locator('[data-item-folder="sdf"]').dblclick();
    const dt4 = await startDrag(editor, sdfItem);
    await activateTab(editor, 'Scene view');
    const view = editor.getByTestId('scene-view');
    const centre = async (type: string) =>
      view.evaluate(
        (el, [d, t]) => {
          const r = el.getBoundingClientRect();
          const e = new DragEvent(t as string, {
            dataTransfer: d as DataTransfer,
            bubbles: true,
            cancelable: true,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height * 0.75,
          });
          el.dispatchEvent(e);
          return el.dataset['projectDrop'] ?? null;
        },
        [dt4, type] as const,
      );
    expect(await centre('dragover')).toBe('ok');
    await centre('drop');
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before + 1);
    const placed = (await state(editor)).scene.entities.find(
      (e) => roleTypeOf(e) === 'sdf' && roleDataOf(e)['map'] === 'pb04-blob.glsl',
    )!;
    expect(placed.parent).toBeNull();
    expect(placed.transform.t[1]).toBeCloseTo(0, 3);
    // selected: the Details show it (the Hierarchy is behind the Project tab)
    await expect(editor.getByTestId('inspector-sdf-map')).toHaveValue('pb04-blob.glsl');
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);
    await activateTab(editor, 'Code');

    // ---- double-click another scene: it opens (PB03 openScene) ----
    await activateTab(editor, 'Project');
    await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    copyFileSync(
      join(root, 'scenes', 'main.scene.json'),
      join(root, 'scenes', 'pb04-other.scene.json'),
    );
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await panel.locator('[data-crumb-path=""]').click();
    await contents.locator('[data-item-folder="scenes"]').dblclick();
    const other = contents.locator('[data-file-path="scenes/pb04-other.scene.json"]');
    await other.click();
    expect((await state(editor)).name).toBe('main'); // a click does not open it
    await other.dblclick();
    await expect.poll(async () => (await state(editor)).name).toBe('pb04-other');
    await expect(other).toContainText('open');
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
