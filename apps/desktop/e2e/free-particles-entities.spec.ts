// FU3: every `free-particles` entity is a stage-3 VFX lane of its own: two entities with their own
// Transform, Throttle, seed and look draw as two clouds, an `acceleration()` apply reaches both
// running lanes and reads `midi[]` there, `vfx.free-particles.*` moves the FIRST entity's params
// (one value, listed once), and the scene's values survive a restart of the app and a lost GPU
// device. VX1c: so do a second module file and an expression that reads a `Value` in the effect
// itself, next to the applied `acceleration()`.
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/live/test-hooks';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp, type ApiClient } from './api-client';
import { expect, lastGoodFileOf, test } from './fixtures';
import { decodePng } from './png-probe';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openMidi, toLayout } from './ui';

const CAPACITY = 1_000_000;
/** The default scene's entity (the first), and the one this test adds. */
const FIRST = 'particles';
const SECOND = 'e-dust';
const FREE_FN = 'free-particles.acceleration';
const OLD_THROTTLE = 'vfx.free-particles.throttle';

/**
 * Damped to rest; the first MIDI slot at more than half pushes up (terminal speed 1). A step without
 * the real `resolution` throws the particles far out of the picture, for good.
 */
const MIDI_PUSH = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
  float push = midi[0] > 0.6 ? 4.0 : 0.0;
  if (resolution.x < 2.0) push = 1.0e5;
  return vec3(0.0, push, 0.0) - velocity * 4.0;
}
`;

/** VX1c: a second module file of the effect: it writes its param into every particle's lifetime. */
const MARK = `/* rr-module
{
  "doc": "e2e: a mark in the lifetime (the free particles never die and are not drawn by it).",
  "reads": ["particle.velocity"],
  "writes": ["particle.velocity"],
  "params": {"mark": {"type": "float", "default": 1, "doc": "The mark (s)."}}
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float mark) {
    particle.velocity.w = mark;
}
`;
/** ... with a `Value` that its param's expression reads: the mark is 6. */
const MARK_OPS = [
  { op: 'insert', path: ['update'], value: { id: 'gain', module: 'Value', params: { value: 2 } } },
  {
    op: 'insert',
    path: ['update'],
    value: { id: 'mark', module: 'mark.glsl', params: { mark: { expr: 'local.gain * 3.0' } } },
  },
];

const waitStage3 = (page: Page) =>
  page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, { timeout: 30_000 });

/** The free lanes: [id, Throttle, drawn, error], once every one of them is full. */
const freeLanes = (page: Page) =>
  page.evaluate(() =>
    (window.__renderRiffVfx?.stats() ?? [])
      .filter((s) => s.effect === 'freeParticles')
      .map((s) => [s.id, Math.round(s.throttle * 100) / 100, s.alive, s.drawn, s.error]),
  );
const laneRow = (id: string, throttle: number) => [
  id,
  throttle,
  CAPACITY,
  Math.round(CAPACITY * throttle ** 2),
  null,
];

/** Mean speed and mean velocity.y of a lane's particles. */
const motion = (page: Page, id: string) =>
  page.evaluate(async (lane) => {
    const p = (await window.__renderRiffVfx!.sampleParticles(lane, 500))?.particles ?? [];
    if (p.length === 0) return null;
    const mean = (f: (v: number[]) => number) =>
      p.reduce((s, x) => s + f(x.velocity), 0) / p.length;
    return { speed: mean((v) => Math.hypot(...v)), vy: mean((v) => v[1]!) };
  }, id);
/** Both lanes at rest (0) or both going up at speed 1. */
const bothMove = (page: Page, want: 0 | 1) => async () => {
  const m = [await motion(page, FIRST), await motion(page, SECOND)];
  return m.map((x) => !!x && Math.abs(x.speed - want) < 0.05 && Math.abs(x.vy - want) < 0.05);
};

/** The lifetimes in both lanes (VX1c: the mark). */
const marks = async (page: Page) =>
  page.evaluate(
    async (ids) => {
      const seen = new Set<number>();
      for (const id of ids)
        for (const p of (await window.__renderRiffVfx!.sampleParticles(id, 200))?.particles ?? [])
          seen.add(p.lifetime);
      return [...seen];
    },
    [FIRST, SECOND],
  );

async function shot(client: ApiClient, name: string, env: string, afterSeq?: number) {
  const r = await client.result<CaptureResult>('capture', {
    target: 'game',
    ...(afterSeq === undefined ? {} : { afterSeq }),
  });
  copyFileSync(r.path, test.info().outputPath(`${name}.png`));
  if (process.env[env]) copyFileSync(r.path, process.env[env]);
  return decodePng(r.path);
}

/** Lit pixels of the left / right half, by colour: the shipped blue look, and pure red. */
function halves(img: ReturnType<typeof decodePng>) {
  const n = { blueLeft: 0, blueRight: 0, redLeft: 0, redRight: 0 };
  for (let i = 0; i < img.rgba.length; i += 4) {
    const [r, g, b] = [img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!];
    const left = (i / 4) % img.width < img.width / 2;
    if (b > r + 30) n[left ? 'blueLeft' : 'blueRight']++;
    if (r > 100 && g < 60 && b < 60) n[left ? 'redLeft' : 'redRight']++;
  }
  return n;
}
function expectTwoClouds(img: ReturnType<typeof decodePng>, name: string) {
  const n = halves(img);
  const seen = `${name} ${JSON.stringify(n)}`;
  console.log(`[fu3] ${seen}`);
  expect(n.blueLeft, seen).toBeGreaterThan(200);
  expect(n.redRight, seen).toBeGreaterThan(200);
  expect(n.blueRight, seen).toBeLessThan(n.blueLeft / 20);
  expect(n.redLeft, seen).toBeLessThan(n.redRight / 20);
}

test('two free-particles entities: two clouds, one apply for both, midi[] in the lanes, the old ids = the first; after a restart too', async () => {
  test.setTimeout(360_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-fu3-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-fu3-sk-')));
  const values = async (client: ApiClient) => {
    const list = (await client.result<ParamsListResult>('params.list', {})).params;
    const free = list.filter((p) => p.id.startsWith('vfx.free-particles.')).map((p) => p.id);
    // listed once, under the entity's own id
    expect(free.sort()).toEqual(
      ['anchor', 'scale', 'x', 'y', 'z'].map((k) => `vfx.free-particles.world.${k}`),
    );
    const at = (id: string) => list.find((p) => p.id === id)?.value;
    return [at(`vfx.${FIRST}.throttle`), at(`vfx.${SECOND}.throttle`)];
  };
  try {
    const first = await launchApiApp({ userData, sketchRoot });
    try {
      const { client } = first;
      const { hook } = first.app;
      const { editor, page } = hook;
      await toLayout(editor, 'production');
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await waitStage3(page);
      // off by default (as before: Throttle 0); the old id moves the entity's own param
      await expect
        .poll(async () => (await freeLanes(page)).map((l) => l.slice(0, 2)), { timeout: 30_000 })
        .toEqual([[FIRST, 0]]);
      await client.result('params.set', { id: OLD_THROTTLE, value: 1 });
      await expect.poll(() => freeLanes(page), { timeout: 30_000 }).toEqual([laneRow(FIRST, 1)]);
      expect(await values(client)).toEqual([1, undefined]);
      // ... and its look: the OutputFreePoint entry's param of the same lane
      const opacity = async (c: ApiClient) =>
        (
          await c.result<ParamsListResult>('params.list', { namespace: `vfx.${FIRST}` })
        ).params.find((p) => p.id === `vfx.${FIRST}.out.opacity`)?.value;
      await client.result('params.set', { id: 'vfx.free-particles.opacity', value: 0.3 });
      expect(await opacity(client)).toBeCloseTo(0.3);
      // the stage-1 Engine rests: no step of its own while this view is open
      const engine0 = await hook.particles(8);
      await hook.waitFrames(20);
      expect(await hook.particles(8)).toEqual(engine0);
      const alone = halves(await shot(client, 'default', 'RR_SHOT_DEFAULT'));
      // one large cloud. Its colour follows the speed (blue at rest, orange when fast), so the share of
      // blue depends on the moment (650 to 5300 px seen); blue + orange is 80,000 px and more
      const cloud = Object.values(alone).reduce((sum, n) => sum + n, 0);
      expect(cloud, JSON.stringify(alone)).toBeGreaterThan(20_000);

      // the scene: the first to the left, a red one with another seed and a quarter of the points
      const camera = () => page.evaluate(() => window.__renderRiffStage3!.gameCamera());
      const cam = (await camera())!;
      const anchor = await page.evaluate(() => window.__renderRiffStage3!.freeOffset());
      const s = 0.5;
      /** Transform that puts the cloud 3 m ahead, `x` metres to the right (entity x world.*). */
      const at = (x: number) => ({
        t: [0, 1, 2].map(
          (k) => cam[12 + k]! - 3 * cam[8 + k]! + x * cam[k]! - s * anchor[k as 0 | 1 | 2],
        ),
        r: [0, 0, 0],
        s: [s, s, s],
      });
      const dust = legacyVfxLaneEntity(SECOND, 'free-particles', 'Dust');
      Object.assign(dust.components[0]!.data, {
        throttle: 0.5,
        params: {
          spawn: { seed: 2 },
          out: { slowR: 0.5, slowG: 0, slowB: 0, fastR: 0.5, fastG: 0, fastB: 0 },
        },
      });
      const { t, s: scale } = at(-0.7);
      const { scene } = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
      const component = scene.entities
        .find((e) => e.id === FIRST)!
        .components.find((c) => c.type === 'particles')!.id;
      const placed = await client.result<SceneApplyResult>('scene.apply', {
        ops: [
          { op: 'set', id: FIRST, path: ['transform', 't'], value: t },
          { op: 'set', id: FIRST, path: ['transform', 's'], value: scale },
          { op: 'set', id: FIRST, path: ['components', component, 'data', 'throttle'], value: 0.8 },
          // dimmer: a million additive points in a small cloud would only be white
          {
            op: 'set',
            id: FIRST,
            path: ['components', component, 'data', 'params'],
            value: { out: { opacity: 0.04 } },
          },
          {
            op: 'add',
            entities: [
              { ...dust, transform: { ...dust.transform, ...at(0.7), r: dust.transform.r } },
            ],
          },
        ],
        label: 'two clouds',
      });
      const both = [laneRow(FIRST, 0.8), laneRow(SECOND, 0.5)];
      await expect.poll(() => freeLanes(page), { timeout: 60_000 }).toEqual(both);
      expect(await values(client)).toEqual([0.8, 0.5]);

      // one apply, both running lanes (their particles are kept): everything comes to rest
      expect(await bothMove(page, 0)()).toEqual([false, false]);
      const outcome = await editor.evaluate(
        ([id, text]) => window.__renderRiffTest!.functions!.apply(id!, text!),
        [FREE_FN, MIDI_PUSH] as const,
      );
      expect(outcome.status).toBe('applied');
      await expect.poll(bothMove(page, 0), { timeout: 30_000 }).toEqual([true, true]);
      expectTwoClouds(await shot(client, 'two', 'RR_SHOT', placed.seq), 'two');

      // midi[0] from the keyboard device: CC 16 at 127 = slot 1
      await activateTab(editor, 'Game view');
      const view = editor.getByTestId('game-view');
      await expect(view).toHaveAttribute('data-status', 'live', { timeout: 30_000 });
      await openMidi(editor);
      await editor.getByTestId('midi-keymap-toggle').click();
      await view.focus();
      await editor.keyboard.press('0');
      await expect.poll(bothMove(page, 1), { timeout: 30_000 }).toEqual([true, true]);
      await editor.keyboard.press('5'); // 56 / 127
      await expect.poll(bothMove(page, 0), { timeout: 30_000 }).toEqual([true, true]);

      // VX1c: a second module file and an expression, next to the applied acceleration: both lanes
      writeFileSync(join(sketchRoot, 'vfx', 'mark.glsl'), MARK);
      const effect = { name: 'freeParticles' };
      const marked = await client.result<VfxApplyApiResult>('vfx.apply', {
        ...effect,
        ops: MARK_OPS,
      });
      expect(marked, JSON.stringify(marked)).toMatchObject({ status: 'applied', errors: [] });
      await expect.poll(() => marks(page), { timeout: 30_000 }).toEqual([6]);
      expect(await bothMove(page, 0)()).toEqual([true, true]);
      // the function applied again keeps them; an expression that does not compile changes nothing
      const again = await editor.evaluate(
        ([id, text]) => window.__renderRiffTest!.functions!.apply(id!, text!),
        [FREE_FN, MIDI_PUSH] as const,
      );
      expect(again.status).toBe('applied');
      const bad = await client.result<VfxApplyApiResult>('vfx.apply', {
        ...effect,
        ops: [
          {
            op: 'set',
            path: ['update', 'mark', 'params', 'mark'],
            value: { expr: 'local.gain * nope' },
          },
        ],
      });
      expect(bad).toMatchObject({ status: 'failed', stage: 'validate' });
      await hook.waitFrames(5);
      expect(await marks(page)).toEqual([6]);

      expect(await hook.diagnostics()).toEqual([]);
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
      const file = lastGoodFileOf(userData, sketchRoot);
      const saved = () =>
        existsSync(file)
          ? (JSON.parse(readFileSync(file, 'utf8')) as { sources: Record<string, string> }).sources[
              FREE_FN
            ]
          : null;
      await expect.poll(saved, { timeout: 15_000 }).toBe(MIDI_PUSH);
    } finally {
      await first.app.close();
    }

    // no input: the view opens again, both entities as the scene has them (no old value wins)
    const again = await launchApiApp({ userData, sketchRoot });
    try {
      const { page } = again.app.hook;
      await waitStage3(page);
      await expect
        .poll(() => freeLanes(page), { timeout: 60_000 })
        .toEqual([laneRow(FIRST, 0.8), laneRow(SECOND, 0.5)]);
      expect(await values(again.client)).toEqual([0.8, 0.5]);
      // the applied function came back too, in both: at rest without MIDI
      await expect.poll(bothMove(page, 0), { timeout: 30_000 }).toEqual([true, true]);
      await expect.poll(() => marks(page), { timeout: 30_000 }).toEqual([6]); // from the file
      expectTwoClouds(await shot(again.client, 'again', 'RR_SHOT_AGAIN'), 'again');

      // FU4: a lost GPU device: the lanes are made again with the scene's Throttle and look
      const recovery = () =>
        page.evaluate(() => window.__renderRiffTest!.graph.failure.stats().recovery);
      const { count } = await recovery();
      await page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
      await expect.poll(async () => (await recovery()).count, { timeout: 15_000 }).toBe(count + 1);
      await expect
        .poll(() => freeLanes(page), { timeout: 60_000 })
        .toEqual([laneRow(FIRST, 0.8), laneRow(SECOND, 0.5)]);
      expect((await recovery()).state).toBe('ok');
      await expect.poll(() => marks(page), { timeout: 30_000 }).toEqual([6]);
      expect(await values(again.client)).toEqual([0.8, 0.5]);
      const { params } = await again.client.result<ParamsListResult>('params.list', {});
      const look = (id: string) => params.find((p) => p.id === id)?.value;
      expect(look(`vfx.${FIRST}.out.opacity`)).toBeCloseTo(0.04);
      expect([look(`vfx.${SECOND}.out.slowR`), look(`vfx.${SECOND}.out.slowG`)]).toEqual([0.5, 0]);
      expectTwoClouds(await shot(again.client, 'recovered', 'RR_SHOT_RECOVERED'), 'recovered');
      expect(await again.app.hook.diagnostics()).toEqual([]);

      // FR1: awake lanes go (another effect, switched off, removed) while a frame that recorded
      // their steps is being encoded: that frame's submit stays valid
      const { scene } = await again.client.result<SceneGetResult>('scene.get', {
        layer: 'authored',
      });
      const particles = (id: string) => [
        'components',
        scene.entities.find((e) => e.id === id)!.components.find((c) => c.type === 'particles')!.id,
        'data',
      ];
      const laneIds = async () => (await freeLanes(page)).map((l) => l[0]);
      const steps: [string, unknown, string[]][] = [
        [
          'off',
          { op: 'set', id: FIRST, path: [...particles(FIRST), 'enabled'], value: false },
          [SECOND],
        ],
        [
          'on',
          { op: 'set', id: FIRST, path: [...particles(FIRST), 'enabled'], value: true },
          [FIRST, SECOND],
        ],
        [
          'effect',
          { op: 'set', id: FIRST, path: [...particles(FIRST), 'lane'], value: 'trails' },
          [SECOND],
        ],
        ['removed', { op: 'remove', id: SECOND }, []],
      ];
      for (const [label, op, left] of steps) {
        await again.client.result<SceneApplyResult>('scene.apply', { ops: [op], label });
        await expect
          .poll(async () => (await laneIds()).sort(), { timeout: 30_000 })
          .toEqual([...left].sort());
        await again.app.hook.waitFrames(30); // every lane left is awake
      }
      expect(
        again.app.hook.consoleLog.filter((l) => l.includes('uncaptured WebGPU error')),
      ).toEqual([]);
    } finally {
      await again.app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
