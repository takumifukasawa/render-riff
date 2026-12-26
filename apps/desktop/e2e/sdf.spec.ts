// T416 (decision 0011 #19 + the 4c log: object-space SDF objects writing the G-buffer + depth with
// a real-depth early-out), acceptance A5: "SDF sphere is hidden by nearer real depth and hides the
// wall behind, like the stage-3 occlusion test".
//
// A5: the synthetic demo clip (the stage-3 occlusion test's clip) paused at t = 5 s, where the hand
// is 0.45 m in front of the camera on its axis. An SDF sphere (the default `sphere.glsl` map,
// world radius 0.2 m) sits 1.2 m ahead, 0.15 m off axis, so the hand covers part of it and the
// desk / wall (real depth, 1.5 m and more) is behind the rest. Per pixel, in ONE frame: `sdf.depth`
// (the real depth the SDF pass copied before drawing: capture + meshes) and `depth` after it. GPU
// mask = the SDF wrote a nearer depth. CPU mask = the analytic ray / sphere hit through the game
// camera's inverse viewProj, nearer than the real depth there. IoU with the 2 px band along the CPU
// mask's edges excluded (render-graph shadowMaskIoU). Both parts must be large: hidden pixels
// (sphere behind real depth: the hand) and shown pixels in front of a real surface (the wall
// hidden). The early-out off gives the same depth mask (it only skips work), and its GPU cost is
// measured against early-out on with a heavy map behind the wall.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { localMatrix, rotationFromZ } from '@render-riff/scene';
import { octDecode } from '@render-riff/gpu-pass';
import {
  invertMat4,
  shadowedByBoxes,
  shadowMaskIoU,
  transformPoint4,
} from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import type { ReadResult } from '../src/renderer/src/host/graph-test-hook';
import {
  DEMO_DEFAULTS,
  demoHand,
  generateDemoClip,
} from '../../../packages/frame-format/tools/demo-clip';
import { expect, launchApp, test } from './fixtures';
import { activateTab, addIphone, dockTab, toLayout } from './ui';
import { seedSketchRoot } from './sketch-root';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleSpecOf,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];
type Region = { x: number; y: number; width: number; height: number };

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

const sdfEntity = (id: string, t: Vec3, scale: number, map = 'sphere.glsl'): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [scale, scale, scale] },
    role: 'sdf',
    data: { map, size: [0.5, 0.5, 0.5], color: [0.9, 0.5, 0.2] },
    components: [],
  });

/** Nearest t >= 0 where `o + d t` (d unit) meets the sphere, or null. */
function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): number | null {
  const oc = add(o, c, -1);
  const b = dot(oc, d);
  const q = dot(oc, oc) - r * r;
  const disc = b * b - q;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t0 = -b - s;
  const t1 = -b + s;
  return t0 >= 0 ? t0 : t1 >= 0 ? t1 : null;
}

/** Pixel region (render target px) around the projection of a sphere, padded. */
async function sphereRegion(
  page: Page,
  c: Vec3,
  r: number,
  size: { width: number; height: number },
  pad: number,
): Promise<Region> {
  const pts: Vec3[] = [];
  for (const dx of [-1, 1])
    for (const dy of [-1, 1]) for (const dz of [-1, 1]) pts.push(add(c, [dx * r, dy * r, dz * r]));
  const uv = await page.evaluate(
    (p) => p.map((w) => window.__renderRiffStage3!.project(w, 'game')!),
    pts,
  );
  const x0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.u)) * size.width) - pad);
  const y0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.v)) * size.height) - pad);
  const x1 = Math.min(size.width, Math.ceil(Math.max(...uv.map((p) => p.u)) * size.width) + pad);
  const y1 = Math.min(size.height, Math.ceil(Math.max(...uv.map((p) => p.v)) * size.height) + pad);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const readGameSize = (page: Page) =>
  page.evaluate(
    () =>
      window.__renderRiffTest!.graph.json()?.views.find((v) => v.name === 'game')?.renderSize ??
      null,
  );

/** The game view's render size; waits until the graph has the view (under load it can lag). */
const gameSize = async (page: Page) => {
  await expect.poll(() => readGameSize(page), { timeout: 30_000 }).not.toBeNull();
  return (await readGameSize(page))!;
};

/** Two resources of the game view read back from the same frame. */
const readPair = (page: Page, a: string, b: string, region: Region) =>
  page.evaluate(
    ([x, y, r]) =>
      Promise.all([
        window.__renderRiffTest!.graph.read('game', x, r),
        window.__renderRiffTest!.graph.read('game', y, r),
      ]),
    [a, b, region] as const,
  ) as Promise<[ReadResult, ReadResult]>;

test.describe.configure({ mode: 'serial' });

test('T416 A5: an SDF sphere is hidden by nearer real depth and hides the wall behind (CPU mask IoU), early-out off draws the same, early-out gain', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sdf-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(join(userData, 'recordings', 'demo.rrclip'), await generateDemoClip());
  const app = await launchApp({ userData });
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
    // graph.json() describes the LAST frame's views, and the stage-3 hook is installed before the
    // first stage-3 frame: under load the first poll still sees the stage-1 graph (no game view)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views
            .find((v) => v.name === 'game')
            ?.passes.indexOf('sdf-objects') ?? -1,
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(0);
    await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('720p'));
    await expect.poll(async () => (await gameSize(page)).height).toBe(720);

    // S401: the default scene has no iPhone: add it, live on the phone (the real depth to test)
    await addIphone(editor, page, { live: true });
    // the clip, paused at t = 5 s (the hand 0.45 m ahead on the axis)
    const T = 5;
    const index = Math.round(T * DEMO_DEFAULTS.fps);
    const pb = await page.evaluate(() =>
      window.api!.capture.play({ file: 'demo.rrclip', loop: true }),
    );
    expect(pb.active).toBe(true);
    const lastFrameId = () =>
      page.evaluate(() => window.__renderRiffStage3!.state().lastFrameId ?? 0);
    await expect.poll(lastFrameId, { timeout: 30_000 }).toBeGreaterThan(5);
    await page.evaluate(() => window.api!.capture.pausePlayback(true));
    await page.evaluate((i) => window.api!.capture.seekPlayback(i), index);
    await expect.poll(lastFrameId, { timeout: 15_000 }).toBe(index + 1);
    const hand = demoHand(T)!;
    expect(hand.distance).toBeLessThan(0.5);

    // the sphere: 1.2 m ahead of the (paused) game camera, 0.15 m off axis, radius 0.2 m
    await page.waitForTimeout(300);
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];
    const back: Vec3 = norm([c2w[8]!, c2w[9]!, c2w[10]!]);
    const side: Vec3 = norm([c2w[0]!, c2w[1]!, c2w[2]!]);
    const R = 0.2;
    const centre = add(add(eye, back, -1.2), side, 0.15);
    await apply(editor, [
      { op: 'add', entities: [sdfEntity('a5-sphere', centre, R / 0.5)] },
      { op: 'set', id: 'grid', path: rolePathOf('grid', 'enabled'), value: false },
    ]);
    // the map file is loaded + compiled on the output side (sketches/sdf/sphere.glsl, default)
    const sdf = () => page.evaluate(() => window.__renderRiffStage3!.sdf());
    await expect.poll(async () => (await sdf()).drawn, { timeout: 30_000 }).toBe(1);
    expect((await sdf()).maps).toEqual(['sphere.glsl']);
    expect((await sdf()).textured).toBe(0); // M4X: no images, no bind group more
    await page.waitForTimeout(300);

    const size = await gameSize(page);
    const region = await sphereRegion(page, centre, R, size, 12);
    console.log(`[t416] render ${size.width}x${size.height}, region ${JSON.stringify(region)}`);
    expect(region.width * region.height).toBeGreaterThan(1000);
    expect(region.width * region.height).toBeLessThan(300_000);
    const viewProj = (await page.evaluate(() => window.__renderRiffStage3!.gameViewProj()))!;
    const inv = invertMat4(viewProj);

    const masks = (before: ReadResult, after: ReadResult) => {
      const W = region.width;
      const H = region.height;
      const gpu = new Uint8Array(W * H);
      const cpu = new Uint8Array(W * H);
      let hidden = 0; // sphere behind the real depth (the hand)
      let overReal = 0; // sphere in front of a real surface (the wall / desk hidden)
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const b = before.data[i * before.channels]!;
          const a = after.data[i * after.channels]!;
          gpu[i] = a < b - 1e-6 ? 1 : 0;
          const ndcX = ((region.x + x + 0.5) / size.width) * 2 - 1;
          const ndcY = 1 - ((region.y + y + 0.5) / size.height) * 2;
          const p0 = transformPoint4(inv, [ndcX, ndcY, 0]);
          const p1 = transformPoint4(inv, [ndcX, ndcY, 1]);
          const dir = norm(add(p1, p0, -1));
          const t = raySphere(p0, dir, centre, R);
          if (t === null) continue;
          const hit = add(p0, dir, t);
          const clip = transformPoint4(viewProj, hit); // xyz / w
          const zs = clip[2];
          if (zs < b) {
            cpu[i] = 1;
            if (b < 1) overReal++;
          } else hidden++;
        }
      return { gpu, cpu, hidden, overReal, W, H };
    };

    // --- early-out on (default) -------------------------------------------------------------------
    const [before, after] = await readPair(page, 'sdf.depth', 'depth', region);
    const on = masks(before, after);
    const r = shadowMaskIoU(on.gpu, on.cpu, on.W, on.H, 2);
    const cpuCount = on.cpu.reduce((s, v) => s + v, 0);
    const gpuCount = on.gpu.reduce((s, v) => s + v, 0);
    console.log(
      `[t416] A5 IoU ${r.iou.toFixed(4)} (compared ${r.compared}, intersection ${r.intersection}, union ${r.union}; gpu ${gpuCount} px, cpu ${cpuCount} px, hidden by real depth ${on.hidden} px, in front of real depth ${on.overReal} px)`,
    );
    expect(on.hidden).toBeGreaterThan(200);
    expect(on.overReal).toBeGreaterThan(200);
    expect(r.iou).toBeGreaterThanOrEqual(0.9);
    // the shown sphere pixels are lit G-buffer pixels (shading id 1)
    const albedo = await page.evaluate(
      (rg) => window.__renderRiffTest!.graph.read('game', 'gbuffer.albedo', rg),
      region,
    );
    let lit = 0;
    for (let i = 0; i < on.W * on.H; i++)
      if (on.cpu[i] && Math.round(albedo.data[i * albedo.channels + 3]! * 255) === 1) lit++;
    expect(lit / cpuCount).toBeGreaterThan(0.95);

    // --- early-out off: the same depth (the march is only cut short, never different) ----------
    await page.evaluate(() => window.__renderRiffStage3!.setSdf({ earlyOut: false }));
    const copies = (await sdf()).copies;
    await page.waitForTimeout(300);
    expect((await sdf()).copies).toBe(copies); // no depth copy without the early-out
    const offAfter = await page.evaluate(
      (rg) => window.__renderRiffTest!.graph.read('game', 'depth', rg),
      region,
    );
    const off = masks(before, offAfter);
    const rOff = shadowMaskIoU(off.gpu, on.cpu, on.W, on.H, 2);
    console.log(`[t416] A5 early-out off IoU ${rOff.iou.toFixed(4)}`);
    expect(rOff.iou).toBeGreaterThanOrEqual(0.9);
    await page.evaluate(() => window.__renderRiffStage3!.setSdf({ earlyOut: true }));

    // --- early-out gain: a heavy map in a large box behind the wall ------------------------------
    // (the wall hides the whole object: with the early-out every pixel is discarded before the
    // march; without it every pixel marches up to maxSteps through an expensive map)
    // a small core in a big box, steps capped at 0.02 (object units): a ray through the box takes
    // ~50 steps of a map with a little trigonometry
    const heavy = `float map(vec3 p) {
    float d = min(length(p) - 0.1, 0.02);
    for (int i = 1; i < 5; i++) d += 0.0001 * sin(p.x * float(i) + time) * cos(p.y * float(i));
    return d;
}
`;
    // 8 m ahead, half extents 4 m: the box starts 4 m away, behind the wall (about 3.4 m)
    const far = add(eye, back, -8);
    await apply(editor, [
      { op: 'remove', id: 'a5-sphere' },
      { op: 'add', entities: [sdfEntity('heavy', far, 8, 'heavy.glsl')] },
    ]);
    await expect
      .poll(async () =>
        (await editor.evaluate(() => window.__renderRiffTest!.functions!.list())).some(
          (f) => f.id === 'sdf.heavy',
        ),
      )
      .toBe(true);
    const ap = await editor.evaluate(
      (t) => window.__renderRiffTest!.functions!.apply('sdf.heavy', t),
      heavy,
    );
    expect(ap.status).toBe('applied');
    await page.evaluate(() =>
      window.__renderRiffStage3!.setSdf({ maxSteps: 512, epsilon: 0.00001 }),
    );
    await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('1080p'));
    await expect.poll(async () => (await gameSize(page)).height).toBe(1080);
    await expect.poll(async () => (await sdf()).drawn).toBe(1);
    const median = (a: number[]) => {
      const s = [...a].sort((x, y) => x - y);
      return s.length ? s[Math.floor(s.length / 2)]! : null;
    };
    const spanMs = async (earlyOut: boolean) => {
      await page.evaluate((e) => window.__renderRiffStage3!.setSdf({ earlyOut: e }), earlyOut);
      await page.waitForTimeout(500);
      await page.evaluate(() => window.__renderRiffStage3!.frameTimes(true));
      // the per-pass GPU time is one frame's resolved stamps: sample it across the window and take
      // the median (a single sample under GPU load can be several times the typical value)
      const passSamples: number[] = [];
      for (let k = 0; k < 10; k++) {
        await page.waitForTimeout(200);
        const t = await page.evaluate(() => window.__renderRiffTest!.graph.timings());
        const ms = t?.passes['game/sdf-objects']?.gpuMs;
        if (typeof ms === 'number') passSamples.push(ms);
      }
      const spans = await page.evaluate(() => window.__renderRiffStage3!.frameTimes(true));
      const pass = median(passSamples);
      const m = median(spans);
      return {
        frameSpanMedian: m === null ? null : Number(m.toFixed(2)),
        frames: spans.length,
        passGpuMs: pass === null ? null : Number(pass.toFixed(3)),
      };
    };
    const g = [];
    for (let k = 0; k < 2; k++) g.push({ on: await spanMs(true), off: await spanMs(false) });
    console.log(`[t416] early-out gain (1080p, heavy map behind the wall): ${JSON.stringify(g)}`);
    // R414 (review 4b L7): a regression guard (a broken early-out still passes the IoU checks,
    // the picture is identical by design). Measured (T416 / F403, median of 10 per-pass samples):
    // on 0.03-0.07 ms, off 2.6-4.5 ms, i.e. >= ~37x. The bound is 5x, so load that inflates the
    // on-pass several times still passes; one of the two rounds has to show it (a round disturbed
    // by another GPU user is tolerated). An early-out that does nothing reads ~1x.
    for (const r of g) {
      expect(r.on.passGpuMs, 'per-pass GPU time (early-out on)').not.toBeNull();
      expect(r.off.passGpuMs, 'per-pass GPU time (early-out off)').not.toBeNull();
    }
    const gain = Math.max(...g.map((r) => r.off.passGpuMs! / Math.max(r.on.passGpuMs!, 0.001)));
    expect(gain, `early-out gain off / on (rounds ${JSON.stringify(g)})`).toBeGreaterThanOrEqual(5);
    await page.evaluate(() =>
      window.__renderRiffStage3!.setSdf({ earlyOut: true, maxSteps: 96, epsilon: 0.0005 }),
    );
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

const BOX_MAP = `float map(vec3 p) {
    vec3 q = abs(p) - vec3(0.45);
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
`;
const BROKEN_MAP = `float map(vec3 p) {
    float r = 0.5;
    return length(p) - undefinedRadius;
}
`;

test('T416: the SDF casts into the shadow map (CPU mask IoU), map(p) apply + a failing edit keeps the last good (also after a restart), a broken file is isolated, Add > SDF Object + inspector', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sdf-'));
  const sketches = seedSketchRoot(join(userData, 'sketches'));
  let app = await launchApp({ userData, sketchRoot: sketches });
  try {
    const { editor, page, sketchRoot } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('720p'));
    await expect.poll(async () => (await gameSize(page)).height).toBe(720);
    const sdf = () => page.evaluate(() => window.__renderRiffStage3!.sdf());
    const shadow = () => page.evaluate(() => window.__renderRiffStage3!.shadow());

    // --- the scene: an SDF sphere floating over a ground slab, sun from above-right ------------
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const eye: Vec3 = [c2w[12]!, c2w[13]!, c2w[14]!];
    const back: Vec3 = [c2w[8]!, c2w[9]!, c2w[10]!];
    const right: Vec3 = [c2w[0]!, c2w[1]!, c2w[2]!];
    const fwd = norm([-back[0], 0, -back[2]]);
    const centre = add(eye, back, -3);
    const R = 0.3; // world radius: scale 0.6 x the default map's 0.5
    const GAP = 0.45;
    const groundTop = centre[1] - R - GAP;
    const ground: Entity = testEntity({
      id: 'ground',
      name: 'ground',
      parent: null,
      transform: { t: [centre[0], groundTop - 0.05, centre[2]], r: rot(), s: [8, 0.1, 8] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.7, 0.7, 0.7] },
      components: [],
    });
    const toLight = norm(add(add([0, 1, 0], [-fwd[0], 0, -fwd[2]], 0.2), right, 0.8));
    await apply(editor, [
      { op: 'add', entities: [ground, sdfEntity('ball', centre, R / 0.5)] },
      { op: 'set', id: 'grid', path: rolePathOf('grid', 'enabled'), value: false },
      { op: 'set', id: 'sun', path: ['transform', 'r'], value: rotationFromZ(toLight) },
    ]);
    await expect.poll(async () => (await sdf()).drawn, { timeout: 30_000 }).toBe(1);
    await page.evaluate(() => window.__renderRiffStage3!.setLighting({ ambient: 0 }));
    // the shadow fit covers the bounded casters: meshes + SDF proxy boxes
    await expect.poll(async () => (await shadow()).fit?.source).toBe('casters');
    await expect.poll(async () => (await sdf()).shadowDraws).toBeGreaterThan(0);
    const settle = () => page.waitForTimeout(400);
    await settle();

    const size = await gameSize(page);
    const foot: Vec3[] = [];
    for (const dx of [-1, 1])
      for (const dy of [-1, 1])
        for (const dz of [-1, 1]) {
          const p = add(centre, [dx * R, dy * R, dz * R]);
          const t = (p[1] - groundTop) / toLight[1];
          foot.push(add(p, toLight, -t), p);
        }
    const uv = await page.evaluate(
      (pts) => pts.map((w) => window.__renderRiffStage3!.project(w, 'game')!),
      foot,
    );
    const pad = 24;
    const x0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.u)) * size.width) - pad);
    const y0 = Math.max(0, Math.floor(Math.min(...uv.map((p) => p.v)) * size.height) - pad);
    const x1 = Math.min(size.width, Math.ceil(Math.max(...uv.map((p) => p.u)) * size.width) + pad);
    const y1 = Math.min(
      size.height,
      Math.ceil(Math.max(...uv.map((p) => p.v)) * size.height) + pad,
    );
    const region = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const read = (name: string): Promise<ReadResult> =>
      page.evaluate(([n, r]) => window.__renderRiffTest!.graph.read('game', n, r), [
        name,
        region,
      ] as const);
    const W = region.width;
    const H = region.height;
    const n = W * H;
    const lum = (r: ReadResult, i: number) =>
      0.2126 * r.data[i * r.channels]! +
      0.7152 * r.data[i * r.channels + 1]! +
      0.0722 * r.data[i * r.channels + 2]!;

    const lit = await read('scene');
    const depth = await read('depth');
    const normal = await read('gbuffer.normal');
    const viewProj = (await page.evaluate(() => window.__renderRiffStage3!.gameViewProj()))!;
    await page.evaluate(() => window.__renderRiffStage3!.setShadow({ enabled: false }));
    await expect.poll(async () => (await shadow()).active).toBe(false);
    await settle();
    const unshadowed = await read('scene');
    await page.evaluate(() => window.__renderRiffStage3!.setShadow({ enabled: true }));
    await expect.poll(async () => (await shadow()).active).toBe(true);

    const inv = invertMat4(viewProj);
    const groundBox = localMatrix(ground.transform);
    const valid = new Uint8Array(n);
    const gpu = new Uint8Array(n);
    const cpu = new Uint8Array(n);
    const maskAgainst = (a: ReadResult, b: ReadResult, out: Uint8Array) => {
      let count = 0;
      for (let i = 0; i < n; i++) {
        const lb = lum(b, i);
        out[i] = valid[i] && lb > 1e-4 && lum(a, i) / lb < 0.5 ? 1 : 0;
        count += out[i]!;
      }
      return count;
    };
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const d = depth.data[i * depth.channels]!;
        if (!(d < 1)) continue;
        valid[i] = 1;
        const ndcX = ((x0 + x + 0.5) / size.width) * 2 - 1;
        const ndcY = 1 - ((y0 + y + 0.5) / size.height) * 2;
        const world = transformPoint4(inv, [ndcX, ndcY, d]);
        const nrm = octDecode([
          normal.data[i * normal.channels]!,
          normal.data[i * normal.channels + 1]!,
        ]) as unknown as Vec3;
        if (dot(nrm, toLight) <= 0.02) continue;
        const o = add(world, nrm, 1e-3);
        cpu[i] =
          raySphere(o, toLight, centre, R) !== null ||
          shadowedByBoxes(world, nrm, toLight, [groundBox])
            ? 1
            : 0;
      }
    const gpuCount = maskAgainst(lit, unshadowed, gpu);
    const cpuCount = cpu.reduce((a, b) => a + b, 0);
    const r = shadowMaskIoU(gpu, cpu, W, H, 2, valid);
    console.log(
      `[t416] SDF shadow IoU ${r.iou.toFixed(4)} (compared ${r.compared}, intersection ${r.intersection}, union ${r.union}; gpu ${gpuCount} px, cpu ${cpuCount} px)`,
    );
    expect(cpuCount).toBeGreaterThan(300);
    expect(r.iou).toBeGreaterThanOrEqual(0.9);
    // sdf.castShadows off: the ground under the ball is lit again
    await page.evaluate(() => window.__renderRiffStage3!.setSdf({ castShadows: false }));
    await settle();
    const noCast = new Uint8Array(n);
    const noCastCount = maskAgainst(await read('scene'), unshadowed, noCast);
    console.log(`[t416] sdf.castShadows off: ${noCastCount} shadowed px`);
    expect(noCastCount).toBeLessThan(0.02 * cpuCount);
    await page.evaluate(() => window.__renderRiffStage3!.setSdf({ castShadows: true }));

    // --- map(p) live edit: apply, failing edit keeps the last good, a broken file is isolated ---
    const fns = () => editor.evaluate(() => window.__renderRiffTest!.functions!.list());
    expect((await fns()).find((f) => f.id === 'sdf.sphere')).toMatchObject({
      sketch: 'sdf',
      file: 'sphere.glsl',
    });
    const ballRegion = await sphereRegion(page, centre, R, size, 6);
    // SDF pixels: lit, with the SDF's orange albedo (the ground is grey); albedo is read back as
    // the stored sRGB bytes
    const litCount = async () => {
      await settle();
      const a = await page.evaluate(
        (rg) => window.__renderRiffTest!.graph.read('game', 'gbuffer.albedo', rg),
        ballRegion,
      );
      let c = 0;
      for (let i = 0; i < a.width * a.height; i++) {
        const k = i * a.channels;
        if (Math.round(a.data[k + 3]! * 255) === 1 && a.data[k]! - a.data[k + 2]! > 0.3) c++;
      }
      return c;
    };
    const sphereCount = await litCount();
    const fnApply = (id: string, text: string) =>
      editor.evaluate(([i, t]) => window.__renderRiffTest!.functions!.apply(i, t), [
        id,
        text,
      ] as const);
    expect((await fnApply('sdf.sphere', BOX_MAP)).status).toBe('applied');
    const boxCount = await litCount();
    console.log(`[t416] map edit: sphere ${sphereCount} px -> box ${boxCount} px`);
    expect(boxCount).toBeGreaterThan(sphereCount * 1.15);
    const bad = await fnApply('sdf.sphere', BROKEN_MAP);
    expect(bad.status).toBe('compile-failed');
    const d0 = (
      await editor.evaluate(() => window.__renderRiffTest!.functions!.diagnostics('sdf.sphere'))
    )[0];
    console.log(`[t416] failing map diagnostic ${JSON.stringify(d0)}`);
    expect(d0?.path ?? '').toMatch(/sdf\/sphere\.glsl$/);
    expect(BROKEN_MAP.slice(d0!.range!.from, d0!.range!.to)).toBe('undefinedRadius');
    expect(Math.abs((await litCount()) - boxCount)).toBeLessThan(0.02 * boxCount); // last good
    // a second object on a file that never compiled: not drawn, the first one keeps drawing
    mkdirSync(join(sketchRoot, 'sdf'), { recursive: true });
    writeFileSync(join(sketchRoot, 'sdf', 'broken.glsl'), BROKEN_MAP);
    await apply(editor, [
      { op: 'add', entities: [sdfEntity('iso', add(centre, right, 1.2), R / 0.5, 'broken.glsl')] },
    ]);
    await expect
      .poll(
        async () =>
          (
            await editor.evaluate(() =>
              window.__renderRiffTest!.functions!.diagnostics('sdf.broken'),
            )
          ).length,
      )
      .toBeGreaterThan(0);
    await expect.poll(async () => (await sdf()).skipped).toBe(1);
    expect((await sdf()).drawn).toBe(1);
    // panic bypass skips user code: no SDF object
    // (the graph skips the pass: its frame stops advancing, no orange pixel is left)
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('bypass'));
    await expect.poll(litCount).toBe(0);
    const f0 = (await sdf()).frame;
    await page.waitForTimeout(300);
    expect((await sdf()).frame).toBe(f0);
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('off'));
    await expect.poll(async () => (await sdf()).frame).toBeGreaterThan(f0);
    await expect.poll(litCount).toBeGreaterThan(0.9 * boxCount);

    // --- Hierarchy Add > SDF Object, the inspector's SDF Object section ---------------------------
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    const before = (await state(editor))!.scene.entities.length;
    await editor.getByTestId('hierarchy-add').click();
    await editor.getByTestId('hierarchy-add-sdf').click();
    await expect.poll(async () => (await state(editor))!.scene.entities.length).toBe(before + 1);
    const added = (await state(editor))!.scene.entities.at(-1)!;
    expect(added.name).toBe('SDF Object');
    expect(roleSpecOf(added)).toMatchObject(
      roleSpec('sdf', undefined, { map: 'sphere.glsl', size: [0.5, 0.5, 0.5] }),
    );
    await expect(editor.getByTestId('inspector-section-entity-a-sdf')).toBeVisible();
    const mapField = editor.getByTestId('inspector-sdf-map');
    await expect(mapField).toHaveValue('sphere.glsl');
    await mapField.fill('ring.glsl');
    await mapField.press('Enter');
    await expect
      .poll(
        async () =>
          roleDataOf((await state(page))?.scene.entities.find((e) => e.id === added.id))['map'],
      )
      .toBe('ring.glsl');
    // the new file is created from the default sphere on the output side and compiled
    await expect.poll(() => existsSync(join(sketchRoot, 'sdf', 'ring.glsl'))).toBe(true);
    await expect.poll(async () => (await sdf()).maps.includes('ring.glsl')).toBe(true);
    // an invalid name is refused (the field reverts)
    await mapField.fill('../escape.glsl');
    await mapField.press('Enter');
    await expect(mapField).toHaveValue('ring.glsl');
    // Edit shows the file's function in the code editor; R412: the Code tab comes to the front
    // (it shares the centre group with the Scene view, which is in front here)
    await activateTab(editor, 'Scene view');
    await editor.getByTestId('inspector-sdf-edit').click();
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.functions!.active()))
      .toBe('sdf.ring');
    await expect(dockTab(editor, 'Code')).toHaveClass(/dv-active-tab/);
    await expect(editor.locator('.cm-content')).toBeVisible();
    await toLayout(editor, 'show');

    // --- restart: the last good map(p) (the box, not the sphere on disk) is restored ------------
    await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    await app.close();
    app = await launchApp({ userData, sketchRoot: sketches });
    const p2 = app.hook.page;
    await p2.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    // R413 (review 4b F1): the stage-3 view was open at quit: the restart reopens it by itself
    await p2.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect.poll(async () => (await gameSize(p2)).height, { timeout: 30_000 }).toBe(720);
    await expect
      .poll(async () => (await p2.evaluate(() => window.__renderRiffStage3!.sdf())).drawn, {
        timeout: 30_000,
      })
      .toBe(2); // the ball (box) + the Add menu's object (ring.glsl); broken.glsl still skipped
    await p2.waitForTimeout(600);
    const a = await p2.evaluate(
      (rg) => window.__renderRiffTest!.graph.read('game', 'gbuffer.albedo', rg),
      ballRegion,
    );
    let restoredCount = 0;
    for (let i = 0; i < a.width * a.height; i++) {
      const k = i * a.channels;
      if (Math.round(a.data[k + 3]! * 255) === 1 && a.data[k]! - a.data[k + 2]! > 0.3)
        restoredCount++;
    }
    console.log(
      `[t416] after restart: ${restoredCount} px (box ${boxCount}, sphere ${sphereCount})`,
    );
    expect(Math.abs(restoredCount - boxCount)).toBeLessThan(0.05 * boxCount);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
