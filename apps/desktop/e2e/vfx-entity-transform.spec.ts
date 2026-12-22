// VI3: a particles entity's world matrix moves its VFX lane when it is drawn. One small red cloud
// (a copy of freeParticles: spawns without a capture) is drawn where the entity is, follows its
// parent and shrinks with its scale; the lane is never rebuilt or replaced by a move.
// VI5: the same for the other render modules (lit mesh and its shadow, quad, ribbon), in one capture.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { rotationFromZ } from '@render-riff/scene';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng, probe, type DecodedPng } from './png-probe';
import { seedSketchRoot } from './sketch-root';

type V3 = [number, number, number];
const LANE = 'e-cloud';
const CAPACITY = 50_000;

/** The red pixels of a capture: how many (every 2nd in x and y), their mean u and u spread. */
function redOf(img: DecodedPng) {
  let n = 0;
  let sum = 0;
  let sq = 0;
  for (let y = 0; y < img.height; y += 2)
    for (let x = 0; x < img.width; x += 2) {
      const i = (y * img.width + x) * 4;
      if (!(img.rgba[i]! > 60 && img.rgba[i + 1]! < 30 && img.rgba[i + 2]! < 30)) continue;
      const u = x / img.width;
      n++;
      sum += u;
      sq += u * u;
    }
  const mean = sum / Math.max(1, n);
  return { n, u: mean, spread: Math.sqrt(Math.max(0, sq / Math.max(1, n) - mean * mean)) };
}

test('VI3: a lane is drawn at its entity (and its parent), its particles are kept', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page } = app.hook;
  const lane = () =>
    page.evaluate((id) => {
      const h = window.__renderRiffVfx!;
      const s = h.stats().find((x) => x.id === id);
      return (
        s && { alive: s.alive, throttle: s.throttle, error: s.error, revision: h.revision(id) }
      );
    }, LANE);
  try {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await client.result('vfx.create', { name: 'cloud', from: 'freeParticles' });
    // dim: the overlap of all particles stays below 1, so no bloom widens the cloud
    const red = { slowR: 0.5, slowG: 0, slowB: 0, fastR: 0.5, fastG: 0, fastB: 0 };
    const made = await client.result<VfxApplyApiResult>('vfx.apply', {
      name: 'cloud',
      ops: [
        { op: 'set', path: ['capacity'], value: CAPACITY },
        { op: 'set', path: ['render', 'out', 'params'], value: red },
      ],
    });
    expect(made.status, JSON.stringify(made)).not.toBe('failed');

    const apply = (ops: unknown[]) =>
      client.result<SceneApplyResult>('scene.apply', { ops, label: 'move' });
    const set = (id: string, key: 't' | 's', value: V3) =>
      apply([{ op: 'set', id, path: ['transform', key], value }]);
    /** The red cloud in the game view once scene revision `seq` is drawn. */
    const shot = async (seq: number) =>
      redOf(
        decodePng(
          (await client.result<CaptureResult>('capture', { target: 'game', afterSeq: seq })).path,
        ),
      );
    const uOf = async (world: V3) =>
      (await page.evaluate((w) => window.__renderRiffStage3!.project(w), world))!.u;

    // the entities' world position is in front of the game camera, 0.6 m left / right of its axis
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const inFront = (x: number): V3 =>
      [0, 1, 2].map((k) => cam[12 + k]! - 3 * cam[8 + k]! + x * cam[k]!) as V3;
    const [left, right] = [inFront(-0.6), inFront(0.6)];

    const entity = (id: string, parent: string | null, s: number, components: unknown[]) => ({
      id,
      name: id,
      parent,
      transform: { t: [0, 0, 0], r: [0, 0, 0], s: [s, s, s] },
      components,
    });
    const data = { lane: 'cloud', enabled: true };
    const added = await apply([
      {
        op: 'add',
        entities: [
          entity('e-parent', null, 1, []),
          entity(LANE, 'e-parent', 0.15, [{ id: 'c-particles', type: 'particles', data }]),
        ],
      },
    ]);
    expect(added.seq).toBeGreaterThan(0);
    await expect.poll(async () => (await lane())?.alive, { timeout: 30_000 }).toBeDefined();
    await client.result('params.set', { id: `vfx.${LANE}.throttle`, value: 1 });
    await expect.poll(async () => (await lane())?.alive, { timeout: 30_000 }).toBe(CAPACITY);
    const before = await lane();

    const a = await shot((await set(LANE, 't', left)).seq);
    const b = await shot((await set(LANE, 't', right)).seq);
    // the parent carries it back to the left
    const back = left.map((v, k) => v - right[k]!) as V3;
    const c = await shot((await set('e-parent', 't', back)).seq);
    // half the size, same place
    const d = await shot((await set(LANE, 's', [0.075, 0.075, 0.075])).seq);

    const [uL, uR] = [await uOf(left), await uOf(right)];
    const seen = JSON.stringify({ uL, uR, a, b, c, d }, (_, v: unknown) =>
      typeof v === 'number' ? Number(v.toFixed(3)) : v,
    );
    console.log(`[vi3] ${seen}`);
    expect(uR - uL, seen).toBeGreaterThan(0.1);
    for (const r of [a, b, c, d]) expect(r.n, seen).toBeGreaterThan(50);
    expect(Math.abs(a.u - uL), seen).toBeLessThan(0.03);
    expect(Math.abs(b.u - uR), seen).toBeLessThan(0.03);
    expect(Math.abs(c.u - uL), seen).toBeLessThan(0.03);
    expect(Math.abs(d.u - uL), seen).toBeLessThan(0.03);
    expect(d.spread, seen).toBeLessThan(a.spread * 0.75);
    // the same lane: a new one would start at Throttle 0 and empty; a rebuild has a new revision
    expect(await lane()).toEqual(before);
    expect(await app.hook.diagnostics()).toEqual([]);
  } finally {
    await app.close();
  }
});

/** Puts the one particle of a lane at `local` every step. */
const place = (local: string) => `/* rr-module
{
  "doc": "Places the particle in the entity's space.",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.position", "particle.velocity"]
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.xyz = vec3(0.0);
    particle.position.xyz = ${local};
}
`;
type Module = { id: string; module: string; params?: Record<string, unknown> };
const FREE: Stacks = {
  emitter: [{ id: 'fill', module: 'FillToCapacity' }],
  initialize: [{ id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } }],
  update: [{ id: 'place', module: 'still.glsl' }],
};
type Stacks = Record<'emitter' | 'initialize' | 'update', Module[]>;
/** An effect of one particle that stays alive. */
const oneParticle = (id: string, [r, g, b]: V3, out: Omit<Module, 'id'>, stacks = FREE) => ({
  ...{ schema: 'render-riff.vfx-effect', version: 2, id, name: id, capacity: 1 },
  ...stacks,
  initialize: [
    stacks.initialize[0]!,
    { id: 'size', module: 'SetSize', params: { size: 0.2 } },
    { id: 'color', module: 'SetColor', params: { r, g, b } },
    ...stacks.initialize.slice(1),
  ],
  render: [{ id: 'out', ...out }],
});
const EFFECTS = [
  oneParticle('oneMesh', [0.8, 0.02, 0.02], { module: 'OutputMesh' }),
  oneParticle('oneQuad', [0, 0.8, 0], { module: 'OutputQuad' }),
  // The head swings along local x: the ribbon is a bar 0.3 m long and 0.06 m wide. A strip head
  // can only spawn from a capture (AllocStrip rejects, FreeSpawn cannot): the test plays a clip.
  oneParticle(
    'oneStrip',
    [0, 0, 0.8],
    {
      module: 'OutputStrip',
      params: {
        ...{ blend: 'alpha', stripCount: 1, points: 128, eventCapacity: 64, pointLife: 1.5 },
        ...{ widthStart: 0.06, widthEnd: 0.06, alphaCurve: 0.01 },
      },
    },
    {
      emitter: [{ id: 'rate', module: 'SpawnRate', params: { trigger: 'rate', rate: 1000 } }],
      initialize: [
        {
          id: 'spawn',
          module: 'PositionFromDepth',
          params: { sampling: 'random', includeHuman: true, includeNonHuman: true },
        },
        { id: 'life', module: 'SetLifetime', params: { min: 600, max: 600 } },
        { id: 'strip', module: 'AllocStrip' },
      ],
      update: [
        { id: 'place', module: 'swing.glsl' },
        { id: 'emit', module: 'EmitTrailEvents', params: { rate: 60 } },
        { id: 'age', module: 'AgeAndKill' },
      ],
    },
  ),
];

// Everything below is in the game camera's space (x right, y up, z towards the camera): the
// entities are children of a rig at the camera.
const TO_LIGHT: V3 = [-1.2, 1.2, 1];
const WALL_FRONT = -3.55;
type Item = { effect: string; at: V3; yaw?: number; s?: V3 };
const cube = (x: number, yaw: number, s: V3 = [1, 1, 1]): Item => ({
  effect: 'oneMesh',
  at: [x, 0.55, -3],
  yaw,
  s,
});
const ITEMS = {
  // an edge towards the camera: the left face looks at the light, the right one away from it
  plain: cube(-1.2, 45),
  turned: cube(-0.4, 225),
  mirrored: cube(0.4, 45, [-1, 1, 1]),
  big: cube(1.2, 45, [1.5, 1.5, 1.5]),
  quad: { effect: 'oneQuad', at: [-1.4, -0.75, -3] },
  quadBig: { effect: 'oneQuad', at: [-0.7, -0.75, -3], s: [2, 2, 2] },
  strip: { effect: 'oneStrip', at: [0, -0.75, -3] },
  stripBig: { effect: 'oneStrip', at: [0.9, -0.75, -3], s: [2, 2, 2] },
} satisfies Record<string, Item>;
type Name = keyof typeof ITEMS;
const NAMES = Object.keys(ITEMS) as Name[];

test('VI5: lit mesh, its shadow, quad and ribbon are drawn at the entity Transform', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-vi5-sk-')));
  writeFileSync(join(sketchRoot, 'vfx', 'still.glsl'), place('vec3(0.0)'));
  writeFileSync(
    join(sketchRoot, 'vfx', 'swing.glsl'),
    place('vec3(0.15 * sin(time * 20.0), 0, 0)'),
  );
  for (const e of EFFECTS)
    writeFileSync(join(sketchRoot, 'vfx', `${e.id}.vfx.json`), JSON.stringify(e, null, 2));
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-vi5-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 1 }),
  );
  const { app, client } = await launchApiApp({ userData, sketchRoot });
  const { editor, page } = app.hook;
  try {
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => !!window.__renderRiffStage3?.gameCamera(), null, {
      timeout: 30_000,
    });
    // for the ribbon's spawn only: without a capture source in the scene none of it is drawn
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const toWorld = (p: V3, w = 1) =>
      [0, 1, 2].map(
        (k) => p[0] * cam[k]! + p[1] * cam[4 + k]! + p[2] * cam[8 + k]! + w * cam[12 + k]!,
      ) as V3;
    // the camera has no roll: yaw and pitch from its +Z axis
    const deg = 180 / Math.PI;
    const rigR = rot(-Math.asin(cam[9]!) * deg, Math.atan2(cam[8]!, cam[10]!) * deg);
    const added = await client.result<SceneApplyResult>('scene.apply', {
      label: 'render modules',
      ops: [
        {
          op: 'set',
          id: 'sun',
          path: ['transform', 'r'],
          value: rotationFromZ(toWorld(TO_LIGHT, 0)),
        },
        {
          op: 'add',
          entities: [
            testEntity({ id: 'rig', transform: { t: toWorld([0, 0, 0]), r: rigR } }),
            testEntity({
              id: 'wall',
              parent: 'rig',
              transform: { t: [0, 0, WALL_FRONT - 0.05], s: [8, 5, 0.1] },
              role: 'mesh',
              sub: 'cube',
              data: { color: [0.6, 0.6, 0.6] },
            }),
            ...NAMES.map((id) => {
              const { effect, at, yaw = 0, s = [1, 1, 1] }: Item = ITEMS[id];
              const data = { lane: effect, enabled: true, throttle: 1 };
              return testEntity({
                id,
                parent: 'rig',
                transform: { t: at, r: rot(0, yaw, 0), s },
                components: [{ id: 'c-particles', type: 'particles', data }],
              });
            }),
          ],
        },
      ],
    });
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffVfx?.stats() ?? []))
            .filter((s) => (NAMES as string[]).includes(s.id))
            .map((s) => [s.id, s.alive, s.error])
            .sort(),
        { timeout: 60_000 },
      )
      .toEqual(NAMES.map((id) => [id, 1, null]).sort());
    // the ribbon has its full length after half a swing of the head (0.16 s)
    await page.waitForTimeout(500);
    const shot = await client.result<CaptureResult>('capture', {
      target: 'game',
      afterSeq: added.seq,
    });
    copyFileSync(shot.path, test.info().outputPath('modules.png'));
    const img = decodePng(shot.path);
    const uv = async (p: V3) =>
      (await page.evaluate((w) => window.__renderRiffStage3!.project(w), toWorld(p)))!;
    // pixels of one metre at the distance of the items
    const perMetre = ((await uv([0.5, 0, -3])).u - (await uv([-0.5, 0, -3])).u) * img.width;

    /** The box (m, from the item's place) of the pixels around it in its colour (0 r, 1 g, 2 b). */
    const look = async (id: Name, colour: number) => {
      const c = await uv(ITEMS[id].at as V3);
      const [cx, cy] = [c.u * img.width, c.v * img.height];
      const [hw, hh] = [0.35 * perMetre, 0.3 * perMetre];
      const box = { l: 9, r: -9, t: 9, b: -9 };
      for (let y = Math.ceil(cy - hh); y < cy + hh; y++)
        for (let x = Math.max(0, Math.ceil(cx - hw)); x < Math.min(img.width, cx + hw); x++) {
          const i = (y * img.width + x) * 4;
          const v = img.rgba[i + colour]!;
          if (v < 25 || v < 2 * Math.max(...[1, 2].map((k) => img.rgba[i + ((colour + k) % 3)]!)))
            continue;
          const [dx, dy] = [(x - cx) / perMetre, (y - cy) / perMetre];
          box.l = Math.min(box.l, dx);
          box.r = Math.max(box.r, dx);
          box.t = Math.min(box.t, dy);
          box.b = Math.max(box.b, dy);
        }
      return {
        w: box.r - box.l,
        h: box.b - box.t,
        x: (box.r + box.l) / 2,
        y: (box.t + box.b) / 2,
      };
    };
    /** Wall brightness where the light through the item's centre lands / 0.4 m beside it. */
    const shadow = async (id: Name) => {
      const at = ITEMS[id].at as V3;
      const k = (at[2] - WALL_FRONT) / TO_LIGHT[2];
      const hit = async (dx: number) => {
        const p = await uv([at[0] - k * TO_LIGHT[0] + dx, at[1] - k * TO_LIGHT[1], WALL_FRONT]);
        return probe(img, p.u, p.v)[1];
      };
      return (await hit(0)) / (await hit(-0.4));
    };

    /** Red of a cube's left and right face, at the face centres. */
    const faces = async (id: Name) => {
      const at = ITEMS[id].at as V3;
      const d = (0.1 * (id === 'big' ? 1.5 : 1)) / Math.SQRT2;
      const face = async (side: number) => {
        const p = await uv([at[0] + side * d, at[1], at[2] + d]);
        return probe(img, p.u, p.v)[0];
      };
      return { left: await face(-1), right: await face(1) };
    };

    const cubes = ['plain', 'turned', 'mirrored', 'big'] as const;
    const mesh = Object.fromEntries(
      await Promise.all(
        cubes.map(async (id) => [id, { ...(await look(id, 0)), ...(await faces(id)) }] as const),
      ),
    ) as Record<
      (typeof cubes)[number],
      Awaited<ReturnType<typeof look>> & Awaited<ReturnType<typeof faces>>
    >;
    const shadows = await Promise.all(cubes.map(shadow));
    const [quad, quadBig] = [await look('quad', 1), await look('quadBig', 1)];
    const [strip, stripBig] = [await look('strip', 2), await look('stripBig', 2)];
    const seen = JSON.stringify(
      { mesh, shadows, quad, quadBig, strip, stripBig },
      (_, v: unknown) => (typeof v === 'number' ? Number(v.toFixed(3)) : v),
    );
    console.log(`[vi5] ${seen}`);
    const near = (got: number, want: number, by: number) =>
      expect(Math.abs(got - want), `${got} is not ${want}: ${seen}`).toBeLessThan(by);
    // each at its entity, with the size of its scale
    for (const id of cubes) {
      const m = mesh[id];
      const k = id === 'big' ? 1.5 : 1;
      near(m.x, 0, 0.03);
      near(m.y, 0, 0.05);
      near(m.w, 0.2 * Math.SQRT2 * k, 0.03);
      // the side towards the light is the bright one, turned by 180 degrees and mirrored too
      expect(m.left, `${id} ${seen}`).toBeGreaterThan(m.right * 1.5);
    }
    // the shadow lies where the light through the entity hits the wall
    for (const s of shadows) expect(s, seen).toBeLessThan(0.75);
    for (const [q, k] of [
      [quad, 1],
      [quadBig, 2],
    ] as const) {
      near(q.x, 0, 0.02);
      near(q.y, 0, 0.02);
      near(q.w, 0.2 * k, 0.02);
      near(q.h, 0.2 * k, 0.02);
    }
    for (const [r, k] of [
      [strip, 1],
      [stripBig, 2],
    ] as const) {
      near(r.x, 0, 0.05);
      near(r.y, 0, 0.02);
      near(r.w, 0.3 * k, 0.03 * k);
      near(r.h, 0.06 * k, 0.015);
    }
    expect(await app.hook.diagnostics()).toEqual([]);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
