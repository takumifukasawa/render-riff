// C403 (decision 0015 Q97): Restart = the output from the app-start state. P404: Restart = Stop +
// Play (from Edit: Play), so after it the app plays; the restart path is the same.
//  - palette `bloom.intensity 4`, time running, particles moved, a scene edit and a runtime-layer
//    entity -> the header's "⟲ Restart" -> shader time near 0, every particle at its spawn, bloom
//    back to the scene's authored value, the runtime layer empty in both windows, the scene edit
//    still there (no undo step taken or added); the palette lists `scene.restart`; the button is
//    >= 32 px tall in Show. Frame continuity: no host tick interval spanning more than 2 vsync
//    while the restart runs (F407: classified by the vsyncs it spans, > 2.5 x the median), counted
//    from the click / key to 6 frames after the output's clock reset (decision 0026; the others logged).
import type { Page } from '@playwright/test';
import { DEFAULT_ORBIT, type Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/play/play-boot';
import { seedFreeParticles } from '../../../packages/vfx/src/free/seed';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { BASE_GLSL, FLOATS, expect, test, type Hook } from './fixtures';
import { TIMING, timingOn } from './perf';
import { play, stopPlay, toLayout } from './ui';
import {
  attributeOverVsyncs,
  classifyVsyncs,
  intervalsOfTicks,
  tickAfter,
} from '../../../scripts/vsync.mjs';
import {
  alignClocks,
  describeOutside,
  explainForLog,
  traceStart,
  traceStop,
} from './frame-attribution';
import type { FrameTrace } from '../../../scripts/frame-trace.mjs';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });
// Own app: the spec reads particle state and the host clock (F406).
test.use({ app: 'restart' });

const N = 4096;
const SPAWN = seedFreeParticles(N);
/** Velocity to 0 every step: particles hold their position (as in particles.spec). */
const FREEZE_GLSL =
  'vec3 acceleration(vec3 position, vec3 velocity, float time) {\n    return -velocity / deltaTime;\n}\n';

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const post = (h: Hook) =>
  h.page.evaluate(() => window.__renderRiffTest!.graph.failure.postValues());
const hostTime = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.graph.stats().time);

/** Decision 0026: the restart's time runs from the click / key to this many frames after the reset. */
const RESTART_AFTER_FRAMES = 6;

/**
 * CS05: host ticks over `ms` (output wall clock) plus the wall-clock time of the first frame whose
 * host time went back (the restart reached the output; null if it never did). Every jump is kept
 * in `resets`: `restartFrames` takes the first one at or after the ask (a jump before it, e.g. from
 * Play / Stop settling, is not the restart).
 */
const ticksAndReset = (page: Page, ms: number) =>
  page.evaluate(async (m) => {
    const h = window.__renderRiffTest!;
    let prev = h.graph.stats().time;
    const resets: number[] = [];
    let on = true;
    const watch = () => {
      if (!on) return;
      const t = h.graph.stats().time;
      if (t < prev - 0.05) resets.push(performance.timeOrigin + performance.now());
      prev = t;
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    const ticks = await h.timing.ticks(m);
    on = false;
    return { ticks, resets };
  }, ms);

/** CS05: records (editor wall clock) when the restart is asked for: a press on the button or Mod+Alt+R. */
const markRestartAsk = (editor: Page) =>
  editor.evaluate(() => {
    const w = window as unknown as { __restartAskAt: number | null };
    w.__restartAskAt = null;
    const mark = () => {
      w.__restartAskAt ??= performance.timeOrigin + performance.now();
    };
    window.addEventListener(
      'pointerdown',
      (e) => {
        if ((e.target as Element | null)?.closest?.('[data-testid="header-restart"]')) mark();
      },
      { capture: true },
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.altKey && (e.metaKey || e.ctrlKey) && e.code === 'KeyR') mark();
      },
      { capture: true },
    );
  });

/**
 * CS05 (decision 0026): the restart's over-2-vsync intervals: those from the ask (editor clock,
 * shifted to the output's and widened by the alignment error) to 6 frames after the reset fail;
 * the rest are logged. No reset seen: the action runs to the end of the window (stricter).
 */
async function restartFrames(
  hook: Hook,
  sampleIn: { ticks: number[]; resets: number[] },
  vsync: number,
  trace: FrameTrace,
) {
  const askAt = await hook.editor.evaluate(
    () => (window as unknown as { __restartAskAt: number | null }).__restartAskAt,
  );
  expect(askAt, 'the restart ask was recorded in the editor').not.toBeNull();
  const clock = await alignClocks(hook.page, hook.editor);
  const start = askAt! - clock.offset - clock.err;
  // the restart's reset: the first jump from the ask on (the sample window may hold earlier ones)
  const sample = {
    ticks: sampleIn.ticks,
    resetAt: sampleIn.resets.find((r) => r >= start) ?? null,
  };
  const end = tickAfter(sample.ticks, sample.resetAt, RESTART_AFTER_FRAMES) + clock.err;
  // an action that ends before it starts would make the attribution below pass without checking
  expect(end, 'the restart action window ends at or after the ask').toBeGreaterThanOrEqual(start);
  const r = attributeOverVsyncs(intervalsOfTicks(sample.ticks), [[start, end]], vsync);
  const t0 = sample.ticks[0]!;
  const note = `ask at ${(start - t0).toFixed(0)} ms, reset at ${sample.resetAt === null ? null : (sample.resetAt - t0).toFixed(0)} ms, action end ${Number.isFinite(end) ? (end - t0).toFixed(0) : 'window end'} ms; editor clock offset ${clock.offset.toFixed(2)} ms (+-${clock.err.toFixed(2)})`;
  // CS06: what the output did in each drop, and the port messages from the ask to the action's end
  // (ms after the ask; each with its handler time)
  const msgEnd = Number.isFinite(end) ? end : Infinity;
  const msgs = trace.messages
    .filter(([at]) => at >= start - 5 && at <= msgEnd)
    .map(([at, k]) => `${(at - start).toFixed(1)} ${k}`);
  const why = explainForLog(trace, [...r.failing, ...r.outside], vsync, t0);
  const traceNote = `frame trace (CS06): ${JSON.stringify(why)}; messages after the ask ${JSON.stringify(msgs)}`;
  return { ...r, t0, note: `${note}; ${traceNote}` };
}

async function offSpawn(hook: Hook): Promise<number> {
  const p = await hook.particles(N);
  let m = 0;
  for (let i = 0; i < N; i++)
    for (let k = 0; k < 3; k++) {
      const v = p[i * FLOATS + k]!;
      if (!Number.isFinite(v)) return Infinity;
      m = Math.max(m, Math.abs(v - SPAWN[i * FLOATS + k]!));
    }
  return m;
}

async function palette(h: Hook, text: string): Promise<void> {
  await h.editor.locator('.cm-content').click();
  await h.editor.keyboard.press('Control+K');
  await expect(h.editor.getByTestId('palette-input')).toBeFocused();
  await h.editor.getByTestId('palette-input').fill(text);
  await h.editor.keyboard.press('Enter');
  await expect(h.editor.getByTestId('palette')).toBeHidden();
}

const spark: Entity = testEntity({
  id: 'c403-spark',
  name: 'Spark',
  parent: null,
  transform: { t: [0, 1, 0], r: rot(), s: [1, 1, 1] },
  role: 'empty',
  data: {},
  components: [],
});

test(
  'Restart: time ~0, particles at spawn, bloom authored, runtime layer empty, a scene edit stays',
  { tag: TIMING },
  async ({ hook }) => {
    test.setTimeout(180_000);
    const { editor, page } = hook;
    await expect.poll(async () => (await state(editor))?.origin, { timeout: 30_000 }).toBeTruthy();
    const authored = await post(hook);
    // the particles swirl away from the spawn, then hold there
    const r1 = await hook.apply(BASE_GLSL);
    expect(r1.status).toBe('applied');
    await hook.waitFrames(120);
    const r2 = await hook.apply(FREEZE_GLSL);
    expect(r2.status).toBe('applied');
    await hook.waitFrames(5);
    expect(await offSpawn(hook)).toBeGreaterThan(0.05);
    // a live move (the MIDI / palette path), the clock running, a scene edit, a runtime entity
    await palette(hook, 'bloom.intensity 4');
    await expect.poll(async () => (await post(hook))['bloom.intensity']).toBe(4);
    expect(authored['bloom.intensity']).not.toBe(4);
    await editor.evaluate(() =>
      window.__renderRiffTest!.scene!.apply!([
        { op: 'set', id: 'sun', path: ['transform', 't'], value: [0.25, 3, 0.5] },
      ]),
    );
    await editor.evaluate(
      (e) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [e] }], 'runtime'),
      spark,
    );
    await expect
      .poll(async () => (await state(page))?.runtime.entities.map((e) => e.id))
      .toEqual([spark.id]);
    expect(await hostTime(hook)).toBeGreaterThan(1);
    const steps = (await state(editor))!.undoDepth!;
    // the palette lists the command (not run here: the header button is)
    await editor.locator('.cm-content').click();
    await editor.keyboard.press('Control+K');
    await editor.getByTestId('palette-input').fill('scene.restart');
    await expect(editor.getByTestId('palette-row').first()).toHaveAttribute(
      'data-id',
      'scene.restart',
    );
    await editor.keyboard.press('Escape');
    await expect(editor.getByTestId('palette')).toBeHidden();

    // --- Restart from the header, host tick intervals sampled around it --------------------------
    // (TS10: the sampling and its budget assert only when timingOn(), apps/desktop/e2e/perf.ts)
    const timing = timingOn();
    if (timing) {
      await markRestartAsk(editor);
      await traceStart(page);
    }
    const sampled = timing ? ticksAndReset(page, 1500) : null;
    if (timing) await page.waitForTimeout(300);
    await editor.getByTestId('header-restart').click();
    await expect.poll(() => hostTime(hook), { timeout: 5_000 }).toBeLessThan(0.5);
    await expect.poll(() => offSpawn(hook), { timeout: 5_000 }).toBeLessThan(1e-4);
    expect((await post(hook))['bloom.intensity']).toBe(authored['bloom.intensity']);
    // the runtime layer is gone in the editor and in the output's mirror
    await expect.poll(async () => (await state(editor))?.runtime.entities.length).toBe(0);
    await expect.poll(async () => (await state(page))?.runtime.entities.length).toBe(0);
    // the scene edit made before (in Edit: authored) is still there, nothing reloaded
    const sun = (await state(editor))!.scene.entities.find((e) => e.id === 'sun')!;
    expect(sun.transform.t).toEqual([0.25, 3, 0.5]);
    expect((await state(page))!.scene.entities.find((e) => e.id === 'sun')!.transform.t).toEqual([
      0.25, 3, 0.5,
    ]);
    // P404: now playing: undo covers only the Play-time edits (none yet); Stop brings the Edit
    // history back (checked at the end)
    expect((await state(editor))!.undoDepth).toBe(0);
    expect(await editor.evaluate(() => window.__renderRiffPlay!.state().mode)).toBe('play');
    const line = hook.consoleLog.find((l) => l.includes('scene.restart (play)'));
    expect(line, 'the engine logs the restart').toBeTruthy();
    console.log(`[c403] ${line}`);
    // the clock runs again from 0
    await hook.waitFrames(30);
    expect(await hostTime(hook)).toBeGreaterThan(0.1);

    // frame continuity (F407 classification: the vsyncs an interval spans)
    if (sampled) {
      const sample = await sampled;
      const trace = await traceStop(page);
      const iv = intervalsOfTicks(sample.ticks).map((x) => x.ms);
      const { vsync, over, twoVsync } = classifyVsyncs(iv);
      console.log(
        `[c403] restart intervals: n ${iv.length}, vsync ${vsync.toFixed(2)} ms, max ${Math.max(...iv).toFixed(1)} ms, 2 vsync ${twoVsync.length} ${JSON.stringify(twoVsync.map((x) => +x.toFixed(1)))}, over 2 vsync ${over.length} ${JSON.stringify(over.map((x) => +x.toFixed(1)))}`,
      );
      const rf = await restartFrames(hook, sample, vsync, trace);
      console.log(
        `[c403] restart over 2 vsync: in the restart ${rf.failing.length}, outside ${rf.outside.length} ${JSON.stringify(describeOutside(rf.outside, rf.t0))}; ${rf.note}`,
      );
      expect(
        describeOutside(rf.failing, rf.t0),
        `host tick intervals spanning more than 2 vsync (${vsync.toFixed(2)} ms) from the click to ${RESTART_AFTER_FRAMES} frames after the restart`,
      ).toEqual([]);
    }
    // P404: Stop brings the Edit history back (no undo step was added by the restart)
    await stopPlay(hook);
    expect((await state(editor))!.undoDepth).toBe(steps);
    await hook.apply(BASE_GLSL);
  },
);

test('Restart: the header button is >= 32 px tall in Show and runs from the Show layout too', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  const b = (await editor.getByTestId('header-restart').boundingBox())!;
  expect(b.height).toBeGreaterThanOrEqual(32);
  await expect(editor.getByTestId('header-restart')).toHaveText('⟲ Restart');
  await hook.waitFrames(60);
  await editor.getByTestId('header-restart').click();
  await expect.poll(() => hostTime(hook), { timeout: 5_000 }).toBeLessThan(0.5);
  await toLayout(editor, 'production');
  const p = (await editor.getByTestId('header-restart').boundingBox())!;
  expect(p.height).toBeGreaterThanOrEqual(24);
});

test(
  'Restart with the stage-3 view open (Mod+Alt+R): the Orbit params back to their defaults, the Game view at the start pose',
  { tag: TIMING },
  async ({ hook }) => {
    test.setTimeout(120_000);
    const { editor, page } = hook;
    // P404: the Orbit (and so the drag below) runs only in Play. The previous test leaves the app
    // playing (its Restart from Edit = Play), but this one must not depend on it (run alone, or
    // after a retry on a fresh app, it starts in Edit and the drag would move nothing)
    await play(hook);
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const eye = async () => {
      const c = await page.evaluate(() => window.__renderRiffStage3!.gameCamera());
      return c ? [c[12]!, c[13]!, c[14]!] : [Infinity, Infinity, Infinity]; // no frame yet
    };
    const y = (DEFAULT_ORBIT.yaw * Math.PI) / 180;
    const p = (DEFAULT_ORBIT.pitch * Math.PI) / 180;
    const d = DEFAULT_ORBIT.distance;
    // Q90: the default Orbit around the world origin
    const start = [d * Math.cos(p) * Math.sin(y), d * Math.sin(p), d * Math.cos(p) * Math.cos(y)];
    const off = async () => {
      const e = await eye();
      return Math.hypot(e[0]! - start[0]!, e[1]! - start[1]!, e[2]! - start[2]!);
    };
    await expect.poll(off, { timeout: 15_000 }).toBeLessThan(1e-3);
    // the Game view drag writes the Main Camera's Orbit params (C402)
    const canvas = (await page.locator('canvas').first().boundingBox())!;
    const c0 = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    await page.mouse.move(c0.x, c0.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(c0.x + 15 * i, c0.y);
    await page.mouse.up();
    await expect.poll(off).toBeGreaterThan(0.5);
    const timing = timingOn(); // TS10: sampling + budget assert only when on (e2e/perf.ts)
    if (timing) {
      await markRestartAsk(editor);
      await traceStart(page);
    }
    const sampled = timing ? ticksAndReset(page, 600) : null;
    if (timing) await page.waitForTimeout(200);
    await editor.keyboard.press('ControlOrMeta+Alt+R'); // the key works in the editor
    await expect.poll(off, { timeout: 5_000 }).toBeLessThan(1e-3);
    if (sampled) {
      const sample = await sampled;
      const trace = await traceStop(page);
      const iv = intervalsOfTicks(sample.ticks).map((x) => x.ms);
      const { vsync, over, twoVsync } = classifyVsyncs(iv);
      console.log(
        `[c403] restart (stage 3 open) intervals: n ${iv.length}, vsync ${vsync.toFixed(2)} ms, max ${Math.max(...iv).toFixed(1)} ms, 2 vsync ${twoVsync.length} ${JSON.stringify(twoVsync.map((x) => +x.toFixed(1)))}, over 2 vsync ${JSON.stringify(over.map((x) => +x.toFixed(1)))}`,
      );
      console.log(`[c403] ${hook.consoleLog.filter((l) => l.includes('scene.restart')).at(-1)}`);
      const rf = await restartFrames(hook, sample, vsync, trace);
      console.log(
        `[c403] restart (stage 3 open) over 2 vsync: in the restart ${rf.failing.length}, outside ${rf.outside.length} ${JSON.stringify(describeOutside(rf.outside, rf.t0))}; ${rf.note}`,
      );
      expect(
        describeOutside(rf.failing, rf.t0),
        `host tick intervals spanning more than 2 vsync (${vsync.toFixed(2)} ms) from Mod+Alt+R to ${RESTART_AFTER_FRAMES} frames after the restart`,
      ).toEqual([]);
    }
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  },
);
