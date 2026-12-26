// M2b: meshes are drawn with their material files (`materials/<id>.material.json` + `<name>.glsl`),
// the first run of the compiler's `fragmentMaterial` template in a real WebGPU pipeline. Read through
// the debug tap (`graph.sample`) at each cube's projected centre:
// - two GLSL files at once; a declared param from the file's `values` and from an entity's `params`;
// - an edited value reaches the picture and builds no pipeline;
// - a broken GLSL edit keeps the picture and reports the file's line; the fix goes live;
// - G5P3a: a material file created from outside shows up; a deleted GLSL file keeps the picture with
//   one diagnostic, which goes when the file is back;
// - panic bypass draws the built-in look with the values; a missing `default` says nothing.
// M2c: a project with an edited `scene.surface` file opens with `default.material.json` and the look
// that slot gave; its GLSL is edited in the Code tab (Apply = the picture, Save = the file) and a
// restart shows the saved text.
// M2b-3: what a mesh does not store is its material's: a key on one channel of a declared vec3 keeps
// the file's other two, Stop returns to the file; the Inspector shows its values and changes the material.
// M4T: images of `textures/` on the meshes: material-textures-check.ts.
// F4R: a script gives a mesh a material no mesh names, and a colour, while it plays; Stop restores both.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { launchApiApp } from './api-client';
import { checkMaterialTextures } from './material-textures-check';
import { checkNormalMaps } from './normal-maps-check';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, openInspector, toLayout } from './ui';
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
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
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
      .toMatch(/undefinedName/);
    // the editor never opened the file: the diagnostic has the line itself
    expect((await diagnostics('material.tint'))[0]).toMatchObject({
      path: 'materials/tint.glsl',
      position: { line: 9 },
    });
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

test('M2b-3: a timeline and the Inspector start from the values of the material file', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-m2b3-'));
  const sketchRoot = seedSketchRoot(join(dir, 'project'));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  const write = (file: string, text: string) =>
    writeFileSync(join(sketchRoot, 'materials', file), text);
  write('tint.glsl', TINT);
  write('blue.glsl', BLUE);
  const material = (id: string, shader: string, values: object) =>
    write(`${id}.material.json`, JSON.stringify({ version: 1, id, shader, values }));
  material('teal', 'tint.glsl', { roughness: 0.3, tint: [0.2, 0.4, 0.6] });
  material('blue', 'blue.glsl', {});
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({
    userData: join(dir, 'user'),
    sketchRoot,
  });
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
    await client.result('timeline.create', { name: 'tints', duration: 60 });
    const curve = (value: number) => ({
      component: 'mesh',
      property: 'params.tint',
      channel: 1,
      keys: [{ tick: 0, value, interpolation: 'linear' }],
    });
    await client.result('timeline.apply', {
      name: 'tints',
      ops: [
        {
          op: 'insert',
          path: ['tracks'],
          index: 0,
          value: {
            ...{ id: 'tint', kind: 'property', binding: 'Teal' },
            clips: [{ id: 'tint.clip', start: 0, duration: 24_000, curves: [curve(1)] }],
          },
        },
      ],
    });
    const data = { timeline: 'tints', playOnAwake: false, wrap: 'hold' };
    await client.result('scene.apply', {
      ops: [
        {
          op: 'add',
          entities: [
            testEntity({
              id: 'teal',
              name: 'Teal',
              transform: { t: at, r: rot(), s: [0.8, 0.8, 0.8] },
              role: 'mesh',
              sub: 'cube',
              data: { material: 'teal' },
            }),
            testEntity({
              id: 'm2b3-director',
              name: 'Director',
              components: [{ id: 'dir', type: 'timelineDirector', data }],
            }),
          ],
        },
      ],
    });
    const sample = async (name: string) => {
      const mean = await page.evaluate(
        async ([name, w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', name, { x, y, width: 5, height: 5 })).mean;
        },
        [name, at] as const,
      );
      return mean.map((v) => Math.round(v * 10) / 10);
    };
    const albedo = async () => (await sample('gbuffer.albedo')).slice(0, 3);
    const rm = async () => (await sample('gbuffer.normal')).slice(2);
    const fromFile = [0.2, 0.4, 0.6];
    // the G-buffer's albedo is sRGB-encoded: 0.2 / 0.4 / 0.6 / 0.8 -> 0.5 / 0.7 / 0.8 / 0.9
    const shown = [0.5, 0.7, 0.8];
    await expect.poll(albedo, { timeout: 30_000 }).toEqual(shown);
    expect(await rm()).toEqual([0.3, 0]);

    // Play: only the keyed channel moves; an outside edit of the file shows under it
    await client.result('commands.run', { id: 'play.toggle' });
    await expect.poll(albedo, { timeout: 30_000 }).toEqual([0.5, 1, 0.8]);
    material('teal', 'tint.glsl', { roughness: 0.3, tint: [0.8, 0.4, 0.6] });
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([0.9, 1, 0.8]);
    material('teal', 'tint.glsl', { roughness: 0.3, tint: fromFile });
    await expect.poll(albedo, { timeout: 15_000 }).toEqual([0.5, 1, 0.8]);
    await client.result('commands.run', { id: 'play.toggle' });
    await expect.poll(albedo, { timeout: 30_000 }).toEqual(shown);
    expect(await rm()).toEqual([0.3, 0]);

    // the Inspector: the file's values, then another material
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-teal').click();
    await openInspector(editor);
    const number = (id: string) => editor.getByTestId(`inspector-mesh-${id}`);
    await expect(number('roughness')).toHaveAttribute('aria-valuenow', '0.3');
    await expect(number('param-tint-z')).toHaveAttribute('aria-valuenow', '0.6');
    await chooseOption(editor, 'inspector-mesh-material', 'blue');
    await expect.poll(albedo, { timeout: 30_000 }).toEqual([0, 0, 1]);
    expect(await rm()).toEqual([0.5, 1]);
    await expect(number('roughness')).toHaveAttribute('aria-valuenow', '0.5');
    await expect(number('param-tint-z')).toHaveCount(0);
  } finally {
    await app.close();
    for (const d of [dir, apiDir]) rmSync(d, { recursive: true, force: true });
  }
});

/** Sets a material no mesh of the scene names, and a colour, on its own mesh. */
const PAINT = `import { defineComponent } from 'render-riff';
export const Paint = defineComponent({
  id: 'paint',
  update(self, ctx) {
    ctx.write(self.entity, ['components', 'c-mesh', 'data', 'material'], 'scripted');
    ctx.write(self.entity, ['components', 'c-mesh', 'data', 'color'], [0, 0, 1]);
  },
});
`;

test('F4R: a script sets another material and a colour while it plays; Stop restores the look', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-f4r-'));
  const sketchRoot = seedSketchRoot(join(dir, 'project'));
  for (const d of ['materials', 'scripts']) mkdirSync(join(sketchRoot, d), { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(sketchRoot, file), text);
  write('scripts/paint.ts', PAINT);
  // keeps the colour it is given; metallic says that it is this shader
  write('materials/metal.glsl', 'Surface surface(Surface s) { s.metallic = 1.0; return s; }\n');
  write(
    'materials/scripted.material.json',
    JSON.stringify({
      version: 1,
      id: 'scripted',
      shader: 'metal.glsl',
      values: { roughness: 0.2 },
    }),
  );
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({ userData: join(dir, 'user'), sketchRoot });
  try {
    const { editor, page } = app.hook;
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const m = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const at = [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]!) as Vec3;
    const cube = testEntity({
      id: 'painted',
      name: 'Painted',
      parent: null,
      transform: { t: at, r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0, 1, 0] },
      components: [{ id: 'p', type: 'paint', data: {} }],
    });
    await client.result('scene.apply', { ops: [{ op: 'add', entities: [cube] }] });
    /** Albedo, roughness and metallic at the cube's centre. */
    const look = () =>
      page.evaluate(async (w) => {
        const t = window.__renderRiffTest!;
        const p = window.__renderRiffStage3!.project(w, 'game')!;
        const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
        const x = Math.round(p.u * size.width) - 2;
        const y = Math.round(p.v * size.height) - 2;
        const rect = { x, y, width: 5, height: 5 };
        const albedo = (await t.graph.sample('game', 'gbuffer.albedo', rect)).mean.slice(0, 3);
        const rm = (await t.graph.sample('game', 'gbuffer.normal', rect)).mean.slice(2);
        return [...albedo, ...rm].map((v) => Math.round(v * 10) / 10);
      }, at);
    const authored = [0, 1, 0, 0.5, 0];
    await expect.poll(look, { timeout: 30_000 }).toEqual(authored);
    for (let i = 0; i < 2; i++) {
      await client.result('commands.run', { id: 'play.toggle' });
      await expect.poll(look, { timeout: 30_000 }).toEqual([0, 0, 1, 0.2, 1]);
      expect(await client.result('material.get', { name: 'scripted' })).toMatchObject({
        state: 'ready',
        meshes: [{ id: 'painted' }],
      });
      await client.result('commands.run', { id: 'play.toggle' });
      await expect.poll(look, { timeout: 30_000 }).toEqual(authored);
    }
  } finally {
    await app.close();
    for (const d of [dir, apiDir]) rmSync(d, { recursive: true, force: true });
  }
});

// every value the slot started from shows in the G-buffer: colour, 0.5, 0, no emission, the normal
const OLD_SURFACE = `// my look
Surface surface(Surface s) {
    s.albedo = s.albedo.zyx;
    s.roughness = s.roughness * 0.5;
    s.metallic = s.metallic + 0.25;
    s.emissive = s.emissive + vec3(0.0, 3.0, 0.0);
    return s;
}
`;

test('M2c: an edited scene.surface file is the default material after the open; Code tab edit, Save, restart', async () => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-m2c-'));
  const userData = join(dir, 'user');
  const sketchRoot = seedSketchRoot(join(dir, 'project'));
  const file = (p: string) => join(sketchRoot, p);
  // the slot's file as `functionFiles` named it: outside materials/
  mkdirSync(file('looks'), { recursive: true });
  writeFileSync(file('looks/skin.glsl'), OLD_SURFACE);
  const settings = { functionFiles: { 'scene.surface': 'looks/skin.glsl' } };
  writeFileSync(
    file('project.json'),
    JSON.stringify({ kind: 'render-riff.project', version: 1, project: { name: 'old', settings } }),
  );
  const FN = 'material.skin';

  /** Launch, open the stage-3 view and put a coloured cube without a material before the camera. */
  const apiDirs: string[] = [];
  const start = async (again = false) => {
    const { app, client, dir: apiDir } = await launchApiApp({ userData, sketchRoot });
    apiDirs.push(apiDir);
    const { editor, page } = app.hook;
    await expect
      .poll(async () => page.evaluate(() => window.__renderRiffTest!.scene?.state()?.source), {
        timeout: 30_000,
      })
      .toBe('editor');
    // a restart opens the view again by itself
    if (!again) await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const m = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const at = [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]!) as Vec3;
    const cube = testEntity({
      id: 'old-cube',
      name: 'old-cube',
      parent: null,
      transform: { t: at, r: rot(), s: [0.8, 0.8, 0.8] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 0.6, 0.2] },
      components: [],
    });
    const has = await editor.evaluate(() =>
      window.__renderRiffTest!.scene!.state()!.scene.entities.some((e) => e.id === 'old-cube'),
    );
    if (!has)
      await editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), [
        { op: 'add', entities: [cube] },
      ] as SceneOp[]);
    const sample = (name: string) =>
      page.evaluate(
        async ([name, w]) => {
          const t = window.__renderRiffTest!;
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
          const x = Math.round(p.u * size.width) - 2;
          const y = Math.round(p.v * size.height) - 2;
          return (await t.graph.sample('game', name, { x, y, width: 5, height: 5 })).mean;
        },
        [name, at] as const,
      );
    const round = (v: number[]) => v.map((x) => Math.round(x * 100) / 100);
    return {
      app,
      client,
      editor,
      albedo: async () => round((await sample('gbuffer.albedo')).slice(0, 3)),
      roughMetal: async () => round((await sample('gbuffer.normal')).slice(2)),
      scene: () => sample('scene'),
    };
  };

  let run = await start();
  try {
    // the look of the old slot
    await expect.poll(run.albedo, { timeout: 30_000 }).toEqual([0.2, 0.6, 1]);
    expect(await run.roughMetal()).toEqual([0.25, 0.25]);
    expect((await run.scene())[1]).toBeGreaterThan(2.9);
    expect(JSON.parse(readFileSync(file('materials/default.material.json'), 'utf8'))).toEqual({
      version: 1,
      id: 'default',
      shader: 'skin.glsl',
    });
    expect(readFileSync(file('materials/skin.glsl'), 'utf8')).toBe(OLD_SURFACE);
    expect(readFileSync(file('looks/skin.glsl'), 'utf8')).toBe(OLD_SURFACE);
    expect(readFileSync(file('project.json'), 'utf8')).not.toContain('scene.surface');
    const { editor } = run;
    await toLayout(editor, 'production');
    await activateTab(editor, 'Console');
    await expect(
      editor.getByText(/looks\/skin\.glsl was copied to materials\/skin\.glsl/).first(),
    ).toBeVisible();

    // the Code tab: the file opens, Apply changes the picture and not the file
    await activateTab(editor, 'Code');
    await editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), FN);
    const code = editor.locator('.cm-content');
    await expect(code).toContainText('// my look');
    const put = async (text: string) => {
      await code.locator('.cm-line').first().click();
      await editor.keyboard.press('ControlOrMeta+a');
      await editor.keyboard.insertText(text);
    };
    const edited = OLD_SURFACE.replace('s.albedo.zyx', 'vec3(0.0, 0.0, 1.0)');
    await put(edited);
    await editor.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(run.albedo, { timeout: 15_000 }).toEqual([0, 0, 1]);
    expect(readFileSync(file('materials/skin.glsl'), 'utf8')).toBe(OLD_SURFACE);
    // an error: on its line, the last good picture stays
    await put(edited.replace('s.metallic + 0.25', 'nope'));
    await editor.keyboard.press('ControlOrMeta+Enter');
    const diagnostics = () =>
      editor.evaluate((id) => window.__renderRiffTest!.functions!.diagnostics(id), FN);
    await expect.poll(async () => (await diagnostics())[0]?.message).toMatch(/nope/);
    await expect(editor.getByTestId('error-strip')).toContainText('materials/skin.glsl:5');
    expect(await run.albedo()).toEqual([0, 0, 1]);
    // Save writes the file, and what it writes is what runs
    const saved = edited.replace('vec3(0.0, 0.0, 1.0)', 'vec3(1.0, 0.0, 0.0)');
    await put(saved);
    await editor.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => readFileSync(file('materials/skin.glsl'), 'utf8')).toBe(saved);
    await expect.poll(run.albedo, { timeout: 15_000 }).toEqual([1, 0, 0]);
    expect(await diagnostics()).toEqual([]);
    await run.app.close();

    // the next start: the saved text runs, nothing is unsaved, nothing is migrated again
    const before = readFileSync(file('project.json'), 'utf8');
    run = await start(true);
    await expect.poll(run.albedo, { timeout: 30_000 }).toEqual([1, 0, 0]);
    expect(await run.editor.evaluate(() => window.__renderRiffTest!.functions!.dirty())).toEqual(
      [],
    );
    expect(readFileSync(file('project.json'), 'utf8')).toBe(before);
    expect(existsSync(file('materials/skin-2.glsl'))).toBe(false);
    // the web player export does not take materials yet (M2e), and does not fail on them
    const check = await run.client.result<{ problems: Record<string, unknown> }>(
      'export.check',
      {},
    );
    // `player`: the web player is not built for this spec
    expect(check.problems).toMatchObject({
      scene: [],
      missing: [],
      refused: [],
      shaders: [],
      scripts: [],
    });
  } finally {
    await run.app.close().catch(() => {});
    for (const d of [dir, ...apiDirs]) rmSync(d, { recursive: true, force: true });
  }
});

test('M4T: images on meshes: orientation, uvScale, mips, GLSL, a new file, a broken one, the limit', async () => {
  test.setTimeout(300_000);
  await checkMaterialTextures();
});

test('M4N: normal maps on meshes: every side, mirrored and uneven ones, a flat map, lit', async () => {
  test.setTimeout(300_000);
  await checkNormalMaps('mesh');
});
