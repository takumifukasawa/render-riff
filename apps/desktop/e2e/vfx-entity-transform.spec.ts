// VI3: a particles entity's world matrix moves its VFX lane when it is drawn. One small red cloud
// (a copy of freeParticles: spawns without a capture) is drawn where the entity is, follows its
// parent and shrinks with its scale; the lane is never rebuilt or replaced by a move.
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng, type DecodedPng } from './png-probe';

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
