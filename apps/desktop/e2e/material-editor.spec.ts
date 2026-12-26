// M3c: a material file edited in the Inspector, over the real port (doc.call / doc.changed), on real
// WebGPU: the file chosen in the Project panel, one drag that moves two meshes at once and is saved
// on the release, and Mod+Z in the Inspector; a hex typed in a colour field (M3e2). What a row shows, Esc, a timeline's hold, the states and
// the routing of the keys are in renderer/src/material-editor/material-editor.test.tsx.
// M4U: textures, and the material of an SDF object: material-textures-ui-check.ts.
// RENDER_RIFF_SHOTS=<folder>: also a picture of the screen.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MaterialCreateResult } from '../src/shared/api/methods-material';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { checkMaterialTexturesUi } from './material-textures-ui-check';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openInspector, toLayout } from './ui';

type Vec3 = [number, number, number];

const WASH = `/* rr-material
{"doc": "A flat colour.",
 "params": {
  "level": {"type": "float", "default": 1, "min": 0, "max": 1, "doc": "Brightness.", "unit": "x"},
  "tint": {"type": "vec3", "default": [1, 1, 1], "doc": "Albedo.", "min": 0, "max": 1, "ui": "color"},
  "steps": {"type": "int", "default": 4, "min": 1, "max": 8, "doc": "Not drawn."},
  "flip": {"type": "bool", "default": false, "doc": "Not drawn."}}}
*/
Surface surface(Surface s, float level, vec3 tint, int steps, bool flip) {
    s.albedo = tint * level;
    return s;
}
`;

test('M3c: a drag on a material moves every mesh of it, is saved once, and undone in the Inspector', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m3c-sketch-')));
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => page.evaluate(() => window.__renderRiffTest!.scene?.state()?.source), {
        timeout: 30_000,
      })
      .toBe('editor');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const m = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    // two cubes side by side, 3 m in front of the camera
    const at = [-0.5, 0.5].map(
      (x) => [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]! + x * m[i]!) as Vec3,
    );
    const levels = () =>
      page.evaluate(async (points) => {
        const t = window.__renderRiffTest!;
        const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
        const out: number[] = [];
        for (const w of points) {
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          const s = await t.graph.sample('game', 'gbuffer.albedo', { x, y, width: 5, height: 5 });
          // the G-buffer holds sRGB
          out.push(Math.round(((s.mean[1]! + 0.055) / 1.055) ** 2.4 * 100) / 100);
        }
        return out;
      }, at);
    /** Both meshes are drawn with `level` (an 8-bit G-buffer: within 0.01). */
    const drawnWith = (level: number, timeout = 5000) =>
      expect
        .poll(async () => Math.max(...(await levels()).map((v) => Math.abs(v - level))), {
          timeout,
        })
        .toBeLessThan(0.0101);
    const saved = () =>
      (
        JSON.parse(readFileSync(join(sketchRoot, 'materials', 'wash.material.json'), 'utf8')) as {
          values: Record<string, unknown>;
        }
      ).values;

    const made = await client.result<MaterialCreateResult>('material.create', {
      name: 'wash',
      glsl: WASH,
      values: { level: 0.5, roughness: 0.4 },
    });
    expect(made).toMatchObject({ status: 'stored', errors: [] });
    // a second material no mesh uses, for the keys in the Project panel
    await client.result('material.create', { name: 'zinc' });
    const cube = (id: string, t: Vec3) =>
      testEntity({
        ...{ id, name: id, transform: { t, r: rot(), s: [0.6, 0.6, 0.6] } },
        ...{ role: 'mesh', sub: 'cube', data: { material: 'wash' } },
      });
    await client.result('scene.apply', {
      ops: [{ op: 'add', entities: [cube('left', at[0]!), cube('right', at[1]!)] }],
    });
    await drawnWith(0.5, 30_000);

    // before any material was shown: a mesh row has the live value, not the file's
    await toLayout(editor, 'production');
    await openInspector(editor);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-left').click();
    const meshLevel = editor.getByTestId('inspector-mesh-param-level');
    await client.result('params.set', { id: 'material.wash.level', value: 0.25 });
    await expect(meshLevel).toHaveAttribute('aria-valuenow', '0.25');
    await client.result('params.set', { id: 'material.wash.level', value: 0.5 });
    await expect(meshLevel).toHaveAttribute('aria-valuenow', '0.5');

    // choose the file: the Inspector shows it
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await panel.locator('[data-item-folder="materials"]').dblclick();
    await panel.locator('[data-file-path="materials/wash.material.json"]').click();
    await expect(editor.getByTestId('material-file')).toHaveText('wash.material.json');
    await expect(editor.getByTestId('material-users')).toHaveText('2 meshes');
    const level = editor.getByTestId('material-param-level');
    await expect(level).toHaveAttribute('aria-valuenow', '0.5');

    // Keys in the Project panel do what they do for every kind of file: arrows / Home / End move the
    // panel's highlight and focus, Tab leaves the list; only Enter or a click chooses. So the
    // Inspector keeps the material it shows.
    const item = (file: string) => panel.locator(`[data-file-path="materials/${file}"]`);
    const stillWash = async () =>
      expect(editor.getByTestId('material-file')).toHaveText('wash.material.json');
    const focusedIs = async (file: string) => {
      await expect(item(file)).toBeFocused();
      await expect(item(file)).toHaveAttribute('aria-selected', 'true');
      await stillWash();
    };
    for (const [key, file] of [
      ['End', 'zinc.material.json'],
      ['ArrowLeft', 'wash.material.json'],
      ['ArrowRight', 'zinc.material.json'],
      ['Home', 'wash.glsl'],
      ['ArrowRight', 'wash.material.json'],
      ['ArrowRight', 'zinc.material.json'],
    ] as const) {
      await editor.keyboard.press(key);
      await focusedIs(file);
    }
    // Tab: out of the list (one tab stop), Shift+Tab: back to the highlighted file
    await editor.keyboard.press('Tab');
    await expect(panel.getByRole('option').and(editor.locator(':focus'))).toHaveCount(0);
    await stillWash();
    await editor.keyboard.press('Shift+Tab');
    await focusedIs('zinc.material.json');
    // Enter does choose: the keys above reached this list
    await editor.keyboard.press('Enter');
    await expect(editor.getByTestId('material-file')).toHaveText('zinc.material.json');
    await item('wash.material.json').click();
    await stillWash();
    await expect(level).toHaveAttribute('aria-valuenow', '0.5');

    const shots = process.env['RENDER_RIFF_SHOTS'];
    if (shots)
      await editor
        .locator('[data-slot="inspector"]')
        .screenshot({ path: join(shots, 'M3c-inspector.png') });

    // the drag: both meshes move, the file does not
    await level.scrollIntoViewIfNeeded();
    const box = (await level.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await editor.mouse.move(x, y);
    await editor.mouse.down();
    for (let i = 1; i <= 10; i++) await editor.mouse.move(x + 3 * i, y);
    await expect.poll(async () => (await levels())[0]).toBeGreaterThan(0.55);
    const shown = Number(await level.getAttribute('aria-valuenow'));
    await drawnWith(shown);
    expect(saved()).toEqual({ level: 0.5, roughness: 0.4 });

    // the release: one edit in the file
    await editor.mouse.up();
    await expect.poll(() => saved()['level']).toBeCloseTo(shown, 3);
    expect(await client.result('material.get', { name: 'wash' })).toMatchObject({
      canUndo: true,
      undoLabel: 'Set level',
    });
    await drawnWith(shown);

    // Mod+Z with the focus still in the Inspector: this file's one step, and nothing of the scene
    await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(saved).toEqual({ level: 0.5, roughness: 0.4 });
    await drawnWith(0.5);
    await expect(level).toHaveAttribute('aria-valuenow', '0.5');
    expect(await client.result('material.get', { name: 'wash' })).toMatchObject({ canUndo: false });

    // M3e2: a hex in the field of a param marked `"ui": "color"`: the file gets the linear value
    const hex = editor.getByTestId('material-param-tint-hex');
    await hex.fill('#808080');
    await hex.press('Enter');
    await expect.poll(() => (saved()['tint'] as number[] | undefined)?.length).toBe(3);
    for (const v of saved()['tint'] as number[]) expect(v).toBeCloseTo(0.21586, 4);
    await drawnWith(0.5 * 0.21586);
    // one undo step
    await client.result('material.undo', { name: 'wash' });
    await expect.poll(saved).toEqual({ level: 0.5, roughness: 0.4 });
    await expect(hex).toHaveValue(/ffffff/i);
    expect(await client.result('material.get', { name: 'wash' })).toMatchObject({ canUndo: false });
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M4U: an SDF object takes a material; an image chosen in the Inspector is on the mesh, undone and kept', async () => {
  test.setTimeout(240_000);
  await checkMaterialTexturesUi();
});
