// M4U: the Material select of an SDF object and the Textures of a material in the Inspector, over the
// real output window; the drawn colours are read back from the G-buffer:
// - an SDF object takes a material's look; one undo gives material and colour back;
// - an image chosen for the colour is on the mesh and in the file; Mod+Z takes it back; UV Scale;
// - an image that is deleted is shown as missing.
// RENDER_RIFF_SHOTS=<folder>: also pictures of both screens.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePng } from '../src/main/api/capture-png';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { roleDataOf, rot, testEntity } from '../../../packages/scene/src/test-builders';
import { expect, launchApp } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, openInspector, toLayout } from './ui';

type Vec3 = [number, number, number];

/** A PNG of one colour. */
export function flatPng([r, g, b]: Vec3, size = 8): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([r, g, b, 255], i);
  return encodePng(rgba, size, size);
}

/** The body of the M4U test of material-editor.spec.ts. */
export async function checkMaterialTexturesUi(): Promise<void> {
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4u-sketch-')));
  for (const dir of ['materials', 'textures', 'sdf'])
    mkdirSync(join(root, dir), { recursive: true });
  const file = join(root, 'materials', 'paint.material.json');
  writeFileSync(file, JSON.stringify({ version: 1, id: 'paint', values: { color: [1, 1, 1] } }));
  writeFileSync(join(root, 'textures', 'green.png'), flatPng([0, 255, 0]));
  writeFileSync(join(root, 'textures', 'blue.png'), flatPng([0, 0, 255]));
  writeFileSync(join(root, 'sdf', 'ball.glsl'), 'float map(vec3 p) { return length(p) - 0.5; }\n');
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const app = await launchApp({ sketchRoot: root });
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
    const at = (x: number) => [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]! + x * m[i]!) as Vec3;
    const [cubeAt, ballAt] = [at(-0.5), at(0.5)];
    const color: Vec3 = [0.85, 0.55, 0.3]; // the colour of a new SDF object
    await editor.evaluate(
      (entities) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities }]),
      [
        testEntity({
          ...{ id: 'cube', name: 'cube', transform: { t: cubeAt, r: rot(), s: [0.6, 0.6, 0.6] } },
          ...{ role: 'mesh', sub: 'cube', data: { material: 'paint' } },
        }),
        testEntity({
          ...{ id: 'ball', name: 'ball', transform: { t: ballAt, r: rot(), s: [0.6, 0.6, 0.6] } },
          ...{ role: 'sdf', data: { map: 'ball.glsl', size: [0.5, 0.5, 0.5], color } },
        }),
      ],
    );
    /** The albedo (sRGB-encoded) in the middle of an object, one decimal. */
    const albedo = async (w: Vec3) =>
      (
        await page.evaluate(async (w) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', 'gbuffer.albedo', { x, y, width: 5, height: 5 }))
            .mean;
        }, w)
      )
        .slice(0, 3)
        .map((v) => Math.round(v * 10) / 10);
    const drawn = (w: Vec3, rgb: Vec3) =>
      expect.poll(() => albedo(w), { timeout: 30_000 }).toEqual(rgb);
    const shots = process.env['RENDER_RIFF_SHOTS'];
    const shot = async (testId: string, name: string) => {
      if (!shots) return;
      await editor.getByTestId(testId).scrollIntoViewIfNeeded();
      await editor
        .locator('[data-slot="inspector"]')
        .screenshot({ path: join(shots, `${name}.png`) });
    };

    // ---- the SDF object ----
    const dataOf = () =>
      editor.evaluate(
        () =>
          window.__renderRiffTest!.scene!.state()!.scene.entities.find((e) => e.id === 'ball') ??
          null,
      );
    const ball = async () => roleDataOf((await dataOf())!) as Record<string, unknown>;
    await drawn(cubeAt, [1, 1, 1]);
    await drawn(ballAt, [0.9, 0.5, 0.3]);
    await toLayout(editor, 'production');
    await openInspector(editor);
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-ball').click();
    const select = editor.getByTestId('inspector-mesh-material');
    await expect(select).toContainText('None');
    await chooseOption(editor, 'inspector-mesh-material', 'paint');
    await expect(select).toContainText('paint');
    await drawn(ballAt, [1, 1, 1]);
    expect(await ball()).not.toHaveProperty('color');
    await shot('inspector-mesh-material', 'M4U-sdf');
    await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
    expect(await ball()).toMatchObject({ color });
    expect(await ball()).not.toHaveProperty('material');
    await expect(select).toContainText('None');
    await drawn(ballAt, [0.9, 0.5, 0.3]);

    // ---- the textures of the material ----
    await editor.getByTestId('hierarchy-row-cube').click();
    await editor.getByTestId('inspector-mesh-material-edit').click();
    await expect(editor.getByTestId('material-file')).toHaveText('paint.material.json');
    const texture = editor.getByTestId('material-texture-color');
    await texture.scrollIntoViewIfNeeded();
    await expect(texture).toContainText('None');
    await chooseOption(editor, 'material-texture-color', 'green.png');
    await drawn(cubeAt, [0, 1, 0]);
    expect(read()['textures']).toEqual({ color: 'green.png' });
    await chooseOption(editor, 'material-texture-roughness', 'blue.png');
    await expect
      .poll(() => read()['textures'])
      .toEqual({ color: 'green.png', roughness: 'blue.png' });
    const v = editor.getByTestId('material-uvScale-v');
    await v.focus();
    await v.press('ArrowUp');
    await expect
      .poll(() => (read()['values'] as { uvScale?: number[] }).uvScale?.[1])
      .toBeGreaterThan(1);
    await shot('material-uvScale-v', 'M4U-material');

    // Mod+Z in the Inspector: UV Scale, the roughness image, the colour image
    for (let i = 0; i < 3; i++) await editor.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => 'textures' in read()).toBe(false);
    await expect(texture).toContainText('None');
    await drawn(cubeAt, [1, 1, 1]);
    await editor.keyboard.press('ControlOrMeta+Shift+Z');
    await drawn(cubeAt, [0, 1, 0]);

    // the file has it: another material and back reads it again
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-ball').click();
    await expect(texture).toHaveCount(0);
    await editor.getByTestId('hierarchy-row-cube').click();
    await editor.getByTestId('inspector-mesh-material-edit').click();
    await expect(texture).toContainText('green.png');

    // the image goes away: marked, the picture stays
    rmSync(join(root, 'textures', 'green.png'));
    await expect(texture).toContainText('green.png (missing)', { timeout: 15_000 });
    await expect(texture).toHaveAttribute('aria-invalid', 'true');
    await drawn(cubeAt, [0, 1, 0]);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
}
