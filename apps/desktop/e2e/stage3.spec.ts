// Stage-3 E2E (T311): the M1 / M2 / M3 demos on a LOOPING RECORDING, no live sender. The clip is the
// deterministic synthetic demo clip (packages/frame-format/tools/demo-clip.ts): a desk with a
// magenta marker, a standing person, a camera panning +-0.4 rad with a 10 s period, and a hand that
// comes toward the camera at t = 5 s. Ground truth (camera pose, hand, person) comes from the same
// helpers that generated the frames, so the app is checked against geometry. Frame id k + 1 is clip
// time k / 30 s (loops repeat the ids).
//
// Swapping in a real clip (T310): set RENDER_RIFF_DEMO_CLIP=/path/to/clip.rrclip. The geometric
// assertions only hold for the synthetic clip and are skipped for a real one (only the
// "lanes alive" / "live edit" checks run).
import { electronBgExecutable } from '../../../scripts/electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from '../../../scripts/e2e-launch.mjs';
import { checkMarker } from '../../../scripts/e2e-build-marker.mjs';
import {
  _electron as electron,
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import {
  DEMO_DEFAULTS,
  DEMO_MARKER,
  demoCameraPose,
  demoHand,
  demoPointAhead,
  distanceToHuman,
  generateDemoClip,
} from '../../../packages/frame-format/tools/demo-clip';
import { seedSketchRoot } from './sketch-root';
import { appPages, captureWindows } from './fixtures';
import { activateTab, addIphone, toLayout } from './ui';
import type {} from '../src/renderer/src/play/play-boot';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FPS = DEMO_DEFAULTS.fps;
const SYNTHETIC = !process.env['RENDER_RIFF_DEMO_CLIP'];

let app: ElectronApplication;
/** T411: the OUTPUT window (engine hooks, canvases) and the EDITOR window (HUD, keys). */
let page: Page;
let editor: Page;
let userData: string;

/** Clip time (s) of a frame id (ids repeat per loop). */
const clipTime = (id: number): number => (id - 1) / FPS;

interface VfxHook {
  setThrottle(id: string, v: number): void;
  setParam(id: string, param: string, v: number): void;
  stats(): { id: string; alive: number | null; sleeping: boolean; ms: number | null }[];
  sampleParticles(id: string, max?: number): Promise<Particles | null>;
  sampleMotion(id: string): Promise<{ alive: number; meanVelocity: number[] } | null>;
  source(id: string): string;
  apply(id: string, glsl: string): Promise<{ status: string; diagnostics: unknown[] } | null>;
}
interface Particles {
  alive: number;
  particles: {
    position: number[];
    velocity: number[];
    age: number;
    lifetime: number;
    seed: number;
  }[];
}
/** Runs `fn(window.__renderRiffVfx, arg)` in the page (fn must not capture variables). */
const vfx = <A, R>(fn: (h: VfxHook, arg: A) => R | Promise<R>, arg?: A): Promise<R> =>
  page.evaluate(
    ([src, a]) =>
      (
        new Function('h', 'a', `return (${src as string})(h, a)`) as (
          h: unknown,
          a: unknown,
        ) => unknown
      )((window as unknown as { __renderRiffVfx: unknown }).__renderRiffVfx, a) as never,
    [fn.toString(), arg] as const,
  );
const lastFrameId = (): Promise<number> =>
  page.evaluate(() => window.__renderRiffStage3!.state().lastFrameId ?? 0);

/**
 * Stop the playing clip and wait until no frame of it is shown any more. `stopPlayback` resolves
 * before the frame already in flight reaches the view: that frame (correctly oriented for the OLD
 * clip) was counted as the new clip's first one in 2 of 40 stop -> play rounds in the full spec
 * (F407: T315 "toMatchObject" failures).
 */
async function stopAndDrain(): Promise<void> {
  await page.evaluate(() => window.api!.capture.stopPlayback());
  const shown = () => page.evaluate(() => window.__renderRiffStage3!.state().framesShown);
  let prev = await shown();
  let quietSince = Date.now();
  const t0 = Date.now();
  while (Date.now() - quietSince < 300) {
    await page.waitForTimeout(50);
    const n = await shown();
    if (n !== prev) {
      prev = n;
      quietSince = Date.now();
    }
    if (Date.now() - t0 > 10_000) throw new Error('frames are still shown 10 s after stopPlayback');
  }
}

/**
 * Loop the 10 s demo clip (the beforeAll state). Tests that play another clip end with this, so
 * a later test never measures on a leftover clip (F407: T421 averaged the lane's alive count over
 * two loops of the 3 s portrait clip T316 left playing: ~4,000 points with a third of the
 * samples, instead of ~12,000 over two 10 s loops).
 */
/** The clip the capture status last reported playing (null: none). */
const playingFile = (): Promise<string | null> =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __captureStatus?: { playback?: { active: boolean; file: string | null } };
        }
      ).__captureStatus?.playback?.file ?? null,
  );

async function playDemo(): Promise<void> {
  await stopAndDrain();
  const pb = await page.evaluate(() =>
    window.api!.capture.play({ file: 'demo.rrclip', loop: true }),
  );
  expect(pb.active).toBe(true);
  await expect.poll(lastFrameId, { timeout: 30_000 }).toBeGreaterThan(5);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  userData = mkdtempSync(join(tmpdir(), 'render-riff-e2e-stage3-'));
  const recordings = join(userData, 'recordings');
  mkdirSync(recordings, { recursive: true });
  const clipPath = join(recordings, 'demo.rrclip');
  if (SYNTHETIC) {
    writeFileSync(clipPath, await generateDemoClip());
    // T315: a clip held landscapeRight whose UI metadata says portrait (rotation lock).
    writeFileSync(
      join(recordings, 'rotlock.rrclip'),
      await generateDemoClip({
        orientation: 'landscapeRight',
        metaOrientation: 'portrait',
        seconds: 3,
      }),
    );
    // T316: held (and reported) portrait: the `landscape` mode must never show it.
    writeFileSync(
      join(recordings, 'portrait.rrclip'),
      await generateDemoClip({ orientation: 'portrait', metaOrientation: 'portrait', seconds: 3 }),
    );
  } else copyFileSync(process.env['RENDER_RIFF_DEMO_CLIP']!, clipPath);
  const stale = checkMarker(appDir);
  if (stale) throw new Error(stale);
  app = await electron.launch({
    args: e2eLaunchArgs(userData),
    cwd: appDir,
    executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
    env: {
      ...process.env,
      ...e2eLaunchEnv(appDir),
      RENDER_RIFF_BACKGROUND: '1',
      RENDER_RIFF_SKETCH_ROOT: seedSketchRoot(join(userData, 'e2e-sketches')),
    } as Record<string, string>,
  });
  ({ output: page, editor } = await appPages(app));
  await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
    timeout: 90_000,
  });
  // The key goes to the editor window: wait until its page is up (keymap bound) too.
  await editor.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
    timeout: 90_000,
  });
  // keep the last capture status (playingFile)
  await page.evaluate(() => {
    window.api!.capture.onStatus((st) => {
      (window as unknown as { __captureStatus: unknown }).__captureStatus = st;
    });
  });
  // Open the stage-3 view (STAGE3_TOGGLE_PLAYWRIGHT) and loop the clip.
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  // S401: the default scene has no iPhone: add it (Source + Camera) and make the phone the live view
  await addIphone(editor, page, { live: true });
  // P404: the iPhone Camera follows the capture pose only in Play (Edit: its authored pose)
  await editor.evaluate(() => window.__renderRiffPlay!.run('standalone'));
  await expect.poll(() => page.evaluate(() => window.__renderRiffTest!.play!.playing())).toBe(true);
  const pb = await page.evaluate(() =>
    window.api!.capture.play({ file: 'demo.rrclip', loop: true }),
  );
  expect(pb.active).toBe(true);
  await expect.poll(lastFrameId, { timeout: 30_000 }).toBeGreaterThan(5);
});

test.afterAll(async () => {
  await app?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
});

test('the clip loops through the stage-3 view (ids wrap, orientation from the camera pose)', async () => {
  test.setTimeout(90_000);
  // Poll until an id wrap is seen (a loaded host starts / paces playback late): up to 45 s.
  const ids: number[] = [];
  let wraps = 0;
  const t0 = Date.now();
  while (wraps < 1 && Date.now() - t0 < 45_000) {
    ids.push(await lastFrameId());
    const n = ids.length;
    if (n > 1 && ids[n - 1]! < ids[n - 2]! - 100) wraps++;
    await page.waitForTimeout(100);
  }
  expect(Math.max(...ids)).toBeGreaterThan(200);
  expect(wraps).toBeGreaterThanOrEqual(1);
  const st = await page.evaluate(() => window.__renderRiffStage3!.state());
  expect(st.mode).toBe('phone');
  expect(st.error).toBeNull();
  // T314: the displayed orientation comes from the camera pose (gravity), not the UI metadata.
  expect(st.orientationSource).toBe('pose');
  if (SYNTHETIC) expect(st.orientation).toBe(DEMO_DEFAULTS.orientation);
});

test('M1: PointCloud lane is alive and its particles sit on the clip geometry (world space)', async () => {
  await vfx((h) => h.setThrottle('pointcloud', 1));
  await expect
    .poll(() => vfx((h) => h.stats().find((s) => s.id === 'pointcloud')!.alive ?? 0), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  if (!SYNTHETIC) return;
  // Every spawned point comes from a person-mask pixel: it must lie on the person cylinder or the
  // hand of the clip (nearest surface at the capture time, +-0.15 s for the readback / frame lag).
  let checked = 0;
  let near = 0;
  for (let round = 0; round < 6; round++) {
    const before = await lastFrameId();
    const s = await vfx((h) => h.sampleParticles('pointcloud', 4000));
    const after = await lastFrameId();
    expect(s).not.toBeNull();
    const t = clipTime(Math.round((before + after) / 2));
    for (const p of s!.particles) {
      const d = Math.min(
        ...[-0.15, -0.1, -0.05, 0, 0.05].map((dt) =>
          distanceToHuman(p.position as [number, number, number], t + dt),
        ),
      );
      checked++;
      if (d < 0.2) near++;
    }
    await page.waitForTimeout(150);
  }
  console.log(`[stage3] M1 particles checked=${checked} near=${near}`);
  expect(checked).toBeGreaterThan(200);
  expect(near / checked).toBeGreaterThan(0.9);
  await vfx((h) => h.setThrottle('pointcloud', 0));
});

test('M2: the cube is fixed in world space and the clip hand occludes it', async () => {
  test.setTimeout(90_000);
  // The colour classifier (stage3/test-hook.ts `classify`) is tuned on untonemapped colours:
  // ACES darkens the cube's shaded faces below its g/r band. Geometry, not look, is checked here,
  // so the post chain runs as the pre-T407 clamp (bloom off, tonemap none) for this test.
  await page.evaluate(() =>
    window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false, 'tonemap.mode': 'none' }),
  );
  // C places the cube in front of the live phone pose (the key path)...
  await editor.keyboard.press('c');
  await expect
    .poll(() => page.evaluate(() => window.__renderRiffStage3!.state().cubePlaced))
    .toBe(true);
  if (!SYNTHETIC) return;
  // ...then place it exactly one metre in front of the clip's camera at t = 5 s, where the hand
  // comes in along the optical axis.
  const pose5 = demoCameraPose(5);
  await page.evaluate(
    (c) => window.__renderRiffStage3!.placeCubeFromPose(c, 1, 0.3),
    pose5.cameraToWorld,
  );
  const world = demoPointAhead(5, 1);
  const marker = DEMO_MARKER.center;
  const st0 = await page.evaluate(() => window.__renderRiffStage3!.state());
  for (let i = 0; i < 3; i++) expect(st0.cube!.center[i]).toBeCloseTo(world[i]!, 4);

  // One and a bit loops of per-frame samples (canvas colour blobs + projections of the world points).
  const samples = await page.evaluate(
    async ({ ms, marker }) => {
      const h = window.__renderRiffStage3!;
      const c0 = h.state().cube!.center;
      const out = [];
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        const c = await h.sampleColors();
        out.push({
          ...c,
          cubeProj: h.project(c0),
          markerProj: h.project(marker as [number, number, number]),
        });
      }
      return { out, cubeAfter: h.state().cube!.center };
    },
    { ms: 12_500, marker },
  );
  // World-fixed: the cube centre never moved.
  for (let i = 0; i < 3; i++) expect(samples.cubeAfter[i]).toBeCloseTo(world[i]!, 6);
  const rows = samples.out
    .filter((s) => s.frameId !== null)
    .map((s) => ({ ...s, t: clipTime(s.frameId!) }));
  expect(rows.length).toBeGreaterThan(100);

  // 1. It follows the world: the projection sweeps across the screen with the pan, and the
  //    rendered cube pixels sit on that projection (not stuck at a screen position).
  const visible = rows.filter((r) => r.cube.count > 40 && r.hand.count < 20);
  expect(visible.length).toBeGreaterThan(40);
  const us = visible.map((r) => r.cube.cx!);
  expect(Math.max(...us) - Math.min(...us)).toBeGreaterThan(0.2);
  for (const r of visible) {
    expect(Math.abs(r.cube.cx! - r.cubeProj!.u)).toBeLessThan(0.04);
    expect(Math.abs(r.cube.cy! - r.cubeProj!.v)).toBeLessThan(0.06);
  }
  //    The desk marker (background) moves with the same world: its pixels match its projection.
  const markers = rows.filter((r) => r.marker.count > 8 && r.hand.count < 20);
  expect(markers.length).toBeGreaterThan(40);
  for (const r of markers) {
    expect(Math.abs(r.marker.cx! - r.markerProj!.u)).toBeLessThan(0.04);
    expect(Math.abs(r.marker.cy! - r.markerProj!.v)).toBeLessThan(0.06);
  }

  // 2. Occlusion: while the hand (nearer than the cube) crosses it, the cube's visible pixels drop.
  const base = rows
    .filter((r) => r.hand.count === 0 && r.cube.count > 40 && (r.t < 3.8 || r.t > 6.2))
    .map((r) => r.cube.count)
    .sort((a, b) => a - b);
  expect(base.length).toBeGreaterThan(20);
  const baseline = base[Math.floor(base.length / 2)]!;
  const hit = rows.filter((r) => r.t > 4.8 && r.t < 5.2);
  expect(hit.length).toBeGreaterThan(5);
  console.log(
    `[stage3] M2 visible=${visible.length} markers=${markers.length} baseline=${baseline} hitMin=${Math.min(...hit.map((r) => r.cube.count))} hitHandMax=${Math.max(...hit.map((r) => r.hand.count))} uRange=${(Math.max(...us) - Math.min(...us)).toFixed(2)}`,
  );
  expect(Math.min(...hit.map((r) => r.cube.count))).toBeLessThan(0.3 * baseline);
  expect(Math.max(...hit.map((r) => r.hand.count))).toBeGreaterThan(50);
  // the hand really is nearer than the cube there (ground truth)
  expect(demoHand(5)!.distance).toBeLessThan(1);
  await page.evaluate(() => window.__renderRiffTest!.graph.setPost(null));
});

test('M3: lane particles persist in world space while the camera pans; a live update edit changes motion without a reset', async () => {
  test.setTimeout(90_000);
  await vfx((h) => {
    h.setThrottle('trails', 1);
  });
  await expect
    .poll(() => vfx((h) => h.stats().find((s) => s.id === 'trails')!.alive ?? 0), {
      timeout: 30_000,
    })
    .toBeGreaterThan(50);

  if (SYNTHETIC) {
    // The lane's particles are refreshed in cohorts per capture burst, so how many of them are old
    // enough (age >= 0.5 s) and slow at the sample depends on where in the burst cycle the sample
    // falls (not on timing noise in the comparison). That is a precondition of the measurement:
    // take it in the fast part of the pan (clip t ~ 9.0 .. 9.6, yaw changing ~0.25 rad/s) and, when
    // the cohort was too young / the clip wrapped between the samples, repeat on the next loop.
    // The assertions below are unchanged.
    let moved: number[] = [];
    let t0 = 0;
    let t1 = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      // wait for the start of the window (a poll on the clip time, not wall time)
      await expect
        .poll(async () => clipTime(await lastFrameId()), { timeout: 30_000, intervals: [20] })
        .toBeLessThan(8.5); // past the wrap of the previous attempt ...
      await expect
        .poll(async () => clipTime(await lastFrameId()), { timeout: 30_000, intervals: [20] })
        .toBeGreaterThan(8.95); // ... then into the fast part of the pan
      const a0 = await lastFrameId();
      const s0 = (await vfx((h) => h.sampleParticles('trails', 4000)))!;
      const a1 = await lastFrameId();
      await page.waitForTimeout(450);
      const b0 = await lastFrameId();
      const s1 = (await vfx((h) => h.sampleParticles('trails', 4000)))!;
      const b1 = await lastFrameId();
      t0 = clipTime((a0 + a1) / 2);
      t1 = clipTime((b0 + b1) / 2);
      if (!(t1 > t0)) continue; // the ids wrapped between the samples: the poses are not comparable
      const seeds = new Map(s1.particles.map((p) => [p.seed, p]));
      // Particles that have nearly stopped (drag) at both samples: their world displacement is
      // ~their own tiny velocity. A camera-attached particle would swing by the camera motion.
      moved = [];
      for (const p of s0.particles) {
        const q = seeds.get(p.seed);
        if (!q || !(q.age > p.age + 0.2)) continue;
        const sp = (v: number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);
        if (p.age < 0.5 || sp(p.velocity) > 0.3 || sp(q.velocity) > 0.3) continue;
        moved.push(
          Math.hypot(
            q.position[0]! - p.position[0]!,
            q.position[1]! - p.position[1]!,
            q.position[2]! - p.position[2]!,
          ),
        );
      }
      if (moved.length > 15) break;
    }
    expect(t1).toBeGreaterThan(t0);
    expect(moved.length).toBeGreaterThan(15);
    moved.sort((a, b) => a - b);
    const medianMoved = moved[Math.floor(moved.length / 2)]!;
    // How far a camera-attached particle at the median distance (1.8 m) would have moved.
    const pa = demoCameraPose(t0);
    const pb = demoCameraPose(t1);
    const rel = [0, 0, -1.8];
    const at = (p: ReturnType<typeof demoCameraPose>) => [
      p.position[0] + p.right[0] * rel[0]! + p.up[0] * rel[1]! + p.back[0] * -rel[2]!,
      p.position[1] + p.right[1] * rel[0]! + p.up[1] * rel[1]! + p.back[1] * -rel[2]!,
      p.position[2] + p.right[2] * rel[0]! + p.up[2] * rel[1]! + p.back[2] * -rel[2]!,
    ];
    const A = at(pa);
    const B = at(pb);
    const attachedShift = Math.hypot(A[0]! - B[0]!, A[1]! - B[1]!, A[2]! - B[2]!);
    console.log(
      `[stage3] M3 matched=${moved.length} medianMoved=${medianMoved.toFixed(3)} attachedShift=${attachedShift.toFixed(3)} t0=${t0.toFixed(2)} t1=${t1.toFixed(2)}`,
    );
    expect(attachedShift).toBeGreaterThan(0.12); // the pan is big enough to tell the two apart
    expect(medianMoved).toBeLessThan(0.4 * attachedShift);
  }

  // Live edit of the lane's update while the clip loops: motion changes, particles are kept.
  const original = await vfx((h) => h.source('trails'));
  const before = (await vfx((h) => h.sampleParticles('trails', 4000)))!;
  const mean = (s: Particles, k: number) =>
    s.particles.reduce((a, p) => a + p.velocity[k]!, 0) / Math.max(1, s.particles.length);
  const edit = `vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 12.0, 0.0);
}
`;
  const r = await vfx((h, glsl) => h.apply('trails', glsl as string), edit);
  expect(r?.status).toBe('applied');
  expect(r?.diagnostics ?? []).toHaveLength(0);
  await page.waitForTimeout(300);
  const after = (await vfx((h) => h.sampleParticles('trails', 4000)))!;
  // Motion changed: the mean vertical velocity rose clearly (it was ~0 before)...
  expect(mean(after, 1)).toBeGreaterThan(mean(before, 1) + 0.8);
  // ...and nothing was reset: particles of the "before" sample are still there, older.
  const afterBySeed = new Map(after.particles.map((p) => [p.seed, p]));
  let kept = 0;
  for (const p of before.particles) {
    const q = afterBySeed.get(p.seed);
    if (q && q.age > p.age) kept++;
  }
  expect(after.alive).toBeGreaterThan(0.4 * before.alive);
  console.log(
    `[stage3] M3 edit meanVy ${mean(before, 1).toFixed(2)} -> ${mean(after, 1).toFixed(2)} alive ${before.alive} -> ${after.alive} kept=${kept}/${before.particles.length}`,
  );
  expect(kept).toBeGreaterThan(0.05 * before.particles.length);

  // restore the lane's own update
  const back = await vfx((h, glsl) => h.apply('trails', glsl as string), original);
  expect(back?.status).toBe('applied');
  await vfx((h) => h.setThrottle('trails', 0));
});

test('T315: a fresh play shows the pose orientation from the first frame (no flash from the previous stream)', async () => {
  test.skip(!SYNTHETIC, 'needs the synthetic clip variants');
  test.setTimeout(90_000);
  // The loop clip has settled landscapeLeft. Stop, then play the landscapeRight / portrait-metadata
  // clip: every frame shown from the first one on must already be landscapeRight from the pose.
  await stopAndDrain();
  const base = await page.evaluate(() => window.__renderRiffStage3!.state().framesShown);
  await page.evaluate(() => {
    const w = window as unknown as { __t315: { n: number; o: string | null; s: string | null }[] };
    w.__t315 = [];
    let last = -1;
    const tick = () => {
      const st = window.__renderRiffStage3!.state();
      if (st.framesShown !== last) {
        last = st.framesShown;
        w.__t315.push({ n: st.framesShown, o: st.orientation, s: st.orientationSource });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.evaluate(() => window.api!.capture.play({ file: 'rotlock.rrclip', loop: true }));
  await expect
    .poll(() => page.evaluate(() => window.__renderRiffStage3!.state().framesShown), {
      timeout: 30_000,
    })
    .toBeGreaterThan(base + 10);
  const samples = (
    await page.evaluate(
      () =>
        (window as unknown as { __t315: { n: number; o: string | null; s: string | null }[] })
          .__t315,
    )
  ).filter((x) => x.n > base);
  expect(samples.length).toBeGreaterThan(3);
  for (const x of samples) {
    expect(x, `frame ${x.n} of ${JSON.stringify(samples.slice(0, 8))}`).toMatchObject({
      o: 'landscapeRight',
      s: 'pose',
    });
  }
});

/** Records (orientation, source, mode) of every frame shown from now on, in `window.__t316`. */
type Sample = { n: number; o: string | null; s: string | null; m: string };
const recordOrientation = (): Promise<void> =>
  page.evaluate(() => {
    const w = window as unknown as { __t316: Sample[]; __t316on?: boolean };
    w.__t316 = [];
    if (w.__t316on) return;
    w.__t316on = true;
    let last = -1;
    const tick = () => {
      const st = window.__renderRiffStage3!.state();
      if (st.framesShown !== last) {
        last = st.framesShown;
        w.__t316.push({
          n: st.framesShown,
          o: st.orientation,
          s: st.orientationSource,
          m: st.orientationMode,
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const recorded = (): Promise<Sample[]> =>
  page.evaluate(() => (window as unknown as { __t316: Sample[] }).__t316);
const shownFrames = (): Promise<number> =>
  page.evaluate(() => window.__renderRiffStage3!.state().framesShown);

test('T316: lock keeps the orientation across Stop / Play of a clip held the other landscape way', async () => {
  test.skip(!SYNTHETIC, 'needs the synthetic clip variants');
  test.setTimeout(90_000);
  // rotlock.rrclip (landscapeRight) is playing from the previous test; lock it via the panel.
  // U10: the orientation control is in the Stage 3 panel (Production's bottom group)
  await toLayout(editor, 'production');
  await activateTab(editor, 'Stage 3');
  await editor.getByTestId('orientation-mode-lock').click();
  await expect(editor.getByTestId('orientation-mode-lock')).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByTestId('stage3-status-line')).toContainText('landscapeRight (locked)');
  await stopAndDrain();
  await recordOrientation();
  const base = await shownFrames();
  // demo.rrclip is held landscapeLeft: without the lock the view would flip at once (T315).
  await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
  await expect.poll(shownFrames, { timeout: 30_000 }).toBeGreaterThan(base + 10);
  const samples = (await recorded()).filter((x) => x.n > base);
  expect(samples.length).toBeGreaterThan(3);
  for (const x of samples) expect(x).toMatchObject({ o: 'landscapeRight', s: 'locked', m: 'lock' });
});

test('T316: landscape mode never reports portrait for a portrait-pose clip; 4-way does', async () => {
  test.skip(!SYNTHETIC, 'needs the synthetic clip variants');
  test.setTimeout(90_000);
  await editor.getByTestId('orientation-mode-landscape').click();
  await stopAndDrain();
  await recordOrientation();
  let base = await shownFrames();
  await page.evaluate(() => window.api!.capture.play({ file: 'portrait.rrclip', loop: true }));
  await expect.poll(shownFrames, { timeout: 30_000 }).toBeGreaterThan(base + 10);
  let samples = (await recorded()).filter((x) => x.n > base);
  expect(samples.length).toBeGreaterThan(3);
  for (const x of samples) {
    expect(['landscapeLeft', 'landscapeRight']).toContain(x.o);
    expect(x.m).toBe('landscape');
  }
  await expect(editor.getByTestId('stage3-status-line')).toContainText('landscape-auto');

  // The same clip in 4-way mode is shown as portrait.
  await editor.getByTestId('orientation-mode-auto4').click();
  await stopAndDrain();
  await recordOrientation();
  base = await shownFrames();
  await page.evaluate(() => window.api!.capture.play({ file: 'portrait.rrclip', loop: true }));
  await expect.poll(shownFrames, { timeout: 30_000 }).toBeGreaterThan(base + 10);
  samples = (await recorded()).filter((x) => x.n > base);
  expect(samples.length).toBeGreaterThan(3);
  for (const x of samples) expect(x).toMatchObject({ o: 'portrait', s: 'pose', m: 'auto4' });
  await editor.getByTestId('orientation-mode-landscape').click();
  await playDemo(); // back to the beforeAll clip for the tests after this one
});

test('T404: the game view renders on the graph; native shows the render target pixel for pixel', async () => {
  test.setTimeout(60_000);
  const g = () => page.evaluate(() => window.__renderRiffTest!.graph.json());
  const game = (await g())!.views.find((v) => v.name === 'game')!;
  // default 1080p, the stage-3 passes unchanged in their slot order, then the present blit
  expect(game.renderSize).toEqual({ width: 1920, height: 1080 });
  const at = (n: string) => game.passes.indexOf(n);
  expect(at('stage3-clear')).toBe(0);
  expect(at('m2-cube')).toBeGreaterThan(0);
  expect(at('background')).toBeGreaterThan(at('m2-cube'));
  expect(game.passes.at(-1)).toBe('present');
  expect(at('vfx-lanes')).toBeGreaterThan(at('background'));
  expect(at('check-overlays')).toBeGreaterThan(at('vfx-lanes'));
  await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('native'));
  await expect
    .poll(async () => (await g())!.views.find((v) => v.name === 'game')!.renderSize)
    .toEqual(await page.evaluate(() => window.__renderRiffStage3!.state().canvas));
  const c = await page.evaluate(() =>
    window.__renderRiffTest!.graph.compareCanvas('game', 'stage3'),
  );
  console.log(`[stage3] T404 native ${JSON.stringify(c)}`);
  expect(c.compared).toBe(true);
  expect(c.maxDiff).toBe(0);
  expect(c.meanCanvas).toBeGreaterThan(5); // the clip background is drawn
  // T405: the encode of the linear scene matches the CPU sRGB curve (+-1 rounding)
  expect(c.encodeMaxDiff).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('1080p'));
});

test('T421: the scene monitor shows the same graph from its own camera at half size / half rate; the game monitor mirrors the game view; closing removes the views', async () => {
  test.setTimeout(240_000);
  // U06: the monitor controls are in the Inspector (Production)
  await toLayout(editor, 'production');
  try {
    const g = () => page.evaluate(() => window.__renderRiffTest!.graph.json());
    const viewNames = async () => (await g())!.views.map((v) => v.name);
    const stats = () => page.evaluate(() => window.__renderRiffTest!.graph.stats());
    /** Executed frames per second of each view (and display ticks), over `ms`. */
    const rate = async (ms: number) => {
      const a = await stats();
      const t0 = Date.now();
      await page.waitForTimeout(ms);
      const b = await stats();
      const s = (Date.now() - t0) / 1000;
      const per = (n: string) => ((b.viewFrames[n] ?? 0) - (a.viewFrames[n] ?? 0)) / s;
      return { game: per('game'), scene: per('scene'), ticks: (b.ticks - a.ticks) / s };
    };
    const button = (id: string) => editor.getByTestId(`monitor-${id}`);
    /** The JSON of a view (the scene view runs on every other frame: wait for a frame with it). */
    const viewJson = async (name: string) => {
      let v: NonNullable<Awaited<ReturnType<typeof g>>>['views'][number] | undefined;
      await expect
        .poll(async () => (v = (await g())!.views.find((x) => x.name === name)) !== undefined)
        .toBe(true);
      return v!;
    };

    /**
     * Mean alive count of the PointCloud lane over `ms` (a second simulation would age / spawn it
     * twice). The count follows the clip, so it is averaged over a whole loop (10 s).
     */
    const alive = async () => {
      // Phase-aligned: exactly two clip loops, from a wrap of the frame ids to the wrap after next,
      // so the closed / open / closed windows cover the same clip phases whatever the wall-clock
      // load, and the per-loop burst-cohort noise is averaged down.
      const xs: number[] = [];
      let prev = clipTime(await lastFrameId());
      let started = false;
      let wraps = 0;
      const deadline = Date.now() + 4 * DEMO_DEFAULTS.seconds * 1000;
      while (Date.now() < deadline) {
        const t = clipTime(await lastFrameId());
        if (t < prev - 1) {
          // an id wrap
          if (started && ++wraps >= 2) break;
          started = true;
        }
        prev = t;
        if (started)
          xs.push(await vfx((h) => h.stats().find((s) => s.id === 'pointcloud')!.alive ?? 0));
        await page.waitForTimeout(100);
      }
      expect(started).toBe(true);
      return xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    };
    // the alive windows below are phase-aligned to two loops of the 10 s demo clip
    await expect
      .poll(playingFile, {
        message: 'T421 measures on demo.rrclip: an earlier test left another clip playing',
      })
      .toBe('demo.rrclip');
    await vfx((h) => {
      h.setThrottle('pointcloud', 1);
      h.setParam('pointcloud', 'out.sizeScale', 4); // quads big enough to cover pixels at 960x540
    });
    await expect
      .poll(() => vfx((h) => h.stats().find((s) => s.id === 'pointcloud')!.alive ?? 0), {
        timeout: 30_000,
      })
      .toBeGreaterThan(1000);
    await page.waitForTimeout(5000); // past the lifetime ramp-up

    const closed = await rate(2000);
    const aliveClosed = await alive();
    console.log(`[stage3] T421 scene closed ${JSON.stringify(closed)} alive ${aliveClosed}`);
    expect(closed.scene).toBe(0);

    // --- open the scene monitor (a window.open child of this renderer, same device) ---
    await button('scene').click();
    await expect(button('scene')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await stats()).viewFrames['scene'] ?? 0).toBeGreaterThan(10);
    const scene = await viewJson('scene');
    const game = await viewJson('game');
    // same graph and passes (the draw-only stage-3 passes), its own camera copy, half the size
    expect(scene.renderSize).toEqual({ width: 960, height: 540 });
    expect(scene.passes.slice(0, 2)).toEqual(['stage3-clear', 'scene-camera']);
    // the draw passes and the draw hooks of the simulated passes (lanes, free particles, field
    // debug); the field itself is a compute-only node (simulated once per frame, game camera)
    for (const p of [
      'm2-cube',
      'background',
      'vfx-lanes',
      'free-particles',
      'check-overlays',
      'field-debug',
      'bloom',
      'tonemap',
      'grade',
      'encode',
    ])
      expect(scene.passes).toContain(p);
    expect(scene.passes).not.toContain('encode-raw');
    expect(scene.passes.at(-1)).toBe('present');
    expect(game.passes).not.toContain('scene-camera');
    expect(game.passes).not.toContain('present-monitor');

    // a different camera: the scene camera is not the game (phone) camera, and the pixels differ
    const cam = await page.evaluate(() => window.__renderRiffStage3!.sceneCamera());
    expect(cam).not.toBeNull();
    const d = await page.evaluate(() => window.__renderRiffTest!.graph.diffViews('scene', 'game'));
    console.log(`[stage3] T421 scene vs game ${JSON.stringify(d)}`);
    expect(d.b.mean).toBeGreaterThan(5); // the game view shows the clip
    expect(d.a.brightFraction).toBeGreaterThan(0.001); // the scene view: grid / axes, not black
    expect(d.meanAbsDiff).toBeGreaterThan(5);

    // no double simulation: the lane's state with the scene view drawing it too is unchanged
    // (bracketed: closed -> open -> closed again, as the count still drifts with the clip / ramp)
    const aliveOpen = await alive();
    await button('scene').click();
    await expect(button('scene')).toHaveAttribute('aria-pressed', 'false');
    const aliveClosed2 = await alive();
    console.log(
      `[stage3] T421 pointcloud alive closed ${aliveClosed} open ${aliveOpen} closed ${aliveClosed2}`,
    );
    expect(aliveOpen).toBeGreaterThan(Math.min(aliveClosed, aliveClosed2) * 0.8);
    expect(aliveOpen).toBeLessThan(Math.max(aliveClosed, aliveClosed2) * 1.25);
    await button('scene').click();
    await expect(button('scene')).toHaveAttribute('aria-pressed', 'true');
    await viewJson('scene');
    // the scene monitor shows the particles: lane on vs off in the scene view
    // The lane's particles come in cohorts per capture burst and the scene view runs every other
    // frame, so one sample can land on a frame where the lane is not (yet) visible. Compare like
    // with like: the MAX bright fraction over the same sampling window (a whole clip loop would be
    // overkill; 2.5 s covers several bursts) with the lane on and with it off.
    const lit = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.graph.diffViews('scene', 'game'))).a
        .brightFraction;
    const litMax = async (ms: number) => {
      let m = 0;
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        m = Math.max(m, await lit());
        await page.waitForTimeout(60);
      }
      return m;
    };
    const withLane = await litMax(2500);
    await vfx((h) => h.setThrottle('pointcloud', 0));
    await expect
      .poll(() => vfx((h) => h.stats().find((s) => s.id === 'pointcloud')!.sleeping), {
        timeout: 10_000,
      })
      .toBe(true);
    const withoutLane = await litMax(2500);
    console.log(`[stage3] T421 scene bright with lane ${withLane}, without ${withoutLane}`);
    expect(withLane - withoutLane).toBeGreaterThan(0.005);
    await vfx((h) => h.setParam('pointcloud', 'out.sizeScale', 1));
    // the monitor window's canvas shows the scene view (letterboxed present into it)
    const mc = await page.evaluate(() =>
      window.__renderRiffTest!.graph.compareCanvas('scene', 'sceneMonitor'),
    );
    console.log(`[stage3] T421 scene monitor canvas ${JSON.stringify(mc)}`);
    expect(mc.brightFraction).toBeGreaterThan(0.001);

    // camera input from the scene monitor window (DOM keys there -> `scene.input` messages)
    expect(
      await page.evaluate(() =>
        window.__renderRiffTest!.graph.keyOnSurface('sceneMonitor', 'w', 5),
      ),
    ).toBe(true);
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.sceneCamera()))
      .not.toEqual(cam);

    // rate: the scene view on about every other frame; the game view keeps its rate (loose)
    const open = await rate(3000);
    console.log(`[stage3] T421 scene open ${JSON.stringify(open)}`);
    expect(open.scene).toBeGreaterThan(open.game * 0.3);
    expect(open.scene).toBeLessThan(open.game * 0.7);
    expect(open.game).toBeGreaterThan(Math.min(closed.game, closed.ticks) * 0.8);

    // --- the game monitor: the game view presented into a second canvas too ---
    await button('game').click();
    await expect
      .poll(async () => (await g())!.views.find((v) => v.name === 'game')!.passes.at(-1))
      .toBe('present-monitor');
    const gm = await page.evaluate(() =>
      window.__renderRiffTest!.graph.compareCanvas('game', 'gameMonitor'),
    );
    console.log(`[stage3] T421 game monitor canvas ${JSON.stringify(gm)}`);
    expect(gm.meanCanvas).toBeGreaterThan(5);
    // window rules (background mode): every window off-screen, none focused, none focusable but main
    const wins = await app.evaluate(({ BrowserWindow, screen }) => {
      const ds = screen.getAllDisplays().map((d) => d.bounds);
      return BrowserWindow.getAllWindows().map((w) => {
        const b = w.getBounds();
        const off = ds.every(
          (d) =>
            b.x >= d.x + d.width ||
            b.x + b.width <= d.x ||
            b.y >= d.y + d.height ||
            b.y + b.height <= d.y,
        );
        return { title: w.getTitle(), off, focused: w.isFocused(), focusable: w.isFocusable() };
      });
    });
    console.log(`[stage3] T421 windows ${JSON.stringify(wins)}`);
    // decision 0011 #16: a capturePage "not black" smoke for every window (output, editor, monitors)
    const shots = await captureWindows(app);
    console.log(`[stage3] T421 capturePage ${JSON.stringify(shots)}`);
    expect(shots.length).toBeGreaterThanOrEqual(4);
    for (const sh of shots) expect(sh.mean, `window ${sh.url}`).toBeGreaterThan(0.3);
    // T411: output + editor + the two monitor windows
    expect(wins.length).toBe(4);
    for (const w of wins) {
      expect(w.off).toBe(true);
      expect(w.focused).toBe(false);
    }
    expect(wins.filter((w) => w.title.startsWith('RenderRiff - ')).map((w) => w.focusable)).toEqual(
      [false, false],
    );

    // scene settings: post off drops the post queue only; scale x1 -> the full render size
    await button('scene-scale-1').click();
    await expect
      .poll(async () => (await viewJson('scene')).renderSize)
      .toEqual({ width: 1920, height: 1080 });
    await button('scene-post').click();
    await expect(button('scene-post')).toHaveAttribute('aria-pressed', 'false');
    // post off: no bloom / tonemap / grade in the scene view; it encodes `scene` directly
    await expect
      .poll(async () => {
        const p = (await viewJson('scene')).passes;
        // V401 / V402: the scene view mode pass (records nothing in Lit) and the editor-only
        // helpers (queue hud) run after the encode, before present
        return [
          p.includes('bloom'),
          p.includes('grade'),
          p.includes('encode'),
          p[p.indexOf('scene-view-mode') - 1],
          p[p.indexOf('scene-helpers') - 1],
        ];
      })
      .toEqual([false, false, false, 'encode-raw', 'scene-view-mode']);
    expect((await viewJson('game')).passes).toContain('bloom'); // the game view keeps its post
    await button('scene-scale-0.5').click();

    // --- close both: the views leave the executed plan (nothing runs for them) ---
    await button('scene').click();
    await button('game').click();
    await expect(button('scene')).toHaveAttribute('aria-pressed', 'false');
    await expect(button('game')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await stats()).viewFrames['scene']).toBeUndefined();
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      const names = await viewNames();
      expect(names).toContain('game');
      expect(names).not.toContain('scene');
    }
    expect((await g())!.views.find((v) => v.name === 'game')!.passes).not.toContain(
      'present-monitor',
    );
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.sceneCamera()))
      .toBeNull();
    await button('scene-post').click(); // back to the default for later runs
  } finally {
    await toLayout(editor, 'show');
  }
});

// T407: the post chain on the demo clip in the game view. Logs the GPU frame span (submit ->
// GPU done, rolling mean) and the post passes' GPU ms at 1080p with the defaults (bloom +
// ACES) vs bloom off + tonemap none, with the free-particles lane on, and writes a canvas
// screenshot per setting to e2e/.results.
test('T407: game view runs bloom -> tonemap -> grade before encode; frame span with post on / off', async () => {
  test.setTimeout(90_000);
  const g = () => page.evaluate(() => window.__renderRiffTest!.graph.json());
  // the previous test's switch back to 1080p lands on a later frame: wait for it
  await page.evaluate(() => window.__renderRiffTest!.graph.setResolution('1080p'));
  await expect
    .poll(async () => (await g())!.views.find((v) => v.name === 'game')!.renderSize)
    .toEqual({ width: 1920, height: 1080 });
  const game = (await g())!.views.find((v) => v.name === 'game')!;
  const at = (n: string) => game.passes.indexOf(n);
  expect(at('bloom')).toBeGreaterThan(at('check-overlays'));
  // T410: the post fallback blit sits between grade and encode (draws only on failure / bypass)
  expect([at('tonemap'), at('grade'), at('post-fallback'), at('encode')]).toEqual([
    at('bloom') + 1,
    at('bloom') + 3, // T409: `fullPass.post` sits between the tonemap and grade
    at('bloom') + 5, // ... `gradeUser` follows grade, then post-fallback (T410)
    at('bloom') + 6,
  ]);
  const sample = async (label: string) => {
    await page.waitForTimeout(2500); // the rolling means (window 16) settle
    const spans: number[] = [];
    let passes: Record<string, number | null> = {};
    for (let i = 0; i < 20; i++) {
      const t = await page.evaluate(() => window.__renderRiffTest!.graph.timings());
      if (t?.frameSpanMs != null) spans.push(t.frameSpanMs);
      passes = Object.fromEntries(
        ['bloom', 'tonemap', 'grade', 'encode'].map((n) => [
          n,
          t?.passes[`game/${n}`]?.gpuMs ?? null,
        ]),
      );
      await page.waitForTimeout(100);
    }
    spans.sort((a, b) => a - b);
    const median = spans[Math.floor(spans.length / 2)] ?? null;
    await page
      .locator('canvas')
      .last()
      .screenshot({ path: `e2e/.results/t407-${label}.png` })
      .catch(() => {});
    console.log(
      `[stage3] T407 ${label} frameSpanMs median=${median?.toFixed(3)} min=${spans[0]?.toFixed(3)} max=${spans.at(-1)?.toFixed(3)} passGpuMs=${JSON.stringify(passes)}`,
    );
    return median;
  };
  // the 1M free particles (additive, HDR where they overlap) give the bloom something to do
  await page.evaluate(() => window.__renderRiffStage3!.setFreeThrottle(1));
  const on = await sample('post-on');
  await page.evaluate(() =>
    window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false, 'tonemap.mode': 'none' }),
  );
  const off = await sample('post-off');
  await page.evaluate(() => window.__renderRiffTest!.graph.setPost(null));
  const on2 = await sample('post-on-again');
  expect(on).not.toBeNull();
  expect(off).not.toBeNull();
  console.log(
    `[stage3] T407 frame span delta (on - off) ${((on! + on2!) / 2 - off!).toFixed(3)} ms`,
  );
  const c = await page.evaluate(() =>
    window.__renderRiffTest!.graph.compareCanvas('game', 'stage3'),
  );
  console.log(
    `[stage3] T407 game ${JSON.stringify({ sceneMax: c.sceneMax, meanCanvas: c.meanCanvas, encodeMaxDiff: c.encodeMaxDiff })}`,
  );
  expect(c.meanCanvas).toBeGreaterThan(5);
  await page.evaluate(() => window.__renderRiffStage3!.setFreeThrottle(0));
});

test('T406: emissive 4.0 on a lane output reaches the linear scene target above 1; default 1 keeps the look', async () => {
  test.setTimeout(120_000);
  test.skip(!SYNTHETIC, 'the clip geometry is the synthetic one');
  const sceneMax = () =>
    page.evaluate(
      async () => (await window.__renderRiffTest!.graph.compareCanvas('game', 'stage3')).sceneMax,
    );
  await vfx((h) => {
    h.setThrottle('pointcloud', 1);
    // big quads so a pixel is surely covered; the lane colour is the capture's (<= 1)
    h.setParam('pointcloud', 'out.sizeScale', 25);
    h.setParam('pointcloud', 'out.emissive', 1);
  });
  await expect
    .poll(() => vfx((h) => h.stats().find((s) => s.id === 'pointcloud')!.alive ?? 0), {
      timeout: 30_000,
    })
    .toBeGreaterThan(1000);
  // The scene max is the max of the lane's own pixels (capture colour <= ~0.35 here, x emissive)
  // and the clip / background content (<= 1), so emissive 1 saturates at the background and says
  // nothing about the lane. Measure the lane's scaling like with like: the max over the same
  // sampling window (the particles are refreshed per capture burst, so one frame may show few of
  // them) at emissive 4 and at emissive 8: the lane's max must scale with the factor, and 4
  // already reaches above 1 (the LDR range) while the default 1 stays within it.
  const windowMax = async (ms: number) => {
    let m = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      m = Math.max(m, await sceneMax());
      await page.waitForTimeout(40);
    }
    return m;
  };
  // The lane colour is the capture's, so it follows the clip phase (the brightest region of the
  // 10 s demo clip gave 0.85 at one phase, 0.36 at another): every window covers one whole loop
  // (10 s + margin), otherwise emissive 4 and 8 are compared at different phases (RF01).
  const LOOP_WINDOW_MS = 10_800;
  const base = await windowMax(LOOP_WINDOW_MS);
  await vfx((h) => h.setParam('pointcloud', 'out.emissive', 4));
  await page.waitForTimeout(500);
  const hdr = await windowMax(LOOP_WINDOW_MS);
  await vfx((h) => h.setParam('pointcloud', 'out.emissive', 8));
  await page.waitForTimeout(500);
  const hdr8 = await windowMax(LOOP_WINDOW_MS);
  console.log(
    `[stage3] T406 sceneMax emissive 1: ${base}, emissive 4: ${hdr}, emissive 8: ${hdr8}`,
  );
  expect(base).toBeLessThanOrEqual(1.01); // default 1 keeps the look
  expect(hdr).toBeGreaterThan(1); // emissive 4 is above the LDR range
  expect(hdr8).toBeGreaterThan(hdr * 1.6); // and scales with the factor (ideal 2x)
  await vfx((h) => {
    h.setParam('pointcloud', 'out.emissive', 1);
    h.setParam('pointcloud', 'out.sizeScale', 1);
    h.setThrottle('pointcloud', 0);
  });
});
