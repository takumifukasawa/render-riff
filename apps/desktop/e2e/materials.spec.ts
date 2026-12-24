// M2b: meshes are drawn with their material files (`materials/<id>.material.json` + `<name>.glsl`),
// the first run of the compiler's `fragmentMaterial` template in a real WebGPU pipeline. Read through
// the debug tap (`graph.sample`) at each cube's projected centre:
// - two GLSL files at once; a declared param from the file's `values` and from an entity's `params`;
// - an edited value reaches the picture and builds no pipeline;
// - a broken GLSL edit keeps the picture and reports the file's line; the fix goes live;
// - G5P3a: a material file created from outside shows up; a deleted GLSL file keeps the picture with
//   one diagnostic, which goes when the file is back;
// - panic bypass draws the built-in look with the values; a missing `default` says nothing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];

const TINT = `/* rr-material
{"doc": "One colour.",
 "params": {
   "glow": {"type": "float", "default": 0, "doc": "Added light.", "min": 0},
   "tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, float glow, vec3 tint) {
    s.albedo = tint;
    s.emissive += vec3(glow);
    return s;
}
`;
const BLUE = `Surface surface(Surface s) {
    s.albedo = vec3(0.0, 0.0, 1.0);
    s.metallic = 1.0;
    return s;
}
`;

test('M2b: material files: two shaders, values, an edited value, a broken shader, panic bypass', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m2b-sketch-')));
  const write = (file: string, text: string) =>
    writeFileSync(join(sketchRoot, 'materials', file), text);
  const material = (id: string, shader: string, values: Record<string, unknown>) =>
    write(`${id}.material.json`, JSON.stringify({ version: 1, id, shader, values }));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  write('tint.glsl', TINT);
  write('blue.glsl', BLUE);
  material('green', 'tint.glsl', { tint: [0, 1, 0], roughness: 0.3 });
  material('blue', 'blue.glsl', {});
  const app = await launchApp({ sketchRoot });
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
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const place = (x: number, y: number): Vec3 =>
      [0, 1, 2].map((i) => c2w[12 + i]! - 3 * c2w[8 + i]! + x * c2w[i]! + y * c2w[4 + i]!) as Vec3;
    const at: Record<string, Vec3> = {
      green: place(-0.6, 0.3),
      yellow: place(0, 0.3),
      blue: place(0.6, 0.3),
      plain: place(0, -0.3),
      late: place(0.6, -0.3),
    };
    const cube = (id: string, data: Record<string, unknown>) =>
      testEntity({
        id,
        name: id,
        parent: null,
        transform: { t: at[id]!, r: rot(), s: [0.35, 0.35, 0.35] },
        role: 'mesh',
        sub: 'cube',
        data,
        components: [],
      });
    const ops: SceneOp[] = [
      {
        op: 'add',
        entities: [
          cube('green', { material: 'green' }),
          cube('yellow', { material: 'green', params: { tint: [1, 1, 0] } }),
          cube('blue', { material: 'blue' }),
          cube('plain', {}),
          cube('late', { material: 'late' }), // no such file yet
        ],
      },
    ];
    await editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

    const sample = (page: Page, name: string, w: Vec3) =>
      page.evaluate(
        async ([name, w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', name, { x, y, width: 5, height: 5 })).mean;
        },
        [name, w] as const,
      );
    /** The albedo (sRGB-encoded), one decimal. */
    const albedo = async (id: string) =>
      (await sample(page, 'gbuffer.albedo', at[id]!))
        .slice(0, 3)
        .map((v) => Math.round(v * 10) / 10);
    const rm = async (id: string) =>
      (await sample(page, 'gbuffer.normal', at[id]!)).slice(2).map((v) => Math.round(v * 10) / 10);
    const stats = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.materials!.stats()))!;
    const diagnostics = (id: string) =>
      editor.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i), id);

    // two GLSL files at once; the file's value, the entity's value, no material
    await expect.poll(() => albedo('green'), { timeout: 30_000 }).toEqual([0, 1, 0]);
    await expect.poll(() => albedo('blue')).toEqual([0, 0, 1]);
    expect(await albedo('yellow')).toEqual([1, 1, 0]);
    expect(await albedo('plain')).toEqual([0.8, 0.8, 0.8]);
    expect(await rm('green')).toEqual([0.3, 0]);
    expect(await rm('blue')).toEqual([0.5, 1]);
    const mesh = await page.evaluate(() => window.__renderRiffStage3!.meshes());
    expect(mesh).toMatchObject({ count: 5, draws: 3, pipelines: 3 });
    expect((await stats()).builds).toBe(2);
    expect(await diagnostics('materials/default.material.json')).toEqual([]);

    // an outside edit of the values: the picture changes, no pipeline is built
    material('green', 'tint.glsl', { tint: [0, 1, 1], glow: 5, roughness: 0.3 });
    await expect.poll(() => albedo('green'), { timeout: 15_000 }).toEqual([0, 1, 1]);
    expect(await albedo('yellow')).toEqual([1, 1, 0]);
    expect((await sample(page, 'scene', at['green']!))[0]).toBeGreaterThan(4.9);
    expect((await stats()).builds).toBe(2);

    // a broken GLSL edit: the last good picture and the file's line
    write('tint.glsl', TINT.replace('vec3(glow)', 'undefinedName'));
    await expect
      .poll(async () => (await diagnostics('material.tint'))[0]?.message, { timeout: 15_000 })
      .toMatch(/^line 9: .*undefinedName/);
    expect((await diagnostics('material.tint'))[0]!.path).toBe('materials/tint.glsl');
    await page.waitForTimeout(300);
    expect(await albedo('green')).toEqual([0, 1, 1]);
    // the fix is picked up too
    write('tint.glsl', TINT.replace('s.albedo = tint', 's.albedo = tint.zyx'));
    await expect.poll(() => albedo('yellow'), { timeout: 15_000 }).toEqual([0, 1, 1]);
    expect(await diagnostics('material.tint')).toEqual([]);

    // created from outside: the material the mesh names, with its shader
    const lateFile = 'materials/late.material.json';
    expect(await diagnostics(lateFile)).toHaveLength(1);
    expect(await albedo('late')).toEqual([0.8, 0.8, 0.8]);
    material('late', 'late.glsl', {});
    write('late.glsl', BLUE.replace('0.0, 0.0, 1.0', '1.0, 0.0, 1.0'));
    await expect.poll(() => albedo('late'), { timeout: 15_000 }).toEqual([1, 0, 1]);
    expect(await diagnostics(lateFile)).toEqual([]);
    // its shader deleted: the picture stays, one diagnostic; back: it goes
    const { builds } = await stats();
    rmSync(join(sketchRoot, 'materials', 'late.glsl'));
    await expect
      .poll(async () => (await diagnostics('material.late')).map((x) => x.message), {
        timeout: 15_000,
      })
      .toEqual([expect.stringMatching(/^the file is gone/)]);
    expect(await albedo('late')).toEqual([1, 0, 1]);
    write('late.glsl', BLUE.replace('0.0, 0.0, 1.0', '1.0, 0.0, 1.0'));
    await expect.poll(() => diagnostics('material.late'), { timeout: 15_000 }).toEqual([]);
    expect(await albedo('late')).toEqual([1, 0, 1]);
    expect((await stats()).builds).toBe(builds);

    // panic bypass: the built-in look, with the values every material has
    const panic = (mode: 'bypass' | 'off') =>
      page.evaluate((m) => window.__renderRiffTest!.graph.failure.setPanic(m), mode);
    await panic('bypass');
    await expect.poll(() => albedo('green')).toEqual([0.8, 0.8, 0.8]);
    expect(await albedo('blue')).toEqual([0.8, 0.8, 0.8]);
    expect(await rm('green')).toEqual([0.3, 0]);
    await panic('off');
    await expect.poll(() => albedo('blue')).toEqual([0, 0, 1]);
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
