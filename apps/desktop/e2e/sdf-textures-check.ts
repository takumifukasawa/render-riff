// M4X: images of `textures/` on SDF objects, the first run of the textured SDF templates in a real
// WebGPU pipeline, read back from the G-buffer (the albedo, sRGB-encoded as an image file is):
// - an SDF scene without images builds no pipeline and binds nothing more;
// - a material of values only with a color image (`tex:map`): the right way up, `uvScale` repeats it;
//   the depth stays what the map file makes;
// - GLSL that reads a declared image with `tex_` and `texTri_` (`tex:sdfMaterial:...`);
// - a face far away reads mips (a checker averages in linear light); a near one does not (M4F3);
// - without the image the object looks as before.
// The image starts at the object's origin and is one object unit wide: on a box of one unit the four
// quarters meet the other way round (its top left corner shows the bottom right quarter).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SceneOp } from '@render-riff/scene';
import { decomposeRigid } from '../../../packages/scene/src/pose';
import { rotQuat, testEntity } from '../../../packages/scene/src/test-builders';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { launchApiApp } from './api-client';
import { expect } from './fixtures';
import { NEAR_CONTRAST, nearContrast, nearSize, stripes } from './near-stripes';
import { BLACK, BLUE, GREEN, png, quarters, RED, WHITE, YELLOW, type Rgb } from './test-images';
import { seedSketchRoot } from './sketch-root';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

const BOX = `float map(vec3 p) {
    vec3 q = abs(p) - 0.5;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
`;
const BALL = 'float map(vec3 p) { return length(p) - 0.5; }\n';
// R through `tex_`, G through `texTri_` (its normal: the side to the camera, in object space)
const DECAL = `/* rr-material
{"params": {}, "textures": {"decal": {"doc": "R and G are the albedo's."}}}
*/
Surface surface(Surface s) {
    s.albedo = vec3(tex_decal(vUv).r, texTri_decal(vObjectPos, vec3(0.0, 0.0, 1.0)).g, 1.0);
    return s;
}
`;

/** The body of the M4X test of sdf-material.spec.ts. */
export async function checkSdfTextures(): Promise<void> {
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4x-sketch-')));
  for (const dir of ['materials', 'textures', 'sdf'])
    mkdirSync(join(root, dir), { recursive: true });
  const material = (id: string, o: Record<string, unknown>) =>
    writeFileSync(
      join(root, 'materials', `${id}.material.json`),
      JSON.stringify({ version: 1, id, ...o }),
    );
  const white = { color: [1, 1, 1] };
  writeFileSync(join(root, 'textures', 'q.png'), quarters(RED, GREEN, BLUE, YELLOW));
  writeFileSync(
    join(root, 'textures', 'checker.png'),
    png(256, (x, y) => ((x + y) % 2 ? WHITE : BLACK)),
  );
  writeFileSync(join(root, 'textures', 'stripes.png'), stripes());
  writeFileSync(join(root, 'sdf', 'box.glsl'), BOX);
  writeFileSync(join(root, 'sdf', 'ball.glsl'), BALL);
  writeFileSync(join(root, 'materials', 'decal.glsl'), DECAL);
  material('image', { textures: { color: 'q.png' }, values: white });
  material('repeat', { textures: { color: 'q.png' }, values: { ...white, uvScale: [2, 2] } });
  material('decal', { shader: 'decal.glsl', textures: { decal: 'q.png' } });
  material('decal2', {
    ...{ shader: 'decal.glsl', textures: { decal: 'q.png' } },
    values: { uvScale: [2, 2] },
  });
  material('stripes', { textures: { color: 'stripes.png' }, values: white });
  material('stripes-glsl', { shader: 'decal.glsl', textures: { decal: 'stripes.png' } });
  material('checker', {
    ...{ textures: { color: 'checker.png' }, values: { ...white, uvScale: [20, 20] } },
  });

  const { app, client, dir } = await launchApiApp({ sketchRoot: root });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffTest!.scene?.state()?.source), {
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
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    /** The point `x` right, `y` up and `z` towards the camera of the one `away` in front of it. */
    const place = (x: number, y: number, away = 3, z = 0): Vec3 =>
      [0, 1, 2].map(
        (i) => cam[12 + i]! + (z - away) * cam[8 + i]! + x * cam[i]! + y * cam[4 + i]!,
      ) as Vec3;
    const facing = decomposeRigid(cam).rotation as Quat;

    const SIZE = 0.4;
    const spots: Record<string, [number, number]> = {
      ...{ plain: [-0.6, 0.3], image: [0, 0.3], repeat: [0.6, 0.3] },
      ...{ decal: [-0.6, -0.3], decal2: [0, -0.3], ball: [0.6, -0.3] },
    };
    const sdf = (id: string, data: object, o: { at?: Vec3; s?: number; r?: Quat } = {}) =>
      testEntity({
        ...{ id, name: id, role: 'sdf' },
        data: { map: 'box.glsl', size: [0.55, 0.55, 0.55], ...data },
        transform: {
          t: o.at ?? place(...spots[id]!),
          r: rotQuat(...(o.r ?? facing)),
          s: [1, 1, 1].map(() => o.s ?? SIZE) as Vec3,
        },
      });
    const remove = (ids: string[]) => ids.map((id) => ({ op: 'remove' as const, id }));
    const apply = (ops: SceneOp[]) =>
      editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
    const sampleAt = (name: string, w: Vec3) =>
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
    const round = (v: number[]) => v.map((x) => Math.round(x * 10) / 10 + 0);
    /** The albedo at (u, v) of the side of `id` to the camera, from its top left corner. */
    const albedo = async (id: string, u: number, v: number) => {
      const [x, y] = spots[id]!;
      const at = place(x + (u - 0.5) * SIZE, y + (0.5 - v) * SIZE, 3, SIZE / 2);
      return round((await sampleAt('gbuffer.albedo', at)).slice(0, 3));
    };
    /** The four quarters of the square at (u, v) with side `s`. */
    const quartersOf = async (id: string, u = 0, v = 0, s = 1) => [
      await albedo(id, u + s * 0.25, v + s * 0.25),
      await albedo(id, u + s * 0.75, v + s * 0.25),
      await albedo(id, u + s * 0.25, v + s * 0.75),
      await albedo(id, u + s * 0.75, v + s * 0.75),
    ];
    const one = (c: Rgb) => c.map((x) => x / 255);
    const stats = () => page.evaluate(() => window.__renderRiffStage3!.sdf());
    const pairs = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.sdfPairs!.stats()))!;
    const diagnostics = async (id: string) =>
      (await editor.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i), id)).map(
        (x) => x.message,
      );
    /** The depth of a box around `plain`. */
    const depth = () =>
      page.evaluate(
        async (w) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const half = Math.round(size.height * 0.12);
          const [x, y] = [Math.round(p.u * size.width), Math.round(p.v * size.height)];
          const region = { x: x - half, y: y - half, width: 2 * half, height: 2 * half };
          return Array.from((await t.graph.read('game', 'depth', region)).data);
        },
        place(...spots['plain']!),
      );

    // no images: the map file's own pipeline, three bind groups
    await apply([{ op: 'add', entities: [sdf('plain', { color: [0, 0, 1] })] }]);
    await expect.poll(() => albedo('plain', 0.3, 0.3), { timeout: 30_000 }).toEqual([0, 0, 1]);
    expect(await stats()).toMatchObject({ drawn: 1, skipped: 0, textured: 0 });
    expect(await pairs()).toMatchObject({ builds: 0, pairs: [] });
    const shape = await depth();

    await apply([
      {
        op: 'add',
        entities: [
          sdf('image', { material: 'image' }),
          sdf('repeat', { material: 'repeat' }),
          sdf('decal', { material: 'decal' }),
          sdf('decal2', { material: 'decal2' }),
          sdf('ball', { material: 'image', map: 'ball.glsl' }),
        ],
      },
    ]);
    const met = [YELLOW, BLUE, GREEN, RED].map(one);
    await expect.poll(() => quartersOf('image'), { timeout: 30_000 }).toEqual(met);
    // twice each way: every quarter of the side is one whole image
    const upright = [RED, GREEN, BLUE, YELLOW].map(one);
    for (const [u, v] of [
      [0, 0],
      [0.5, 0],
      [0, 0.5],
      [0.5, 0.5],
    ] as const)
      // prettier-ignore
      expect(await quartersOf('repeat', u, v, 0.5)).toEqual(upright);
    const decal = (of: number[][]) => of.map(([r, g]) => [r, g, 1]);
    await expect.poll(() => quartersOf('decal'), { timeout: 15_000 }).toEqual(decal(met));
    expect(await quartersOf('decal2', 0.5, 0, 0.5)).toEqual(decal(upright));
    await expect.poll(async () => (await stats()).textured).toBe(5);
    // box and ball for the image, the box with the GLSL
    expect(await pairs()).toMatchObject({ builds: 3, over: null });
    expect([...(await diagnostics('material.decal')), ...(await diagnostics('sdf.box'))]).toEqual(
      [],
    );
    const shot = await client.result<CaptureResult>('capture', { target: 'game' });
    console.log(`[m4x] capture: ${shot.path}`);

    // the image on the first object: its shape stays, and without the image it is as it was
    const plain = testEntity({ id: 'plain', name: 'plain', role: 'sdf', data: {} }).components[0]!;
    const set = (key: string, value: unknown): SceneOp => ({
      ...{ op: 'set', id: 'plain', path: ['components', plain.id, 'data', key], value },
    });
    await apply([set('color', undefined), set('material', 'image')]);
    await expect.poll(() => quartersOf('plain'), { timeout: 15_000 }).toEqual(met);
    // another shader: the last bits of a depth differ, and with them a few pixels of the outline
    const moved = (await depth()).filter((d, i) => Math.abs(d - shape[i]!) > 1e-6).length;
    console.log(`[m4x] depth pixels that moved: ${moved} of ${shape.length}`);
    expect(moved).toBeLessThan(shape.length * 0.002);
    await apply([set('material', undefined), set('color', [0, 0, 1])]);
    await expect.poll(() => albedo('plain', 0.3, 0.3)).toEqual([0, 0, 1]);
    expect((await pairs()).builds).toBe(3);

    // far: every pixel covers many texels. Averaged in linear light that is 0.5 = 0.735 as sRGB
    const far = place(0, 0, 14);
    await apply([
      ...remove(Object.keys(spots)),
      { op: 'add', entities: [sdf('far', { material: 'checker' }, { at: far, s: 12 })] },
    ]);
    const nearSide = place(0.7, 0.4, 14, 6);
    const grey = async () => (await sampleAt('gbuffer.albedo', nearSide)).slice(0, 3);
    await expect
      .poll(async () => round(await grey()), { timeout: 15_000 })
      .toEqual([0.7, 0.7, 0.7]);
    for (const v of await grey()) expect(Math.abs(v - 0.735)).toBeLessThan(0.02);

    // near: less than one texel per pixel, with the color image and with GLSL (R: `tex_`, G: `texTri_`)
    const s = await nearSize(page, place(0, 0), place(0.1, 0));
    const near = { near: -0.4, nearGlsl: 0.4 };
    await apply([
      ...remove(['far']),
      {
        op: 'add',
        entities: Object.entries(near).map(([id, x]) =>
          sdf(
            id,
            { material: id === 'near' ? 'stripes' : 'stripes-glsl' },
            { at: place(x, 0, 3, -s / 2), s },
          ),
        ),
      },
    ]);
    for (const [id, x] of Object.entries(near)) {
      const contrast = async () => Math.min(...(await nearContrast(page, place(x, 0))));
      await expect.poll(contrast, { message: id, timeout: 15_000 }).toBeGreaterThan(NEAR_CONTRAST);
      console.log(`[m4f3] sdf ${id}: contrast ${(await contrast()).toFixed(3)}`);
    }
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
