// M4N: normal maps on meshes and SDF objects, drawn for real and read back from the G-buffer:
// - each object has a ramp as its colour image (R grows to the right, G down), so the albedo says
//   where the image's right and top are on the surface; the normal of a tilted map must lean there.
//   That is the rule the colour is drawn by, not a second copy of the shader's axes;
// - on every side of a cube and of an SDF box, on a sphere, a ball and both sides of a plane, on
//   mirrored and unevenly scaled objects, and with a mirrored image (a negative uvScale); on a mesh
//   also with GLSL that changes nothing (the GLSL template has its own copy of the mesh's rule);
// - a flat map gives the picture of none;
// - lit: a map that leans to a side is as bright as a surface turned to that side.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SceneOp } from '@render-riff/scene';
import { octDecode } from '../../../packages/gpu-pass/src/gbuffer';
import { decomposeRigid } from '../../../packages/scene/src/pose';
import { rotQuat, testEntity } from '../../../packages/scene/src/test-builders';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { launchApiApp } from './api-client';
import { expect } from './fixtures';
import { png, type Rgb } from './test-images';
import { seedSketchRoot } from './sketch-root';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

const add = (a: Vec3, b: Vec3, s = 1) => a.map((x, i) => x + s * b[i]!) as Vec3;
const dot = (a: Vec3, b: Vec3) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);
const scaled = (a: Vec3, s: number) => a.map((x) => x * s) as Vec3;
const unit = (a: Vec3) => scaled(a, 1 / Math.hypot(...a));
const mul = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const turn = (axis: 0 | 1 | 2, deg: number): Quat => {
  const a = (deg * Math.PI) / 360;
  const q: Quat = [0, 0, 0, Math.cos(a)];
  q[axis] = Math.sin(a);
  return q;
};
/** The local axes in the world, as columns. */
const axesOf = ([x, y, z, w]: Quat): [Vec3, Vec3, Vec3] => [
  [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
  [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
  [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
];

const BOX = `float map(vec3 p) {
    vec3 q = abs(p) - 0.5;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
`;
const BALL = 'float map(vec3 p) { return length(p) - 0.5; }\n';
/** The mapped normal is `s.normal`; `vNormal` stays the surface's. */
const GLSL = `Surface surface(Surface s) {
    s.metallic = dot(normalize(vNormal), s.normal);
    return s;
}
`;

/** Changes nothing: the maps through the GLSL template. */
const IDENTITY = 'Surface surface(Surface s) { return s; }\n';

/** 30 degrees to one side: the tangent-space normal of the texel. */
const LEAN = 0.5;
const UPRIGHT = Math.sqrt(1 - LEAN * LEAN);
const texel = (x: number, y: number, z: number): Rgb =>
  [x, y, z].map((v) => Math.round((v * 0.5 + 0.5) * 255)) as unknown as Rgb;
const LEANS: Record<string, [number, number]> = {
  right: [LEAN, 0],
  left: [-LEAN, 0],
  top: [0, LEAN],
};

type Shape = { role: 'mesh' | 'sdf'; sub?: string; map?: string };
type Object3 = Shape & {
  /** Its rotation from "local +Z to the camera", and its scale. */
  r: Quat;
  s?: Vec3;
  /** Where to look: along the two world axes across the camera's side of it, in object sizes. */
  off?: [number, number];
  /** The mean of the leaned normal is that much off at most (a curved surface). */
  within?: number;
  uvScale?: [number, number];
  /** Drawn with the GLSL materials (`IDENTITY`). */
  glsl?: boolean;
};
const NONE: Quat = [0, 0, 0, 1];
/** Every side of a box to the camera. */
const SIDES: Record<string, Quat> = {
  ...{ '+z': NONE, '-z': turn(1, 180), '+x': turn(1, -90), '-x': turn(1, 90) },
  ...{ '+y': turn(0, 90), '-y': turn(0, -90) },
};

/** The body of the M4N tests of materials.spec.ts (`mesh`) and sdf-material.spec.ts (`sdf`). */
export async function checkNormalMaps(role: 'mesh' | 'sdf'): Promise<void> {
  const box: Shape = role === 'mesh' ? { role, sub: 'cube' } : { role, map: 'box.glsl' };
  const round: Shape = role === 'mesh' ? { role, sub: 'sphere' } : { role, map: 'ball.glsl' };
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m4n-sketch-')));
  for (const dir of ['materials', 'textures', 'sdf'])
    mkdirSync(join(root, dir), { recursive: true });
  const image = (file: string, data: Buffer) => writeFileSync(join(root, 'textures', file), data);
  const material = (id: string, o: Record<string, unknown>) =>
    writeFileSync(
      join(root, 'materials', `${id}.material.json`),
      JSON.stringify({ version: 1, id, ...o }),
    );
  image('ramp.png', png(256, (x, y) => [x, y, 128])); // prettier-ignore
  image('flat.png', png(8, () => [128, 128, 255])); // prettier-ignore
  for (const [name, [x, y]] of Object.entries(LEANS))
    image(`${name}.png`, png(8, () => texel(x, y, UPRIGHT))); // prettier-ignore
  writeFileSync(join(root, 'sdf', 'box.glsl'), BOX);
  writeFileSync(join(root, 'sdf', 'ball.glsl'), BALL);
  writeFileSync(join(root, 'materials', 'glsl.glsl'), GLSL);
  const values = { color: [1, 1, 1], roughness: 0.9 };
  const maps = [undefined, 'flat', ...Object.keys(LEANS)];
  for (const [suffix, uvScale] of [
    ['', [1, 1]],
    ['-mirrored', [-1, 1]],
  ] as const)
    for (const normal of maps)
      material(`${normal ?? 'ramp'}${suffix}`, {
        textures: { color: 'ramp.png', ...(normal ? { normal: `${normal}.png` } : {}) },
        values: { ...values, uvScale },
      });
  writeFileSync(join(root, 'materials', 'identity.glsl'), IDENTITY);
  for (const normal of maps)
    material(`${normal ?? 'ramp'}-glsl`, {
      shader: 'identity.glsl',
      textures: { color: 'ramp.png', ...(normal ? { normal: `${normal}.png` } : {}) },
      values,
    });
  // only the normal image
  material('none', { values });
  for (const normal of ['flat', 'right', 'left'])
    material(`only-${normal}`, { textures: { normal: `${normal}.png` }, values });
  material('glsl', { shader: 'glsl.glsl', textures: { normal: 'right.png' }, values });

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
    const camAxis = (k: number) => cam.slice(4 * k, 4 * k + 3) as unknown as Vec3;
    const toCamera = camAxis(2);
    /** The point `x` right and `y` up of the one 3 m in front of the camera. */
    const place = (x: number, y: number): Vec3 =>
      add(add(add(camAxis(3), toCamera, -3), camAxis(0), x), camAxis(1), y);
    const facing = decomposeRigid(cam).rotation as Quat;
    const apply = (ops: SceneOp[]) =>
      editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

    const SIZE = 0.4;
    const spots = [-0.6, 0, 0.6].flatMap((x) => [0.3, -0.3].map((y) => [x, y] as const));
    const spotOf = (i: number) => place(...spots[i]!);
    const scaleOf = (o: Object3): Vec3 => o.s ?? [SIZE, SIZE, SIZE];
    const entity = (id: string, i: number, o: Object3, mat: string) =>
      testEntity({
        ...{ id, name: id, role: o.role, ...(o.sub ? { sub: o.sub } : {}) },
        data: { material: mat, ...(o.map ? { map: o.map, size: [0.55, 0.55, 0.55] } : {}) },
        transform: { t: spotOf(i), r: rotQuat(...mul(facing, o.r)), s: scaleOf(o) },
      });
    const suffixOf = (o: Object3) => (o.glsl ? '-glsl' : o.uvScale ? '-mirrored' : '');
    let shown: string[] = [];
    const show = async (objects: Record<string, Object3>, mat: string) => {
      const ids = Object.keys(objects);
      await apply([
        ...shown.map((id) => ({ op: 'remove' as const, id })),
        {
          op: 'add',
          entities: ids.map((id, i) =>
            entity(id, i, objects[id]!, `${mat}${suffixOf(objects[id]!)}`),
          ),
        },
      ]);
      shown = ids;
    };
    const sampleAt = (name: string, w: Vec3) =>
      page.evaluate(
        async ([name, w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 1;
          const y = Math.round(p.v * size.height) - 1;
          return (await t.graph.sample('game', name, { x, y, width: 3, height: 3 })).mean;
        },
        [name, w] as const,
      );
    const normalAt = async (w: Vec3): Promise<Vec3> => {
      const [x, y] = await sampleAt('gbuffer.normal', w);
      return octDecode([x!, y!]);
    };
    /** Of the side to the camera: its middle, its normal and two axes across it (world). */
    const sideOf = (i: number, o: Object3) => {
      const axes = axesOf(mul(facing, o.r));
      const s = scaleOf(o);
      const k = [0, 1, 2].reduce((a, b) =>
        Math.abs(dot(axes[b]!, toCamera)) > Math.abs(dot(axes[a]!, toCamera)) ? b : a,
      );
      const out = scaled(axes[k]!, Math.sign(dot(axes[k]!, toCamera)));
      const across = [0, 1, 2].filter((a) => a !== k);
      const depth = o.sub === 'plane' ? 0 : Math.abs(s[k]!) / 2;
      return {
        ...{ out, middle: add(spotOf(i), out, depth) },
        a: axes[across[0]!]!,
        b: axes[across[1]!]!,
        size: across.map((a) => Math.abs(s[a]!)) as [number, number],
      };
    };
    /** The point of `o` at `off` + (da, db); on a round one out to its surface. */
    const pointOf = (i: number, o: Object3, da = 0, db = 0): Vec3 => {
      const f = sideOf(i, o);
      const [u, v] = [(o.off?.[0] ?? 0.2) + da, (o.off?.[1] ?? 0.2) + db];
      const flat = add(add(f.middle, f.a, u * f.size[0]), f.b, v * f.size[1]);
      if (o.sub !== 'sphere' && o.map !== 'ball.glsl') return flat;
      return add(flat, f.out, (Math.sqrt(0.25 - u * u - v * v) - 0.5) * SIZE);
    };
    const settled = async (objects: Record<string, Object3>, read: () => Promise<unknown>) => {
      const drawn = () =>
        role === 'mesh'
          ? page.evaluate(() => window.__renderRiffStage3!.meshes().count)
          : page.evaluate(() => window.__renderRiffStage3!.sdf().textured);
      await expect
        .poll(drawn, { timeout: 30_000 })
        .toBeGreaterThanOrEqual(Object.keys(objects).length);
      let last = '';
      await expect
        .poll(
          async () => {
            const now = JSON.stringify(await read());
            const same = now === last;
            last = now;
            return same;
          },
          { timeout: 15_000, intervals: [150] },
        )
        .toBe(true);
    };

    /** The normals of `objects` with every map against the way their colour image lies. */
    const checkLeans = async (objects: Record<string, Object3>) => {
      const all = Object.entries(objects);
      const normals = () => Promise.all(all.map(([, o], i) => normalAt(pointOf(i, o))));
      await show(objects, 'ramp');
      await settled(objects, normals);
      const plain = await normals();
      // where the image's right and top are: the ramp's change across the side
      const D = 0.08;
      const image: { right: Vec3; top: Vec3 }[] = [];
      for (const [i, [id, o]] of all.entries()) {
        const f = sideOf(i, o);
        const at = async (da: number, db: number) =>
          sampleAt('gbuffer.albedo', pointOf(i, o, da, db));
        const [a1, a0, b1, b0] = [await at(D, 0), await at(-D, 0), await at(0, D), await at(0, -D)];
        const along = (c: 0 | 1, sign: number) => {
          const da = (a1[c]! - a0[c]!) / f.size[0];
          const db = (b1[c]! - b0[c]!) / f.size[1];
          expect(Math.hypot(da, db), `${id}: the ramp is there`).toBeGreaterThan(0.05);
          const v = add(scaled(f.a, da * sign), f.b, db * sign);
          return unit(add(v, plain[i]!, -dot(v, plain[i]!)));
        };
        image.push({ right: along(0, 1), top: along(1, -1) });
      }
      const seen: Record<string, Record<string, string>> = {};
      for (const [name, [x, y]] of Object.entries({ flat: [0, 0] as const, ...LEANS })) {
        await show(objects, name);
        // the first normal that leans: the image is loaded and drawn
        if (name !== 'flat')
          await expect
            .poll(async () => dot((await normals())[0]!, plain[0]!), { timeout: 30_000 })
            .toBeLessThan(0.95);
        await settled(objects, normals);
        for (const [i, n] of (await normals()).entries()) {
          const [id, o] = all[i]!;
          const { right, top } = image[i]!;
          const z = name === 'flat' ? 1 : UPRIGHT;
          const want = unit(add(add(scaled(plain[i]!, z), right, x), top, y));
          const got = [dot(n, right), dot(n, top), dot(n, plain[i]!)].map((v) => v.toFixed(3));
          (seen[id] ??= {})[name] = got.join(' ');
          const off = Math.hypot(...add(n, want, -1));
          expect(off, `${id} ${name}: right, top, out = ${got.join(' ')}`).toBeLessThan(
            o.within ?? 0.02,
          );
        }
      }
      console.log(`[m4n] ${role} (right, top, out): ${JSON.stringify(seen)}`);
    };

    await checkLeans(
      Object.fromEntries(Object.entries(SIDES).map(([name, r]) => [`side ${name}`, { ...box, r }])),
    );
    const tilted = mul(turn(1, 30), turn(0, 20));
    await checkLeans({
      uneven: { ...box, r: tilted, s: [0.5, 0.25, 0.35] },
      mirrored: { ...box, r: tilted, s: [-0.4, 0.4, 0.4] },
      'mirrored, uneven': { ...box, r: mul(turn(1, 60), turn(0, 20)), s: [0.3, -0.45, 0.35] },
      // near its middle: the blend of the three sides leans a slanted surface less (24 of 30 degrees
      // where the normal is 35 degrees off an axis)
      round: { ...round, r: NONE, off: [0.1, 0.1], within: 0.08 },
      'mirrored image': { ...box, r: NONE, uvScale: [-1, 1] },
      ...(role === 'mesh' ? { plane: { role, sub: 'plane', r: turn(0, 90) } } : {}),
    });
    if (role === 'mesh') {
      const plane = { role, sub: 'plane' } as const;
      await checkLeans({
        below: { ...plane, r: turn(0, -90) },
        'mirrored plane': { ...plane, r: turn(0, 70), s: [-0.4, 0.4, 0.4] },
      });
      await checkLeans({
        'GLSL side': { ...box, r: NONE, glsl: true },
        'GLSL mirrored': { ...box, r: tilted, s: [-0.4, 0.4, 0.4], glsl: true },
      });
    }

    /** The final picture around spot `i`, 0..255. */
    const picture = (i: number, half = 0.13) =>
      page.evaluate(
        async ([w, half]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const h = Math.round(size.height * half);
          const [x, y] = [Math.round(p.u * size.width) - h, Math.round(p.v * size.height) - h];
          const region = { x, y, width: 2 * h, height: 2 * h };
          return Array.from((await t.graph.read('game', 'encoded', region)).data);
        },
        [spotOf(i), half] as const,
      );
    const turned = mul(turn(1, 30), turn(0, 25));
    const shapes: Record<string, Object3> = {
      box: { ...box, r: turned },
      round: { ...round, r: NONE },
      ...(role === 'mesh' ? { plane: { role, sub: 'plane', r: turn(0, 60) } } : {}),
    };
    const pictures = () => Promise.all(Object.keys(shapes).map((_, i) => picture(i)));
    const bright = async () => (await pictures()).map((p) => p.reduce((a, b) => a + b, 0));
    await show(shapes, 'none');
    await expect.poll(async () => (await bright())[0]!, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    const before = await pictures();
    await show(shapes, 'only-flat');
    if (role === 'sdf') await settled(shapes, bright);
    else
      await expect
        .poll(() => page.evaluate(() => window.__renderRiffStage3!.meshes().textureGroups), {
          timeout: 15_000,
        })
        .toBeGreaterThan(0);
    await page.waitForTimeout(500);
    const after = await pictures();
    for (const [k, id] of Object.keys(shapes).entries()) {
      const diff = before[k]!.map((v, i) => Math.abs(v - after[k]![i]!));
      const mean = diff.reduce((a, b) => a + b, 0) / diff.length;
      const over = diff.filter((d) => d > 2).length / diff.length;
      console.log(
        `[m4n] ${role} ${id}, flat map: mean ${mean.toFixed(3)}, over 2: ${over.toFixed(4)}`,
      );
      expect(mean, id).toBeLessThan(0.5);
      expect(over, id).toBeLessThan(0.003); // another shader: single pixels of an outline
    }

    // lit: a side that leans is as bright as one that is turned there
    const lit = async (mat: string, r: Quat) => {
      const o: Object3 = { ...box, r };
      await show({ lit: o }, mat);
      await page.waitForTimeout(700);
      const n = await normalAt(sideOf(0, o).middle);
      const c = (await sampleAt('encoded', sideOf(0, o).middle)).slice(0, 3);
      return { n, light: c.reduce((a, b) => a + b, 0) / 3 };
    };
    const [front, right, left] = [
      await lit('none', NONE),
      await lit('only-right', NONE),
      await lit('only-left', NONE),
    ];
    const [turnedRight, turnedLeft] = [
      await lit('none', turn(1, 30)),
      await lit('none', turn(1, -30)),
    ];
    const lights = { front, right, turnedRight, left, turnedLeft };
    console.log(
      `[m4n] ${role} lit: ${JSON.stringify(
        Object.fromEntries(Object.entries(lights).map(([k, v]) => [k, v.light.toFixed(3)])),
      )}`,
    );
    expect(Math.abs(right.light - left.light)).toBeGreaterThan(0.02);
    expect(Math.abs(right.light - turnedRight.light)).toBeLessThan(0.02);
    expect(Math.abs(left.light - turnedLeft.light)).toBeLessThan(0.02);

    // GLSL without a texture of its own: `s.normal` leans, `vNormal` does not
    await show({ glsl: { ...box, r: NONE } }, 'glsl');
    await expect
      .poll(
        async () =>
          (await sampleAt('gbuffer.normal', sideOf(0, { ...box, r: NONE }).middle))[3]!.toFixed(2),
        { timeout: 30_000 },
      )
      .toBe(UPRIGHT.toFixed(2));

    // for the eye: bumps on every shape
    image(
      'right.png',
      png(256, (x, y) => {
        const [u, v] = [(x % 64) / 32 - 1, (y % 64) / 32 - 1];
        const d = Math.hypot(u, v);
        return d > 0.8 ? texel(0, 0, 1) : texel(u, -v, Math.sqrt(1 - d * d));
      }),
    );
    await show(
      {
        ...{ box: { ...box, r: turned }, round: { ...round, r: turn(1, 40) } },
        uneven: { ...box, r: tilted, s: [0.5, 0.25, 0.35] },
        mirrored: { ...box, r: tilted, s: [-0.4, 0.4, 0.4] },
        ...(role === 'mesh' ? { plane: { role, sub: 'plane', r: turn(0, 60) } } : {}),
      },
      'only-right',
    );
    await page.waitForTimeout(1500);
    const shot = await client.result<CaptureResult>('capture', { target: 'game' });
    console.log(`[m4n] capture ${role}: ${shot.path}`);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
