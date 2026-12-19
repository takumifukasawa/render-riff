// RF02 (user 2026-12-01): dragging an object with the gizmo, the object followed late (the gizmo
// handle moved at once, the drawn object a few frames behind). Cause: the Scene view rendered at
// its rate divisor (default 2: every other output frame, 33 ms apart on a 60 Hz output) and the
// first frame after an edit waited for the next due tick. Now an edit of the scene document (or a
// camera input) boosts the view to every frame for a moment (stage3/view/scene-view.ts).
//
// Asserts, with the real mouse on the X arrow:
//  - the frames carry the editor batch they show (`docSeq`), and each batch sent during the drag
//    is on screen within 2 output vsyncs (median) / 3 (p90) of being sent (steady state);
//  - the view renders (nearly) every output frame while dragging (counted against the frames the
//    output rendered, RF04), and is back at its divisor after
//    the boost window (a still scene does not cost every frame);
//  - one drag is one undo step.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { PERF } from './perf';
import { activateTab, toLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

// RF04: latency / frame-rate budgets: run in a worker of their own, so the shared worker app of the
// earlier spec files is closed and does not render (GPU) next to this spec's app (RF02 failed once
// in a full run while passing alone: the output dropped frames under that load)
test.use({ app: 'latency' });

type Vec3 = [number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const quantile = (a: number[], f: number) =>
  [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))] ?? NaN;
const sentOf = (p: Page) => p.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().sent);
/** Output rAF ticks and scene frames sent over `ms` of waiting. */
async function cadence(output: Page, ms: number) {
  const s0 = await sentOf(output);
  const ticks = await output.evaluate(
    (t) =>
      new Promise<number>((resolve) => {
        let n = 0;
        const t0 = performance.now();
        const loop = () => {
          n++;
          if (performance.now() - t0 < t) requestAnimationFrame(loop);
          else resolve(n);
        };
        requestAnimationFrame(loop);
      }),
    ms,
  );
  return { frames: (await sentOf(output)) - s0, ticks };
}

test(
  'RF02: the drawn object follows the gizmo within a frame budget; one drag = one undo step',
  { tag: PERF },
  async () => {
    test.setTimeout(240_000);
    const app = await launchApp();
    try {
      const { editor, page: output } = app.hook;
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await toLayout(editor, 'production');
      await activateTab(editor, 'Scene view');
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await expect
        .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
          timeout: 30_000,
        })
        .toBe('live');

      const cam0 = (await output.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
      const at: Vec3 = [
        cam0[12]! - 3 * cam0[8]!,
        cam0[13]! - 3 * cam0[9]!,
        cam0[14]! - 3 * cam0[10]!,
      ];
      const cube: Entity = testEntity({
        id: 'rf02-cube',
        name: 'RF02 cube',
        parent: null,
        transform: { t: at, r: rot(), s: [0.6, 0.6, 0.6] },
        role: 'mesh',
        sub: 'cube',
        data: { color: [0.8, 0.8, 0.8] },
        components: [],
      });
      await editor.evaluate(
        (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
        cube,
      );
      await editor.waitForTimeout(500);
      const centre = (await editor.evaluate(
        (x) => window.__renderRiffSceneTab!.clientPoint(x),
        at,
      ))!;
      await editor.mouse.click(centre.x - 14, centre.y + 14);
      await expect
        .poll(
          async () => (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target,
        )
        .toBe('rf02-cube');
      const handle = (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).handles!
        .x!;
      const dx = handle.x - centre.x;
      const dy = handle.y - centre.y;
      const len = Math.hypot(dx, dy) || 1;

      // a quiet scene is back at its divisor: not every output frame (idle cost unchanged)
      await output.waitForTimeout(700);
      const idle = await cadence(output, 1000);
      console.log(`[rf02] idle: ${idle.frames} scene frames / ${idle.ticks} output frames`);
      expect(idle.frames / idle.ticks).toBeLessThan(0.75);

      // the output's vsync, measured here (60 or 120 Hz): the budget is in frames, not ms
      const vsync = await output.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const ts: number[] = [];
            const loop = (t: number) => {
              ts.push(t);
              if (ts.length < 30) requestAnimationFrame(loop);
              else {
                const d = ts.slice(1).map((v, i) => v - ts[i]!);
                resolve([...d].sort((a, b) => a - b)[d.length >> 1]!);
              }
            };
            requestAnimationFrame(loop);
          }),
      );

      const depth0 = (await state(editor))!.undoDepth!;
      const logLen0 = await editor.evaluate(
        () => window.__renderRiffSceneTab!.latencyLog().ops.length,
      );
      const s0 = await sentOf(output);
      const rendered = () => output.evaluate(() => window.__renderRiffTest!.graph.stats().rendered);
      const h0 = await rendered();
      const t0 = await output.evaluate(() => performance.now());
      await editor.mouse.move(handle.x, handle.y);
      await editor.mouse.down();
      const steps = 80;
      for (let i = 1; i <= steps; i++) {
        await editor.mouse.move(handle.x + (dx / len) * 3 * i, handle.y + (dy / len) * 3 * i);
        await editor.waitForTimeout(10);
      }
      const dragFrames = (await sentOf(output)) - s0;
      const dragMs = (await output.evaluate(() => performance.now())) - t0;
      // RF04: the output frames actually rendered meanwhile (a loaded machine drops some: the shared
      // worker app of the earlier spec files keeps rendering while this spec's app runs)
      const hostFrames = (await rendered()) - h0;
      const dropped = (await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats()))
        .dropped;
      await editor.waitForTimeout(200);
      await editor.mouse.up();
      await editor.waitForTimeout(300);

      const log = await editor.evaluate(() => window.__renderRiffSceneTab!.latencyLog());
      const ops = log.ops.slice(logLen0);
      expect(ops.length).toBeGreaterThan(40);
      const lat: number[] = [];
      for (const o of ops) {
        const f = log.frames.find((x) => x.docSeq !== null && x.docSeq >= o.seq && x.at >= o.at);
        expect(f, `no frame shows batch ${o.seq}`).toBeTruthy();
        lat.push(f!.at - o.at);
      }
      const p50 = quantile(lat, 0.5);
      const p90 = quantile(lat, 0.9);
      // per output frame RENDERED (RF04: not per vsync of wall time, which counts the frames a loaded
      // output dropped against the scene view)
      const perFrame = dragFrames / Math.max(1, hostFrames);
      const perVsync = dragFrames / (dragMs / vsync);
      console.log(
        `[rf02] vsync ${vsync.toFixed(1)} ms; batch -> drawn p50 ${p50.toFixed(1)} p90 ${p90.toFixed(1)} ms ` +
          `(${(p50 / vsync).toFixed(2)} / ${(p90 / vsync).toFixed(2)} vsync); scene frames per output frame ${perFrame.toFixed(2)} ` +
          `(${dragFrames} / ${hostFrames}; per vsync of wall time ${perVsync.toFixed(2)}; ${dropped} frames dropped in flight so far)`,
      );
      expect(p50).toBeLessThanOrEqual(2 * vsync);
      expect(p90).toBeLessThanOrEqual(3 * vsync + 4);
      // every output frame during the drag (the divisor 2 default gave 0.5)
      expect(perFrame).toBeGreaterThan(0.8);

      // the picture really moved (the last frame shows the last batch) and the doc agrees
      const last = ops.at(-1)!.seq;
      expect(log.frames.some((f) => f.docSeq !== null && f.docSeq >= last)).toBe(true);
      const moved = (await state(editor))!.scene.entities.find((e) => e.id === 'rf02-cube')!
        .transform.t;
      expect(Math.abs(moved[0] - at[0]) + Math.abs(moved[2] - at[2])).toBeGreaterThan(0.05);
      // one drag = one undo step
      expect((await state(editor))!.undoDepth).toBe(depth0 + 1);
    } finally {
      await app.close();
    }
  },
);
