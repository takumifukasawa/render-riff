// T414 (decision 0011 #19, hybrid deferred): scene cubes write the G-buffer, the full-screen
// lighting adds the scene's light entities (+ ambient) into `scene`. Read through the debug tap
// (`graph.sample`) at a cube's projected centre in the game view:
// - the G-buffer holds the material (albedo + lit id, oct normal facing the camera, roughness /
//   metallic defaults, ~zero velocity for a still camera);
// - the lit face is brighter with the light toward the camera than behind the cube, and with the
//   ambient off the lit value matches the CPU BRDF reference (render-graph `brdf.ts`);
// - light colour / intensity edits (scene ops on the default `sun` entity) reach the pixels;
// - M2c: a material file's `surface()`: the default text reproduces the built-in material, an edit changes
//   the G-buffer, a failing edit reports its GLSL line and keeps the last good material;
// - M1b: each mesh's own roughness / metallic / emissive, kept by panic bypass, a shape change and a
//   reopen; a mirrored mesh's normal.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type { Entity, SceneOp } from '@render-riff/scene';
import { rotationFromZ } from '@render-riff/scene';
import { octDecode, srgbToLinear } from '@render-riff/gpu-pass';
import { directRadiance, DEFAULT_SURFACE_GLSL } from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, expectSelected, toLayout } from './ui';
import { rolePathOf, roleSpecOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type Vec3 = [number, number, number];
type Rgba = [number, number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const CUBE_COLOR: Vec3 = [0.8, 0.7, 0.6];

const cube = (id: string, t: Vec3): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [0.8, 0.8, 0.8] },
    role: 'mesh',
    sub: 'cube',
    data: { color: CUBE_COLOR },
    components: [],
  });

test.describe.configure({ mode: 'serial' });

test('T414: deferred lighting of scene cubes (G-buffer, light direction / colour / intensity, CPU reference, material surface())', async () => {
  test.setTimeout(300_000);
  // the material of the last part: its file holds the default surface()
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-t414-sketch-')));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  writeFileSync(join(sketchRoot, 'materials/user.glsl'), DEFAULT_SURFACE_GLSL);
  writeFileSync(
    join(sketchRoot, 'materials/user.material.json'),
    JSON.stringify({ version: 1, id: 'user', shader: 'user.glsl' }),
  );
  const app = await launchApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // the default scene's light reaches the lighting pass
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.lights())).count)
      .toBe(1);
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views
          .find((x) => x.name === 'game')
          ?.passes.includes('lighting'),
      )
      .toBe(true);

    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];
    const back: Vec3 = [c2w[8]!, c2w[9]!, c2w[10]!]; // +Z: toward the camera
    const centre: Vec3 = [eye[0] - 3 * back[0], eye[1] - 3 * back[1], eye[2] - 3 * back[2]];
    // the cube's front face centre (cube axis-aligned; the camera may look at it obliquely)
    await apply(editor, [{ op: 'add', entities: [cube('lit-cube', centre)] }]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);

    /** Mean of a 5x5 box of `name` in the game view at the projection of `w`. */
    const sample = async (name: string, w: Vec3 = centre): Promise<Rgba> =>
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
    const setSun = (ops: { r?: number[]; color?: Vec3; intensity?: number }) =>
      apply(
        editor,
        [
          ops.r && { op: 'set' as const, id: 'sun', path: ['transform', 'r'], value: ops.r },
          ops.color && {
            op: 'set' as const,
            id: 'sun',
            path: rolePathOf('light', 'color'),
            value: ops.color,
          },
          ops.intensity !== undefined && {
            op: 'set' as const,
            id: 'sun',
            path: rolePathOf('light', 'intensity'),
            value: ops.intensity,
          },
        ].filter((x): x is Exclude<typeof x, false | undefined> => !!x),
      );
    const settle = () => page.waitForTimeout(300);

    // --- G-buffer contents ----------------------------------------------------------------------
    await setSun({ r: rotationFromZ(back) });
    await settle();
    const albedo = await sample('gbuffer.albedo');
    const normal = await sample('gbuffer.normal');
    const velocity = await sample('gbuffer.velocity');
    console.log(`[t414] gbuffer albedo ${albedo} normal ${normal} velocity ${velocity}`);
    // albedo is stored sRGB-encoded (rgba8unorm-srgb): the bytes are the authored sRGB colour
    for (let i = 0; i < 3; i++) expect(albedo[i]).toBeCloseTo(CUBE_COLOR[i]!, 1);
    expect(Math.round(albedo[3] * 255)).toBe(1); // shading id: lit
    const n = octDecode([normal[0], normal[1]]);
    // the visible face's normal points toward the camera
    expect(n[0] * back[0] + n[1] * back[1] + n[2] * back[2]).toBeGreaterThan(0.5);
    expect(normal[2]).toBeCloseTo(0.5, 3); // roughness default
    expect(normal[3]).toBeCloseTo(0, 3); // metallic default
    expect(Math.abs(velocity[0]) + Math.abs(velocity[1])).toBeLessThan(1e-3);

    // --- light direction: toward the camera vs behind the cube ----------------------------------
    const front = await sample('scene');
    await setSun({ r: rotationFromZ([-back[0], -back[1], -back[2]]) });
    await settle();
    const behind = await sample('scene');
    console.log(`[t414] light toward camera ${front}, light behind ${behind}`);
    expect(front[0]).toBeGreaterThan(behind[0] * 3);
    expect(behind[0]).toBeGreaterThan(0.005); // the ambient still lights it

    // --- CPU reference (ambient off, light exactly along the face normal) -----------------------
    await page.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 0 }));
    // the light along the decoded normal: NL = 1
    await setSun({ r: rotationFromZ(n), color: [1, 1, 1], intensity: 3 });
    await settle();
    const lit = await sample('scene');
    const cubeAt = await page.evaluate(([w]) => window.__renderRiffStage3!.project(w, 'game')!, [
      centre,
    ] as const);
    // view vector: from the face point toward the eye (the face centre is about 0.4 m in front)
    const face: Vec3 = [centre[0] + n[0] * 0.4, centre[1] + n[1] * 0.4, centre[2] + n[2] * 0.4];
    const v: Vec3 = [eye[0] - face[0], eye[1] - face[1], eye[2] - face[2]];
    const ref = directRadiance(
      { albedo: CUBE_COLOR.map(srgbToLinear) as unknown as Vec3, roughness: 0.5, metallic: 0 },
      n,
      v,
      { l: n, e: [3, 3, 3] },
    );
    console.log(`[t414] lit ${lit} CPU ${ref} (cube at u ${cubeAt.u} v ${cubeAt.v})`);
    for (let i = 0; i < 3; i++) expect(Math.abs(lit[i]! - ref[i]!) / ref[i]!).toBeLessThan(0.05);

    // --- colour / intensity edits ---------------------------------------------------------------
    await setSun({ color: [1, 0, 0] });
    await settle();
    const red = await sample('scene');
    expect(red[0]).toBeCloseTo(lit[0], 2);
    expect(red[1]).toBeLessThan(lit[1] * 0.05);
    await setSun({ color: [1, 1, 1], intensity: 6 });
    await settle();
    const twice = await sample('scene');
    for (let i = 0; i < 3; i++) expect(twice[i]! / lit[i]!).toBeCloseTo(2, 1);
    await page.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 1 }));
    await setSun({ intensity: 3 });

    // --- a material's surface() ------------------------------------------------------------------
    await settle();
    const before = {
      albedo: await sample('gbuffer.albedo'),
      normal: await sample('gbuffer.normal'),
      scene: await sample('scene'),
    };
    await apply(editor, [
      { op: 'set', id: 'lit-cube', path: rolePathOf('mesh', 'material'), value: 'user' },
    ]);
    const FN = 'material.user';
    await expect
      .poll(() =>
        editor.evaluate(() => window.__renderRiffTest!.functions!.list().map((f) => f.id)),
      )
      .toContain(FN);
    const userApply = (text: string) =>
      editor.evaluate(
        async ([id, t]) => {
          const f = window.__renderRiffTest!.functions!;
          const { status } = await f.apply(id, t);
          return { status, diagnostics: f.diagnostics(id) };
        },
        [FN, text] as const,
      );
    const def = await userApply(DEFAULT_SURFACE_GLSL);
    expect(def.status).toBe('applied');
    await settle();
    const same = {
      albedo: await sample('gbuffer.albedo'),
      normal: await sample('gbuffer.normal'),
      scene: await sample('scene'),
    };
    console.log(
      `[t414] built-in ${JSON.stringify(before)} default surface() ${JSON.stringify(same)}`,
    );
    for (const k of ['albedo', 'normal', 'scene'] as const)
      for (let i = 0; i < 4; i++) expect(Math.abs(same[k][i]! - before[k][i]!)).toBeLessThan(2e-3);

    const glow = `Surface surface(Surface s) {
    s.albedo = vec3(0.0, 1.0, 0.0);
    s.emissive = vec3(4.0, 0.0, 0.0);
    return s;
}
`;
    expect((await userApply(glow)).status).toBe('applied');
    await settle();
    const g1 = { albedo: await sample('gbuffer.albedo'), scene: await sample('scene') };
    console.log(`[t414] glowing surface ${JSON.stringify(g1)}`);
    expect(g1.albedo[1]).toBeGreaterThan(0.99);
    expect(g1.albedo[0]).toBeLessThan(0.01);
    expect(g1.scene[0]).toBeGreaterThan(4); // emissive + no red albedo light

    const broken = `Surface surface(Surface s) {
    s.albedo = vec3(0.0, 1.0, 0.0);
    s.emissive = undefinedName;
    return s;
}
`;
    const bad = await userApply(broken);
    expect(bad.status).toBe('compile-failed');
    const d0 = bad.diagnostics[0];
    console.log(`[t414] failing surface diagnostic ${JSON.stringify(d0)}`);
    expect(d0?.message ?? '').toMatch(/undefinedName/);
    expect(d0?.path ?? '').toMatch(/materials\/user\.glsl$/);
    // on the GLSL line (3) of the user's text
    expect(broken.slice(d0!.range!.from, d0!.range!.to)).toBe('undefinedName');
    await settle();
    const g2 = { albedo: await sample('gbuffer.albedo'), scene: await sample('scene') };
    expect(g2.albedo[1]).toBeCloseTo(g1.albedo[1], 3);
    expect(g2.scene[0]).toBeCloseTo(g1.scene[0], 2);
    // panic bypass: user code skipped, the built-in material draws
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('bypass'));
    await expect
      .poll(async () => (await sample('gbuffer.albedo'))[0])
      .toBeCloseTo(before.albedo[0], 2);
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('off'));
    await expect.poll(async () => (await sample('gbuffer.albedo'))[0]).toBeLessThan(0.01);

    // --- inspector: the Light section edits the light entity (one transaction per entry) ------
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sun').click();
    await expect(editor.getByTestId('inspector-section-entity-a-light')).toBeVisible();
    // A401: the header shows the type; the sub-type (directional / point) is a dropdown
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Light');
    await expectSelected(editor, 'inspector-actor-sub', 'directional');
    const sunActor = async () =>
      roleSpecOf((await state(page))?.scene.entities.find((e) => e.id === 'sun'));
    const sunLight = async () => (await sunActor())?.data;
    const intensity = editor.getByTestId('inspector-light-intensity');
    await intensity.click();
    await editor.keyboard.type('1.5');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => (await sunLight())?.['intensity']).toBe(1.5);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.lights())).data[0])
      .toBeCloseTo(1.5, 5);
    await editor.getByTestId('inspector-light-color-g').click();
    await editor.keyboard.type('0');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => (await sunLight())?.['color']).toEqual([1, 0, 1]);
    await chooseOption(editor, 'inspector-actor-sub', 'point');
    await expect.poll(async () => (await sunActor())?.sub).toBe('point');
    // switching keeps the shared values (colour, intensity); one undo step brings it back
    expect((await sunLight())?.['intensity']).toBe(1.5);
    expect(await editor.evaluate(() => window.__renderRiffTest!.scene!.undo!())).toBe(true);
    await expect.poll(async () => (await sunActor())?.sub).toBe('directional');
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

test('M1b: roughness / metallic / emissive per mesh; panic bypass, a mirrored mesh, shape change, reopen', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-m1b-user-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-m1b-sketch-')));
  type App = Awaited<ReturnType<typeof launchApp>>;
  const openStage3 = async (app: App, meshes: number | null) => {
    const { editor, page } = app.hook;
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    // R413: a restart opens the view again by itself
    if (meshes === null) await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    if (meshes !== null)
      await expect
        .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
        .toBe(meshes);
  };
  /** Mean of a 5x5 box of `name` in the game view at the projection of `w`. */
  const sampleAt = (page: Page, name: string, w: Vec3): Promise<Rgba> =>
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
  const rm = async (page: Page, w: Vec3) => (await sampleAt(page, 'gbuffer.normal', w)).slice(2);
  const at: Record<string, Vec3> = {};

  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page } = app.hook;
      await openStage3(app, null);
      const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
      const right: Vec3 = [c2w[0]!, c2w[1]!, c2w[2]!];
      const up: Vec3 = [c2w[4]!, c2w[5]!, c2w[6]!];
      const back: Vec3 = [c2w[8]!, c2w[9]!, c2w[10]!];
      const place = (x: number, y: number): Vec3 =>
        [0, 1, 2].map((i) => c2w[12 + i]! - 3 * back[i]! + x * right[i]! + y * up[i]!) as Vec3;
      const mesh = (id: string, x: number, y: number, data: Record<string, unknown>, sx = 0.35) => {
        at[id] = place(x, y);
        return testEntity({
          id,
          name: id,
          parent: null,
          transform: { t: at[id], r: rot(), s: [sx, 0.35, 0.35] },
          role: 'mesh',
          sub: 'cube',
          data,
          components: [],
        });
      };
      await apply(editor, [
        { op: 'set', id: 'sun', path: ['transform', 'r'], value: rotationFromZ(back) },
        {
          op: 'add',
          entities: [
            mesh('m1b-shiny', -0.6, 0.3, { params: { roughness: 0.1 } }),
            mesh('m1b-metal', 0, 0.3, { params: { roughness: 0.9, metallic: 1 } }),
            mesh('m1b-glow', 0.6, 0.3, { params: { emissive: [4, 0, 0] } }),
            // as a scene saved before M1b: a colour, no params
            mesh('m1b-old', -0.6, -0.3, { color: CUBE_COLOR }),
            mesh('m1b-plain', 0, -0.3, {}),
            mesh('m1b-mirror', 0.6, -0.3, { color: CUBE_COLOR }, -0.35),
          ],
        },
      ]);
      await expect
        .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
        .toBe(6);
      await page.waitForTimeout(300);

      const close = (got: readonly number[], want: readonly number[], digits = 2) =>
        want.forEach((v, i) => expect(got[i], `${got} vs ${want}`).toBeCloseTo(v, digits));
      const checkValues = async () => {
        close(await rm(page, at['m1b-shiny']!), [0.1, 0]);
        close(await rm(page, at['m1b-metal']!), [0.9, 1]);
        close(await rm(page, at['m1b-glow']!), [0.5, 0]);
        close(await rm(page, at['m1b-old']!), [0.5, 0], 3);
        const lit = await Promise.all(
          ['m1b-shiny', 'm1b-metal', 'm1b-glow'].map((id) => sampleAt(page, 'scene', at[id]!)),
        );
        expect(lit[2]![0], `glow ${lit[2]}`).toBeGreaterThan(4); // emissive is added to the light
        expect(lit[2]![1]).toBeLessThan(4);
        // the same grey: the rough metal has no diffuse light
        expect(
          Math.abs(lit[0]![1] - lit[1]![1]),
          `shiny ${lit[0]} metal ${lit[1]}`,
        ).toBeGreaterThan(0.02);
      };
      await checkValues();
      close(await sampleAt(page, 'gbuffer.albedo', at['m1b-old']!), CUBE_COLOR);
      // no stored colour: the default grey, not black
      close(await sampleAt(page, 'gbuffer.albedo', at['m1b-plain']!), [0.8, 0.8, 0.8]);

      // a mirrored mesh (negative scale): its visible face's normal is the unmirrored one's
      const normalOf = async (id: string) => {
        const n = await sampleAt(page, 'gbuffer.normal', at[id]!);
        return octDecode([n[0], n[1]]);
      };
      const facing = (n: readonly number[]) => n.reduce((d, x, i) => d + x * back[i]!, 0);
      expect(facing(await normalOf('m1b-old')), 'normal of the plain mesh').toBeGreaterThan(0.5);
      expect(facing(await normalOf('m1b-mirror')), 'normal of the mirrored mesh').toBeGreaterThan(
        0.5,
      );

      // panic bypass skips user code, not the entities' values
      const panic = (mode: 'bypass' | 'off') =>
        page.evaluate((m) => window.__renderRiffTest!.graph.failure.setPanic(m), mode);
      await panic('bypass');
      await page.waitForTimeout(300);
      await checkValues();
      await panic('off');

      // the inspector edits the entity's value; a shape change keeps it
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-row-m1b-shiny').click();
      await editor.getByTestId('inspector-mesh-roughness').click();
      await editor.keyboard.type('0.25');
      await editor.keyboard.press('Enter');
      await expect.poll(async () => (await rm(page, at['m1b-shiny']!))[0]).toBeCloseTo(0.25, 2);
      await chooseOption(editor, 'inspector-actor-sub', 'sphere');
      const shiny = async () =>
        roleSpecOf((await state(page))?.scene.entities.find((e) => e.id === 'm1b-shiny'));
      await expect.poll(async () => (await shiny())?.sub).toBe('sphere');
      await expect.poll(async () => (await rm(page, at['m1b-shiny']!))[0]).toBeCloseTo(0.25, 2);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await app.close();
    }

    const again = await launchApp({ userData, sketchRoot });
    try {
      const { page } = again.hook;
      await openStage3(again, 6);
      const saved = (await state(page))!.scene.entities;
      expect(roleSpecOf(saved.find((e) => e.id === 'm1b-shiny'))).toMatchObject({
        sub: 'sphere',
        data: { params: { roughness: 0.25 } },
      });
      await expect.poll(async () => (await rm(page, at['m1b-shiny']!))[0]).toBeCloseTo(0.25, 2);
      const metal = await rm(page, at['m1b-metal']!);
      expect(metal[0]).toBeCloseTo(0.9, 2);
      expect(metal[1]).toBeCloseTo(1, 2);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

async function startSender(): Promise<{ port: number; proc: ChildProcess }> {
  const port = await freePort();
  const proc = spawn(
    process.execPath,
    [join(repoRoot, 'scripts/fake-sender.mjs'), '--port', String(port), '--no-bonjour', '--quiet'],
    { cwd: repoRoot, stdio: 'ignore' },
  );
  const deadline = Date.now() + 40_000;
  for (;;) {
    const ok = await new Promise<boolean>((res) => {
      const c = netConnect(port, '127.0.0.1');
      c.once('connect', () => (c.destroy(), res(true)));
      c.once('error', () => res(false));
    });
    if (ok) return { port, proc };
    if (Date.now() > deadline) throw new Error('fake sender did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
}

type LaneStat = { id: string; throttle: number; alive: number | null };
type VfxHook = { stats(): LaneStat[]; setThrottle(id: string, v: number): void };

test('T414: lit voxels write the G-buffer (lit id) and the capture background stays unlit', async ({
  hook,
}) => {
  test.setTimeout(180_000);
  const { page, editor } = hook;
  const sender = await startSender();
  try {
    await page.evaluate(
      (p) => window.api!.capture.connect({ kind: 'tcp', host: '127.0.0.1', port: p }),
      sender.port,
    );
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const litFraction = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.graph.sample('game', 'gbuffer.albedo')))
        .mean[3] * 255;
    // the capture background fills the view: unlit (id 0) everywhere before the voxels
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__renderRiffStage3!.state())).framesShown,
        {
          timeout: 30_000,
        },
      )
      .toBeGreaterThan(3);
    const before = await litFraction();
    await page.evaluate(() =>
      (window as unknown as { __renderRiffVfx: VfxHook }).__renderRiffVfx.setThrottle('voxels', 1),
    );
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              (window as unknown as { __renderRiffVfx: VfxHook }).__renderRiffVfx.stats(),
            )
          ).find((s) => s.id === 'voxels')?.alive ?? 0,
        { timeout: 45_000 },
      )
      .toBeGreaterThan(5); // short-lived, human-only spawns: a few dozen alive
    await expect.poll(litFraction, { timeout: 15_000 }).toBeGreaterThan(before + 1e-4);
    console.log(`[t414] lit pixel fraction: before ${before}, with voxels ${await litFraction()}`);
    expect((await page.evaluate(() => window.__renderRiffStage3!.state())).error).toBeNull();
    await page.evaluate(() =>
      (window as unknown as { __renderRiffVfx: VfxHook }).__renderRiffVfx.setThrottle('voxels', 0),
    );
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  } finally {
    await page.evaluate(() => window.api!.capture.disconnect()).catch(() => {});
    sender.proc.kill();
  }
});
