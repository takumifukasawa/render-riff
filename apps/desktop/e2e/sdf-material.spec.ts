// M4S: SDF objects are drawn with material files, the first run of the compiler's
// `fragmentSdfMaterial` template in a real WebGPU pipeline. Read through the debug tap
// (`graph.sample` / `graph.read`) at each object's projected centre:
// - without `material` an object looks as before, also with a `default.material.json` in the project;
// - one GLSL material on a mesh and an SDF object: both follow an edit of the file, and an override;
// - a material of values only builds no pipeline; its map file keeps its `surface()`;
// - the depth the object writes and the shadow it casts do not depend on its material;
// - an error the two files have only together shows in its file, beside a mesh that compiles, and goes
//   when it is fixed; the picture stays meanwhile.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { expect, launchApp, test } from './fixtures';
import { checkSdfTextures } from './sdf-textures-check';
import { checkNormalMaps } from './normal-maps-check';
import { seedSketchRoot } from './sketch-root';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];

const TINT = `/* rr-material
{"params": {"tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, vec3 tint) {
    s.albedo = tint;
    return s;
}
`;
// a name only a macro call declares: each file is right by itself, the two clash
const MACRO = '#define WOB(n) float n(float x) { return x; }\nWOB(wobble)\n';
const BALL = `${MACRO}float map(vec3 p) { return length(p) - 0.5; }\n`;
const PAINTED = `float map(vec3 p) { return length(p) - 0.5; }
Surface surface(Surface s) { s.albedo *= vec3(1.0, 0.0, 1.0); return s; }
`;

test('M4S: a material on SDF objects: the same file as a mesh, values only, errors of the pair', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4s-')));
  const write = (file: string, text: string) => writeFileSync(join(sketchRoot, file), text);
  const material = (id: string, rest: Record<string, unknown>) =>
    write(`materials/${id}.material.json`, JSON.stringify({ version: 1, id, ...rest }));
  for (const dir of ['materials', 'sdf']) mkdirSync(join(sketchRoot, dir), { recursive: true });
  write('sdf/ball.glsl', BALL);
  write('sdf/painted.glsl', PAINTED);
  write('materials/tint.glsl', TINT);
  material('green', { shader: 'tint.glsl', values: { tint: [0, 1, 0], roughness: 0.3 } });
  material('cyan', { values: { color: [0, 1, 1], roughness: 0.1 } });
  material('default', { values: { color: [1, 0, 0] } });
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
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const place = (x: number, y: number): Vec3 =>
      [0, 1, 2].map((i) => c2w[12 + i]! - 3 * c2w[8 + i]! + x * c2w[i]! + y * c2w[4 + i]!) as Vec3;
    const at: Record<string, Vec3> = {
      cube: place(-0.6, 0.3),
      ball: place(0, 0.3),
      own: place(0.6, 0.3),
      plain: place(-0.6, -0.3),
      cyan: place(0, -0.3),
      painted: place(0.6, -0.3),
    };
    const entity = (id: string, role: 'mesh' | 'sdf', data: Record<string, unknown>) =>
      testEntity({
        ...{ id, name: id, parent: null, role, ...(role === 'mesh' ? { sub: 'cube' } : {}) },
        transform: { t: at[id]!, r: rot(), s: [0.4, 0.4, 0.4] },
        data: role === 'mesh' ? data : { map: 'ball.glsl', size: [0.5, 0.5, 0.5], ...data },
      });
    const entities = [
      entity('cube', 'mesh', { material: 'green' }),
      entity('ball', 'sdf', {}),
      entity('own', 'sdf', { material: 'green', params: { tint: [1, 1, 0] } }),
      entity('plain', 'sdf', { color: [0, 0, 1] }),
      entity('cyan', 'sdf', { material: 'cyan' }),
      entity('painted', 'sdf', { material: 'cyan', map: 'painted.glsl' }),
    ];
    const apply = (ops: SceneOp[]) =>
      editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
    await apply([{ op: 'add', entities }]);

    const sample = async (name: string, id: string) =>
      (
        await page.evaluate(
          async ([name, w]) => {
            const t = window.__renderRiffTest!;
            const p = window.__renderRiffStage3!.project(w, 'game')!;
            const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
            const x = Math.round(p.u * size.width) - 2;
            const y = Math.round(p.v * size.height) - 2;
            return (await t.graph.sample('game', name, { x, y, width: 5, height: 5 })).mean;
          },
          [name, at[id]!] as const,
        )
      ).map((v) => Math.round(v * 10) / 10);
    /** The albedo (sRGB-encoded), one decimal. */
    const albedo = async (id: string) => (await sample('gbuffer.albedo', id)).slice(0, 3);
    const roughness = async (id: string) => (await sample('gbuffer.normal', id))[2];
    const pairs = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.sdfPairs!.stats()))!;
    const diagnostics = (id: string) =>
      editor.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i), id);
    const set = (id: string, key: string, value: unknown): SceneOp => ({
      op: 'set',
      id,
      path: ['components', entities.find((e) => e.id === id)!.components[0]!.id, 'data', key],
      value,
    });
    /** The depth in a box around the ball's outline, whatever its colour. */
    const depthOfBall = () =>
      page.evaluate(async (w) => {
        const t = window.__renderRiffTest!;
        const p = window.__renderRiffStage3!.project(w, 'game')!;
        const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
        const half = Math.round(size.height * 0.12);
        const [x, y] = [Math.round(p.u * size.width) - half, Math.round(p.v * size.height) - half];
        const region = { x, y, width: 2 * half, height: 2 * half };
        return Array.from((await t.graph.read('game', 'depth', region)).data);
      }, at['ball']!);

    // no material: the colour of the object, or the default one; `default` is for meshes
    await expect.poll(() => albedo('plain'), { timeout: 30_000 }).toEqual([0, 0, 1]);
    expect(await albedo('ball')).not.toEqual([1, 0, 0]);
    expect(await roughness('ball')).toBe(0.5);
    // values only: the map file's own pipeline, and its surface()
    await expect.poll(() => albedo('cyan')).toEqual([0, 1, 1]);
    expect(await roughness('cyan')).toBe(0.1);
    await expect.poll(() => albedo('painted')).toEqual([0, 0, 1]);
    // the material's GLSL, on the mesh and on the SDF object with a value of its own
    await expect.poll(() => albedo('own'), { timeout: 30_000 }).toEqual([1, 1, 0]);
    await expect.poll(() => albedo('cube')).toEqual([0, 1, 0]);
    expect(await roughness('own')).toBe(0.3);
    expect(await pairs()).toMatchObject({ builds: 1, pairs: [{ map: 'ball.glsl', used: true }] });

    // a second object takes the pair that is there: only its look changes, not its shape or shadow
    const before = await depthOfBall();
    const shadows = () => page.evaluate(() => window.__renderRiffStage3!.sdf());
    const { drawn } = await shadows();
    expect(drawn).toBe(5);
    await apply([set('ball', 'material', 'green')]);
    await expect.poll(() => albedo('ball')).toEqual([0, 1, 0]);
    expect(await depthOfBall()).toEqual(before);
    expect((await shadows()).drawn).toBe(5);
    expect((await pairs()).builds).toBe(1);

    // an edit of the values builds nothing; an edit of the GLSL changes the mesh and the SDF objects
    material('green', { shader: 'tint.glsl', values: { tint: [0, 0, 1], roughness: 0.3 } });
    await expect.poll(() => albedo('ball'), { timeout: 15_000 }).toEqual([0, 0, 1]);
    await expect.poll(() => albedo('cube')).toEqual([0, 0, 1]);
    expect(await albedo('own')).toEqual([1, 1, 0]);
    expect((await pairs()).builds).toBe(1);
    write('materials/tint.glsl', TINT.replace('= tint', '= tint.zyx'));
    await expect.poll(() => albedo('ball'), { timeout: 15_000 }).toEqual([1, 0, 0]);
    await expect.poll(() => albedo('own')).toEqual([0, 1, 1]);
    await expect.poll(() => albedo('cube')).toEqual([1, 0, 0]);

    // right by itself, wrong with the map file: the mesh follows, the SDF objects keep their look
    write('materials/tint.glsl', TINT + MACRO);
    await expect
      .poll(async () => (await diagnostics('material.tint')).map((d) => d.message), {
        timeout: 15_000,
      })
      .toEqual([expect.stringMatching(/together with sketches\/sdf\/ball\.glsl/)]);
    await expect.poll(() => albedo('cube')).toEqual([0, 0, 1]);
    await page.waitForTimeout(300);
    expect(await diagnostics('material.tint')).toHaveLength(1);
    expect(await diagnostics('sdf.ball')).toEqual([]);
    expect(await albedo('ball')).toEqual([1, 0, 0]);
    write('materials/tint.glsl', TINT);
    await expect.poll(() => diagnostics('material.tint'), { timeout: 15_000 }).toEqual([]);
    await expect.poll(() => albedo('ball')).toEqual([0, 0, 1]);
    await expect.poll(() => albedo('own')).toEqual([1, 1, 0]);

    // without the material it is as it was
    await apply([set('ball', 'material', undefined)]);
    await expect.poll(() => roughness('ball')).toBe(0.5);
    expect(await depthOfBall()).toEqual(before);
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

test('M4X: images of materials on SDF objects', async () => {
  test.setTimeout(180_000);
  await checkSdfTextures();
});

test('M4N: normal maps on SDF objects: every side, mirrored and uneven ones, a flat map, lit', async () => {
  test.setTimeout(300_000);
  await checkNormalMaps('sdf');
});
