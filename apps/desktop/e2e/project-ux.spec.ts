// PF03 (Project panel review fixes, decision 0016 "Review fixes PF03"): own app (it adds scene
// objects and a scene file to its own temp project).
// - completeness F2: double-clicking a shader brings the Code tab forward (it shares a group with
//   the Scene view).
// - F6: an inert item's reason is its accessible description and Enter on it shows the reason; a
//   disabled menu entry is reachable with the arrow keys and says why.
// - F7: context-menu "Place in Scene" for an SDF map / a LUT (the Hierarchy-root drop: one undo
//   step, the new actor selected).
// - F8: context-menu "New Scene" in scenes/ (a name strip, then the scene.new command).
// - F9: greyed items use the inert token, no opacity.
// - C6 remainder: a LUT activated twice (double-click, then Enter) adds one undo step.
// - spec F5: double-clicking an app recording makes it the capture playback clip.
// - spec F6: an SDF map dropped on the Details SDF map field sets it; a LUT dropped on the
//   Hierarchy adds a Post Process Volume using it, selected.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JSHandle, Locator, Page } from '@playwright/test';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { expect, launchApp, test, type Launched } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, dockTab, toLayout } from './ui';
import { roleDataOf, roleTypeOf } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const MAP = `float map(vec3 p) {\n    return length(p) - 0.5;\n}\n`;
const state = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.state()!);
const undo = (editor: Page) => editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());

async function startDrag(editor: Page, source: Locator): Promise<JSHandle<DataTransfer>> {
  const dt = await editor.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer: dt });
  return dt;
}

/** dragenter + dragover + drop on `target` (the way the browser sends them), then dragend. */
async function dropOn(target: Locator, source: Locator, dt: JSHandle<DataTransfer>) {
  const mark = await target.evaluate((el, d) => {
    const init = { dataTransfer: d, bubbles: true, cancelable: true };
    el.dispatchEvent(new DragEvent('dragenter', init));
    el.dispatchEvent(new DragEvent('dragover', init));
    const m = (el.closest('[data-project-drop]') as HTMLElement | null)?.dataset['projectDrop'];
    el.dispatchEvent(new DragEvent('drop', init));
    return m ?? null;
  }, dt);
  if ((await source.count()) > 0) await source.dispatchEvent('dragend', { dataTransfer: dt });
  return mark;
}

test('Project panel review fixes (PF03): Code tab forward, reasons by keyboard, Place in Scene, New Scene, inert colour, one LUT step, recording playback, field / Hierarchy drops', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-pf03-'));
  const root = seedSketchRoot(join(tmp, 'show'));
  mkdirSync(join(root, 'sdf'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'pf03-a.glsl'), MAP);
  writeFileSync(join(root, 'sdf', 'pf03-b.glsl'), MAP);
  mkdirSync(join(root, 'looks'), { recursive: true });
  const rows: string[] = [];
  for (let b = 0; b < 2; b++)
    for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${r} ${g} ${b}`);
  writeFileSync(join(root, 'looks', 'pf03.cube'), `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
  writeFileSync(join(root, 'notes.txt'), 'not used by the app\n');
  const userData = join(tmp, 'userData');
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(join(userData, 'recordings', 'pf03.rrclip'), await generateDemoClip());
  let app: Launched | null = null;
  try {
    app = await launchApp({ userData, sketchRoot: root });
    const { editor } = app.hook;
    await toLayout(editor, 'production');
    await expect.poll(async () => (await state(editor)).name).toBe('main');
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    const contents = panel.locator('[data-slot="project-contents"]');
    const status = panel.locator('[data-slot="project-op-status"]');
    const opError = panel.locator('[data-slot="project-op-error"]');
    const crumbRoot = panel.locator('[data-crumb-path=""]');
    await panel.getByRole('button', { name: 'Refresh' }).click();

    // ---- F2: a double-clicked shader brings the Code tab forward ----
    await activateTab(editor, 'Scene view');
    await expect(dockTab(editor, 'Code')).not.toHaveClass(/dv-active-tab/);
    await contents.locator('[data-item-folder="default"]').dblclick();
    const shader = contents.locator('[data-function-id]').first();
    await shader.dblclick();
    await expect(dockTab(editor, 'Code')).toHaveClass(/dv-active-tab/);
    await expect(editor.locator('.cm-content')).toBeVisible();

    // ---- F6 + F9: an inert item: its reason is its description; Enter shows it; inert colour ----
    await crumbRoot.click();
    const notes = contents.locator('[data-file-path="notes.txt"]');
    await expect(notes).toHaveAttribute('aria-description', /not a file type the app uses/);
    const look = await notes.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { color: cs.color, opacity: cs.opacity };
    });
    expect(look).toEqual({ color: 'rgb(146, 146, 155)', opacity: '1' });
    await notes.click();
    await editor.keyboard.press('Enter');
    await expect(status).toHaveText('notes.txt: not a file type the app uses');

    // ---- F6: a disabled menu entry is a keyboard stop and says why ----
    const projectFile = contents.locator('[data-file-path="project.json"]');
    await projectFile.click({ button: 'right' });
    const menu = editor.getByTestId('project-menu');
    await expect(menu).toBeVisible();
    const rename = menu.getByTestId('project-menu-rename');
    await expect(rename).toHaveAttribute('aria-disabled', 'true');
    for (let i = 0; i < 8 && !(await rename.evaluate((el) => el === document.activeElement)); i++)
      await editor.keyboard.press('ArrowDown');
    await expect(rename).toBeFocused();
    await expect(menu.getByTestId('project-menu-reason')).toHaveText(/project file/);
    await expect(rename).toHaveAttribute('aria-description', /project file/);
    await editor.keyboard.press('Enter'); // a disabled entry does nothing but say why
    await expect(menu).toBeVisible();
    await editor.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // ---- F7: Place in Scene (an SDF map): one undo step, selected, at the root ----
    const before = (await state(editor)).scene.entities.length;
    const depth0 = (await state(editor)).undoDepth ?? 0;
    await contents.locator('[data-item-folder="sdf"]').dblclick();
    const mapA = contents.locator('[data-file-path="sdf/pf03-a.glsl"]');
    await mapA.click({ button: 'right' });
    await menu.getByTestId('project-menu-place').click();
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before + 1);
    const placed = (await state(editor)).scene.entities.find(
      (e) => roleTypeOf(e) === 'sdf' && roleDataOf(e)['map'] === 'pf03-a.glsl',
    )!;
    expect(placed.parent).toBeNull();
    expect((await state(editor)).undoDepth).toBe(depth0 + 1);
    const sdfField = editor.getByTestId('inspector-sdf-map');
    await expect(sdfField).toHaveValue('pf03-a.glsl'); // selected: the Details show it

    // ---- spec F6: an SDF map dropped on the Details SDF map field sets it (one undo step) ----
    const mapB = contents.locator('[data-file-path="sdf/pf03-b.glsl"]');
    expect(await dropOn(sdfField, mapB, await startDrag(editor, mapB))).toBe('ok');
    await expect(sdfField).toHaveValue('pf03-b.glsl');
    expect((await state(editor)).undoDepth).toBe(depth0 + 2);
    await undo(editor);
    await expect(sdfField).toHaveValue('pf03-a.glsl');
    await undo(editor);
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);

    // ---- spec F6: a LUT dropped on the Hierarchy adds a Post Process Volume using it ----
    await crumbRoot.click();
    await contents.locator('[data-item-folder="looks"]').dblclick();
    const lut = contents.locator('[data-lut-path="looks/pf03.cube"]');
    const dt = await startDrag(editor, lut);
    await activateTab(editor, 'Hierarchy');
    expect(await dropOn(editor.getByTestId('hierarchy-tree'), lut, dt)).toBe('ok');
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before + 1);
    const volumes = (await state(editor)).scene.entities.filter(
      (e) => roleTypeOf(e) === 'postProcess',
    );
    const added = volumes.at(-1)!;
    expect((roleDataOf(added)['grade'] as { lut?: { path?: string } } | undefined)?.lut?.path).toBe(
      'looks/pf03.cube',
    );
    await expect(editor.getByTestId(`hierarchy-row-${added.id}`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(editor.getByTestId('inspector-post-grade-lut-path')).toHaveValue(
      'looks/pf03.cube',
    );

    // ---- C6 remainder: the selected volume already uses it: double-click + Enter add nothing;
    // another volume selected: one step for both activations ----
    await activateTab(editor, 'Project');
    const depth1 = (await state(editor)).undoDepth ?? 0;
    await lut.dblclick();
    await editor.keyboard.press('Enter');
    await expect(opError).toHaveCount(0);
    expect((await state(editor)).undoDepth).toBe(depth1);
    const first = volumes[0]!;
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId(`hierarchy-row-${first.id}`).click();
    await activateTab(editor, 'Project');
    await lut.dblclick();
    await editor.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const e = (await state(editor)).scene.entities.find((x) => x.id === first.id)!;
        return (roleDataOf(e)['grade'] as { lut?: { path?: string } } | undefined)?.lut?.path;
      })
      .toBe('looks/pf03.cube');
    expect((await state(editor)).undoDepth).toBe(depth1 + 1);
    await undo(editor);
    await undo(editor);
    await expect.poll(async () => (await state(editor)).scene.entities.length).toBe(before);

    // ---- spec F5: double-clicking an app recording plays it as the capture clip ----
    await editor.evaluate(() => {
      window.api!.capture.onStatus((st) => {
        (window as unknown as { __pf03Status: unknown }).__pf03Status = st;
      });
    });
    await crumbRoot.click();
    const toggle = panel.getByTestId('project-folders-toggle');
    const treeWas = (await toggle.getAttribute('aria-expanded')) === 'true';
    if (!treeWas) await toggle.click();
    await panel.locator('[data-tree-path="/recordings"]').click();
    const rec = contents.locator('[data-item-path="/recordings/pf03.rrclip"]');
    await expect(rec).toBeVisible({ timeout: 20_000 });
    await rec.dblclick();
    await expect(status).toHaveText('Playing pf03.rrclip', { timeout: 20_000 });
    await expect
      .poll(() =>
        editor.evaluate(
          () =>
            (
              window as unknown as {
                __pf03Status?: { playback?: { active: boolean; file: string | null } };
              }
            ).__pf03Status?.playback?.file ?? null,
        ),
      )
      .toBe('pf03.rrclip');
    await editor.evaluate(() => window.api!.capture.stopPlayback());
    // the Recordings folder has no project breadcrumb: back to the root through the tree
    await panel.locator('[data-tree-path=""]').click();
    if (!treeWas) await toggle.click();

    // ---- F8: New Scene from the context menu of scenes/ (contents area) ----
    await crumbRoot.click();
    await contents.locator('[data-item-folder="scenes"]').dblclick();
    await expect(contents).toHaveAttribute('data-folder', 'scenes');
    const box = await contents.boundingBox();
    await editor.mouse.click(box!.x + box!.width - 8, box!.y + box!.height - 8, {
      button: 'right',
    });
    await expect(menu).toHaveAttribute('data-menu-for', 'scenes');
    await menu.getByTestId('project-menu-new-scene').click();
    const name = panel.getByTestId('project-new-scene-name');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('new-scene');
    await name.fill('main');
    await editor.keyboard.press('Enter');
    await expect(panel.locator('[data-slot="project-new-scene-problem"]')).toHaveText(
      /already exists/,
    );
    await name.fill('pf03-new');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => (await state(editor)).name, { timeout: 30_000 }).toBe('pf03-new');
    await expect(panel.locator('[data-slot="project-new-scene"]')).toHaveCount(0);
    await expect(contents.locator('[data-file-path="scenes/pf03-new.scene.json"]')).toContainText(
      'open',
      { timeout: 20_000 },
    );
  } finally {
    await app?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
