// M2d: a mesh material made and changed through the external API alone, on real WebGPU (G-buffer read
// at the mesh as in materials.spec.ts): material.create with GLSL and a declared param, scene.apply puts
// it on a mesh, material.apply changes a value, material.undo takes it back, material.check gives the
// line of a broken GLSL and leaves the picture and the files. The Inspector offers a file the app wrote
// at once. Then the material file and its GLSL are renamed in the Project panel: the mesh keeps its
// look, and a rename to `default` asks first. M2F: a material not used before and both renames never show
// the built-in look, not for one frame (`recordMesh` notes every frame). The methods' answers are in
// renderer/src/api/output/material.test.ts, the rename's rules in main/project-files-rename.test.ts.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DocApplyResult, DocCheckResult } from '../src/shared/api/doc-schemas';
import type { MaterialCreateResult, MaterialGetResult } from '../src/shared/api/methods-material';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, openInspector, toLayout } from './ui';

type Vec3 = [number, number, number];

const TINT = `/* rr-material
{"doc": "One colour.",
 "params": {"tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, vec3 tint) {
    s.albedo = tint;
    return s;
}
`;

test('M2d: a material is created, put on a mesh and changed over the API; its rename keeps the look', async () => {
  test.setTimeout(300_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m2d-sketch-')));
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
    const at = [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]!) as Vec3;
    const albedo = async () =>
      (
        await page.evaluate(async (w) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', 'gbuffer.albedo', { x, y, width: 5, height: 5 }))
            .mean;
        }, at)
      )
        .slice(0, 3)
        .map((v) => Math.round(v * 10) / 10);
    const files = () =>
      Object.fromEntries(
        readdirSync(join(sketchRoot, 'materials'))
          .sort()
          .map((f) => [f, readFileSync(join(sketchRoot, 'materials', f), 'utf8')]),
      );
    const get = (name: string) => client.result<MaterialGetResult>('material.get', { name });

    // a plain mesh, then its material: written, compiled, not used until the mesh names it
    const box = testEntity({
      id: 'box',
      name: 'Box',
      transform: { t: at, r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'mesh',
      sub: 'cube',
      data: {},
    });
    await client.result('scene.apply', { ops: [{ op: 'add', entities: [box] }] });
    await expect.poll(albedo, { timeout: 30_000 }).toEqual([0.8, 0.8, 0.8]);
    const made = await client.result<MaterialCreateResult>('material.create', {
      name: 'wash',
      glsl: TINT,
      values: { tint: [0, 1, 0] },
    });
    expect(made).toMatchObject({ status: 'stored', errors: [], warnings: [] });
    expect(await get('wash')).toMatchObject({ params: [{ name: 'tint', type: 'vec3' }] });
    const mesh = box.components.find((c) => c.type === 'mesh')!.id;
    await client.result('scene.apply', {
      ops: [
        { op: 'set', id: 'box', path: ['components', mesh, 'data', 'material'], value: 'wash' },
      ],
    });
    await expect.poll(albedo, { timeout: 30_000 }).toEqual([0, 1, 0]);

    // a value, and back
    const applied = await client.result<DocApplyResult>('material.apply', {
      name: 'wash',
      ops: [{ op: 'set', path: ['values', 'tint'], value: [0, 0, 1] }],
    });
    expect(applied).toMatchObject({ status: 'applied', errors: [] });
    await expect.poll(albedo).toEqual([0, 0, 1]);
    expect(await client.result('material.undo', { name: 'wash' })).toMatchObject({
      status: 'applied',
    });
    await expect.poll(albedo).toEqual([0, 1, 0]);

    // a broken GLSL is only checked
    const before = files();
    const check = await client.result<DocCheckResult>('material.check', {
      name: 'wash',
      glsl: TINT.replace('= tint', '= nope'),
    });
    expect(check).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^materials\/wash\.glsl:6:\d+: .*nope/)],
    });
    expect(files()).toEqual(before);
    expect(await get('wash')).toMatchObject({ state: 'ready', problems: [] });
    expect(await albedo()).toEqual([0, 1, 0]);

    // the Inspector lists a file the app wrote, although nothing uses it
    await client.result('material.create', { name: 'spare', values: { color: [1, 1, 0] } });
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-box').click();
    await openInspector(editor);
    await chooseOption(editor, 'inspector-mesh-material', 'spare');
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([1, 1, 0]);
    await chooseOption(editor, 'inspector-mesh-material', 'wash');
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([0, 1, 0]);

    // M2F: every frame from the choice of a material nothing used until it is there
    const record = () => page.evaluate((w) => window.__renderRiffStage3!.recordMesh(w), at);
    /** The looks since `record`, in order: the shader and the tint that drew the mesh. */
    const recorded = async () => {
      const looks = await page.evaluate(() => window.__renderRiffStage3!.recordedMesh());
      expect(looks.reduce((n, l) => n + l.frames, 0)).toBeGreaterThan(3);
      return looks.map((l) => [l.shader, l.user.slice(0, 3)]);
    };
    await client.result('material.create', {
      name: 'fresh',
      glsl: TINT.replace('One colour', 'Another'),
      values: { tint: [1, 0, 1] },
    });
    await record();
    await chooseOption(editor, 'inspector-mesh-material', 'fresh');
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([1, 0, 1]);
    expect(await recorded()).toEqual([
      ['wash.glsl', [0, 1, 0]],
      ['fresh.glsl', [1, 0, 1]],
    ]);
    await chooseOption(editor, 'inspector-mesh-material', 'wash');
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([0, 1, 0]);

    // rename the material, then its GLSL file
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    await panel.getByRole('button', { name: 'Refresh' }).click();
    const contents = panel.locator('[data-slot="project-contents"]');
    await contents.locator('[data-item-folder="materials"]').dblclick();
    const input = panel.getByTestId('project-rename-input');
    const rename = async (from: string, to: string) => {
      await contents.locator(`[data-file-path="materials/${from}"]`).focus();
      await editor.keyboard.press('F2');
      await input.fill(to);
      await input.press('Enter');
    };
    const status = panel.locator('[data-slot="project-op-status"]');
    await record();
    await rename('wash.material.json', 'veil.material.json');
    await expect(status).toContainText('2 references updated', { timeout: 15_000 });
    await expect(status).toContainText('materials/veil.material.json');
    await expect
      .poll(() => get('veil'), { timeout: 15_000 })
      .toMatchObject({ state: 'ready', meshes: [{ id: 'box' }] });
    expect(await recorded()).toEqual([['wash.glsl', [0, 1, 0]]]);
    await record();
    await rename('wash.glsl', 'veil.glsl');
    await expect(status).toContainText('1 reference updated (materials/veil.material.json)', {
      timeout: 15_000,
    });
    expect(JSON.parse(files()['veil.material.json']!)).toMatchObject({
      id: 'veil',
      shader: 'veil.glsl',
    });
    await expect
      .poll(() => get('veil'), { timeout: 15_000 })
      .toMatchObject({ state: 'ready', problems: [], meshes: [{ id: 'box', name: 'Box' }] });
    // `ready` may still be about the old shader: until the mesh is drawn with the new one
    const drawnWith = () =>
      page.evaluate(
        () =>
          window.__renderRiffTest!.materials!.stats()!.materials.find((x) => x.id === 'veil')!
            .shader,
      );
    await expect.poll(drawnWith, { timeout: 15_000 }).toBe('veil.glsl');
    expect(await albedo()).toEqual([0, 1, 0]);
    expect(await recorded()).toEqual([
      ['wash.glsl', [0, 1, 0]],
      ['veil.glsl', [0, 1, 0]],
    ]);
    // it is still edited under its new name
    await client.result('material.apply', {
      name: 'veil',
      ops: [{ op: 'set', path: ['values', 'tint'], value: [0, 0, 1] }],
    });
    await expect.poll(albedo).toEqual([0, 0, 1]);

    // the name `default` would reach the meshes that name no material
    const plain = { ...box, id: 'plain', name: 'Plain' };
    await client.result('scene.apply', { ops: [{ op: 'add', entities: [plain] }] });
    await rename('spare.material.json', 'default.material.json');
    await expect(panel.locator('[data-slot="project-confirm"]')).toContainText(
      /every mesh without a material of its own \(\d+\)/,
      { timeout: 15_000 },
    );
    expect(Object.keys(files())).toContain('spare.material.json');
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
