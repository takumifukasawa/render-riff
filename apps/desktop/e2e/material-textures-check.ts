// M4T: images of `textures/` on the meshes, drawn for real and read back from the G-buffer (the
// albedo, sRGB-encoded as an image file is, so an image's own colours come back):
// - a scene without images makes and binds nothing;
// - a material with only `"textures": {"color": ...}` shows the image, the right way up, on a cube, a
//   sphere and a plane; `uvScale` repeats it; roughness reads G and metallic B;
// - a GLSL file with a declared texture (`tex_mask`), and one without that gets a color texture;
// - a plane far away reads mips (a checker averages in linear light); a near one does not (M4F3);
// - a file replaced on disk is drawn; a broken one keeps the last good picture and is reported;
// - more than 32 textures: one diagnostic.
// Sharing, release, the byte limit and a lost device: host/texture-store.test.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SceneOp } from '@render-riff/scene';
import { decomposeRigid } from '@render-riff/scene';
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

const flat = (c: Rgb) => png(8, () => c);

const mul = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const rotX = (deg: number): Quat => {
  const a = (deg * Math.PI) / 360;
  return [Math.sin(a), 0, 0, Math.cos(a)];
};

const MASK = `/* rr-material
{"doc": "The mask as its colour.",
 "params": {},
 "textures": {"mask": {"doc": "Its R.", "colorSpace": "linear"}}}
*/
Surface surface(Surface s) {
    s.albedo = vec3(tex_mask(vUv).r, 0.0, 1.0);
    return s;
}
`;
const PLAIN_GLSL = `Surface surface(Surface s) {
    s.albedo = s.albedo.bgr;
    return s;
}
`;

/** The body of the M4T test of materials.spec.ts. */
export async function checkMaterialTextures(): Promise<void> {
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4t-sketch-')));
  for (const dir of ['materials', 'textures']) mkdirSync(join(root, dir), { recursive: true });
  const image = (file: string, data: Buffer | string) =>
    writeFileSync(join(root, 'textures', file), data);
  const material = (id: string, o: Record<string, unknown>) =>
    writeFileSync(
      join(root, 'materials', `${id}.material.json`),
      JSON.stringify({ version: 1, id, ...o }),
    );
  const white = { color: [1, 1, 1] };
  image('q.png', quarters(RED, GREEN, BLUE, YELLOW));
  image('rm.png', flat([255, 128, 255]));
  image('mask.png', quarters(WHITE, BLACK, BLACK, WHITE));
  image(
    'checker.png',
    png(256, (x, y) => ((x + y) % 2 ? WHITE : BLACK)),
  );
  image('stripes.png', stripes());
  writeFileSync(join(root, 'materials', 'mask.glsl'), MASK);
  writeFileSync(join(root, 'materials', 'swap.glsl'), PLAIN_GLSL);
  material('quarters', { textures: { color: 'q.png' } });
  material('image', { textures: { color: 'q.png' }, values: white });
  material('repeat', { textures: { color: 'q.png' }, values: { ...white, uvScale: [2, 2] } });
  material('surface', {
    textures: { roughness: 'rm.png', metallic: 'rm.png' },
    values: { roughness: 1, metallic: 1 },
  });
  material('mask', { shader: 'mask.glsl', textures: { mask: 'mask.png' } });
  material('swap', { shader: 'swap.glsl', textures: { color: 'q.png' }, values: white });
  material('stripes', { textures: { color: 'stripes.png' }, values: white });
  material('stripes-glsl', {
    ...{ shader: 'swap.glsl', textures: { color: 'stripes.png' }, values: white },
  });
  material('checker', {
    textures: { color: 'checker.png' },
    values: { ...white, uvScale: [20, 20] },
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
      ...{ cube: [-0.6, 0.3], sphere: [0, 0.3], plane: [0.6, 0.3] },
      ...{ repeat: [-0.6, -0.3], mask: [0, -0.3], swap: [0.6, -0.3], plain: [0, 0] },
    };
    const mesh = (id: string, sub: string, o: { data?: object; at?: Vec3; r?: Quat; s?: number }) =>
      testEntity({
        ...{ id, name: id, role: 'mesh', sub, data: { ...o.data } },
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
    /** The albedo at (u, v) of the side that `id` turns to the camera (`z`: how far that is out). */
    const albedo = async (id: string, u: number, v: number, z = SIZE / 2) => {
      const [x, y] = spots[id]!;
      const at = place(x + (u - 0.5) * SIZE, y + (0.5 - v) * SIZE, 3, z);
      return round((await sampleAt('gbuffer.albedo', at)).slice(0, 3));
    };
    const quartersOf = async (id: string, z?: number, d = 0.2) => [
      await albedo(id, 0.5 - d, 0.5 - d, z),
      await albedo(id, 0.5 + d, 0.5 - d, z),
      await albedo(id, 0.5 - d, 0.5 + d, z),
      await albedo(id, 0.5 + d, 0.5 + d, z),
    ];
    const one = (c: Rgb) => c.map((x) => x / 255);
    const meshes = () => page.evaluate(() => window.__renderRiffStage3!.meshes());
    const images = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.materials!.stats()))!.images!;
    const diagnostics = async (id: string) =>
      (await editor.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i), id)).map(
        (x) => x.message,
      );

    // no images in the scene: nothing more is made, bound or drawn
    await apply([{ op: 'add', entities: [mesh('plain', 'cube', {})] }]);
    await expect.poll(async () => (await meshes()).count, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => albedo('plain', 0.5, 0.5)).toEqual([0.8, 0.8, 0.8]);
    expect(await meshes()).toMatchObject({ draws: 1, pipelines: 1, textureGroups: 0 });
    expect(await images()).toEqual({ textures: [], uploads: 0, bytes: 0 });

    await apply([
      ...remove(['plain']),
      {
        op: 'add',
        entities: [
          mesh('cube', 'cube', { data: { material: 'image' } }),
          mesh('sphere', 'sphere', { data: { material: 'image' } }),
          mesh('plane', 'plane', { data: { material: 'image' }, r: mul(facing, rotX(90)) }),
          mesh('repeat', 'cube', { data: { material: 'repeat' } }),
          mesh('mask', 'cube', { data: { material: 'mask' } }),
          mesh('swap', 'cube', { data: { material: 'swap' } }),
        ],
      },
    ]);
    const upright = [RED, GREEN, BLUE, YELLOW].map(one);
    await expect.poll(() => quartersOf('cube'), { timeout: 30_000 }).toEqual(upright);
    expect(await quartersOf('plane', 0)).toEqual(upright);
    // the sphere's image starts at its front (u = 0) and goes right: its left half is right of there
    const [a, b, c, d] = upright;
    expect(await quartersOf('sphere', SIZE * 0.45, 0.12)).toEqual([b, a, d, c]);
    // twice each way: a quarter of the side has the whole image
    const eighth = async (u: number, v: number) => albedo('repeat', u, v);
    for (const [u, v] of [
      [0, 0],
      [0.5, 0],
      [0, 0.5],
      [0.5, 0.5],
    ] as const)
      // prettier-ignore
      expect([
        await eighth(u + 0.125, v + 0.125),
        await eighth(u + 0.375, v + 0.125),
        await eighth(u + 0.125, v + 0.375),
        await eighth(u + 0.375, v + 0.375),
      ]).toEqual(upright);
    // GLSL: the declared texture, and the color texture applied before `surface()`
    const mask = (r: number) => [r, 0, 1];
    await expect.poll(() => quartersOf('mask')).toEqual([mask(1), mask(0), mask(0), mask(1)]);
    await expect.poll(() => quartersOf('swap')).toEqual([BLUE, GREEN, RED, [0, 255, 255]].map((x) => one(x as Rgb))); // prettier-ignore
    expect((await images()).textures.filter((t) => t.key.startsWith('q.png'))).toHaveLength(1);
    const shot = await client.result<CaptureResult>('capture', { target: 'game' });
    console.log(`[m4t] capture: ${shot.path}`);

    // roughness reads G, metallic B; linear
    await apply([
      ...remove(['cube', 'sphere', 'plane', 'repeat', 'mask', 'swap']),
      { op: 'add', entities: [mesh('plain', 'cube', { data: { material: 'surface' } })] },
    ]);
    const rm = async () =>
      round((await sampleAt('gbuffer.normal', place(0, 0, 3, SIZE / 2))).slice(2));
    await expect.poll(rm, { timeout: 15_000 }).toEqual([0.5, 1]);

    // far and tilted: every pixel covers many texels of the checker. Averaged in linear light that is
    // 0.5 = 0.735 as sRGB; without mips each pixel is some mix whose mean is near 0.5
    const far = place(0, 0, 14);
    await apply([
      ...remove(['plain']),
      {
        op: 'add',
        entities: [
          mesh('far', 'plane', {
            ...{ data: { material: 'checker' }, at: far, r: mul(facing, rotX(15)), s: 12 },
          }),
        ],
      },
    ]);
    const grey = async () => (await sampleAt('gbuffer.albedo', far)).slice(0, 3);
    await expect
      .poll(async () => round(await grey()), { timeout: 15_000 })
      .toEqual([0.7, 0.7, 0.7]);
    for (const v of await grey()) expect(Math.abs(v - 0.735)).toBeLessThan(0.02);

    // near: less than one texel per pixel, with the built-in shader and through the GLSL template
    const s = await nearSize(page, place(0, 0), place(0.1, 0));
    const near = { near: -0.4, nearGlsl: 0.4 };
    await apply([
      ...remove(['far']),
      {
        op: 'add',
        entities: Object.entries(near).map(([id, x]) =>
          mesh(id, 'cube', {
            ...{ data: { material: id === 'near' ? 'stripes' : 'stripes-glsl' } },
            ...{ at: place(x, 0, 3, -s / 2), s },
          }),
        ),
      },
    ]);
    for (const [id, x] of Object.entries(near)) {
      const contrast = async () => Math.min(...(await nearContrast(page, place(x, 0))));
      await expect.poll(contrast, { message: id, timeout: 15_000 }).toBeGreaterThan(NEAR_CONTRAST);
      console.log(`[m4f3] mesh ${id}: contrast ${(await contrast()).toFixed(3)}`);
    }

    // a file replaced on disk, then a broken one
    await apply([
      ...remove(Object.keys(near)),
      { op: 'add', entities: [mesh('cube', 'cube', { data: { material: 'image' } })] },
    ]);
    await expect.poll(() => quartersOf('cube'), { timeout: 15_000 }).toEqual(upright);
    image('q.png', quarters(YELLOW, BLUE, GREEN, RED));
    const swapped = [YELLOW, BLUE, GREEN, RED].map(one);
    await expect.poll(() => quartersOf('cube'), { timeout: 15_000 }).toEqual(swapped);
    image('q.png', 'not an image');
    const file = 'materials/image.material.json';
    await expect
      .poll(() => diagnostics(file), { timeout: 15_000 })
      .toEqual([
        'textures.color: textures/q.png is not an image that can be read: its last version is used',
      ]);
    await page.waitForTimeout(300);
    expect(await quartersOf('cube')).toEqual(swapped);
    image('q.png', quarters(RED, GREEN, BLUE, YELLOW));
    await expect.poll(() => quartersOf('cube'), { timeout: 15_000 }).toEqual(upright);
    expect(await diagnostics(file)).toEqual([]);

    // 33 images: one diagnostic (16 material files are read at most: three images each)
    expect(await diagnostics('textures')).toEqual([]);
    const ids = ['quarters', 'repeat', 'surface', 'mask', 'swap', 'checker', 'm1', 'm2', 'm3', 'm4', 'm5']; // prettier-ignore
    ids.forEach((id, i) => {
      const files = [0, 1, 2].map((k) => `n${3 * i + k}.png`);
      for (const f of files) image(f, flat(RED));
      material(id, { textures: { color: files[0], roughness: files[1], metallic: files[2] } });
    });
    await apply([
      ...remove(['cube']),
      {
        op: 'add',
        entities: ids.map((id) =>
          mesh(`many-${id}`, 'cube', { data: { material: id }, at: place(0, 0) }),
        ),
      },
    ]);
    await expect
      .poll(() => diagnostics('textures'), { timeout: 20_000 })
      .toEqual([
        expect.stringMatching(/^too many textures: n\d+\.png not loaded \(limit 32 images/),
      ]);
    await expect
      .poll(async () => (await images()).textures.filter((t) => t.loaded).length)
      .toBe(32);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
