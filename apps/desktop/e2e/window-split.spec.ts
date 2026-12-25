// T411 (decision 0011 #2; plan A11 / A12): the output window and the editor window are two
// renderer processes linked by a MessagePort.
//  - A11: an editor long task (200 ms busy loop every 1 s for 10 s) does not stall the output:
//    output frame-interval p95 changes < 1 ms and no interval spans more than 2 vsync (counted in vsyncs, Q96)
//    while an editor busy run (+ 50 ms) is going on (decision 0026: intervals outside them are logged).
//  - A12: reloading / crashing the editor does not stop the output (its frame counter keeps
//    advancing, params unchanged) and the editor gets the running sources back; reloading the
//    output restores it from last-good and the editor links again.
//  - RV02 (A12 for Play): an editor reload / crash while playing keeps the output in Play (the
//    override stays, nothing restarts) and the reloaded editor adopts that Play; an output reload
//    while playing rejoins the editor's Play and last-good never takes the override as authored.
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import {
  BASE_GLSL,
  FAST_GLSL,
  expect,
  lastGoodFileOf,
  launchApp,
  test,
  type Hook,
} from './fixtures';
import { PANIC_BYPASS_PLAYWRIGHT } from '../src/shared/panic-keys';
import { activateTab, chooseOption, expectSelected, openSettings, toLayout } from './ui';
import { attributeOverVsyncs, classifyVsyncs, intervalsOfTicks } from '../../../scripts/vsync.mjs';
import { alignClocks, describeOutside } from './frame-attribution';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

const FREE_FN = 'free-particles.acceleration';

test.describe.configure({ mode: 'serial' });

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const pct = (xs: number[], p: number) => {
  const s = sorted(xs);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
};
const summary = (xs: number[]) => ({
  n: xs.length,
  median: +pct(xs, 0.5).toFixed(3),
  p95: +pct(xs, 0.95).toFixed(3),
  max: +Math.max(...xs).toFixed(3),
});

/** Host tick intervals of the output window over `ms` (ms). */
const intervals = (output: Page, ms: number): Promise<number[]> =>
  output.evaluate((m) => window.__renderRiffTest!.timing.intervals(m), ms);

/** Apply through the editor's protocol request (so the output side records it as live / last-good). */
const applyFromEditor = (h: Hook, text: string) =>
  h.editor.evaluate(([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!), [
    FREE_FN,
    text,
  ] as const);

/** Decision 0026: an editor busy run's time runs on this long after the run ends (ms). */
const A11_TAIL_MS = 50;

const waitHook = (p: Page) =>
  p.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90_000 });

test('A11: an editor long task (200 ms every 1 s, 10 s) does not stall the output frames @perf', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { page: output, editor } = hook;
  await hook.waitFrames(30);
  const base = await intervals(output, 10_000);
  const streams = () =>
    output.evaluate(() => {
      const h = window.__renderRiffTest!;
      const pick = (
        s: { open: boolean; sent: number; dropped: number; acked: number } | undefined,
      ) => (s ? { open: s.open, sent: s.sent, dropped: s.dropped, acked: s.acked } : null);
      return { scene: pick(h.sceneTab?.stats()), game: pick(h.gameTab?.stats()) };
    });
  const streamsBefore = await streams();
  // CS03: long tasks of the output's main thread over the busy window (to tell an output-side stall
  // from a compositor / GPU one when an interval is long)
  await output.evaluate(() => {
    const w = window as unknown as {
      __longTasks: Array<[number, number]>;
      __lt?: PerformanceObserver;
    };
    w.__longTasks = [];
    w.__lt = new PerformanceObserver((l) => {
      for (const e of l.getEntries())
        w.__longTasks.push([performance.timeOrigin + e.startTime, e.duration]);
    });
    w.__lt.observe({ type: 'longtask' });
  });
  // the editor's main thread is blocked 200 ms out of every second (each run recorded as wall-clock [start, end])
  await editor.evaluate(() => {
    const w = window as unknown as {
      __busy?: ReturnType<typeof setInterval>;
      __busyRuns: Array<[number, number]>;
    };
    w.__busyRuns = [];
    w.__busy = setInterval(() => {
      const t = performance.now();
      while (performance.now() - t < 200) {
        /* busy */
      }
      w.__busyRuns.push([performance.timeOrigin + t, performance.timeOrigin + performance.now()]);
    }, 1000);
  });
  const busyTicks = await output.evaluate((m) => window.__renderRiffTest!.timing.ticks(m), 10_000);
  const busy = busyTicks.slice(1).map((x, i) => x - busyTicks[i]!);
  const busyRuns = await editor.evaluate(() => {
    const w = window as unknown as {
      __busy?: ReturnType<typeof setInterval>;
      __busyRuns: Array<[number, number]>;
    };
    clearInterval(w.__busy);
    return w.__busyRuns;
  });
  const runs = busyRuns.length;
  // the busy runs are on the editor's wall clock: shift them to the output's (decision 0026)
  const clock = await alignClocks(output, editor);
  const busyRunsOut = busyRuns.map(([a, b]) => [a - clock.offset, b - clock.offset] as const);
  const streamsAfter = await streams();
  const outputLongTasks = await output.evaluate(() => {
    const w = window as unknown as {
      __longTasks: Array<[number, number]>;
      __lt?: PerformanceObserver;
    };
    w.__lt?.disconnect();
    return w.__longTasks;
  });
  // control: the same long task ON the output page does show up (the measurement can see a stall)
  const control = await output.evaluate(async () => {
    const h = window.__renderRiffTest!;
    const p = h.timing.intervals(2500);
    await new Promise((r) => setTimeout(r, 1000));
    const t = performance.now();
    while (performance.now() - t < 200) {
      /* busy */
    }
    return p;
  });
  const vsync = pct(base, 0.5);
  const { over: long, twoVsync } = classifyVsyncs(busy, vsync);
  console.log(
    `[window-split] A11 vsync ${vsync.toFixed(3)} ms, editor busy runs ${runs}; base ${JSON.stringify(summary(base))} busy ${JSON.stringify(summary(busy))} p95 delta ${(pct(busy, 0.95) - pct(base, 0.95)).toFixed(3)} ms, intervals of 2 vsync: ${twoVsync.length} ${JSON.stringify(twoVsync.map((x) => +x.toFixed(1)))}, over 2 vsync (3+ spanned): ${long.length} ${JSON.stringify(long.map((x) => +x.toFixed(1)))}; control (busy on the output page) max ${Math.max(...control).toFixed(1)} ms`,
  );
  // CS03: where each interval of 2+ vsync sits: ms after the start of the nearest editor busy run
  // (0..200 = inside it) and the output long tasks overlapping it
  const t0 = busyTicks[0]!;
  const slow = busy
    .map((x, i) => ({ ms: +x.toFixed(1), end: busyTicks[i + 1]! }))
    .filter((x) => x.ms > 1.5 * vsync)
    .map(({ ms, end }) => {
      const start = end - ms;
      const near = busyRunsOut.reduce((best, r) =>
        Math.abs(start - r[0]) < Math.abs(start - best[0]) ? r : best,
      );
      return {
        ms,
        at: +(start - t0).toFixed(0),
        sinceBusyStart: near ? +(start - near[0]).toFixed(0) : null,
        outputLongTasks: outputLongTasks
          .filter(([s0, d]) => s0 < end && s0 + d > start)
          .map(([s0, d]) => [+(s0 - start).toFixed(0), +d.toFixed(0)]),
      };
    });
  console.log(
    `[window-split] A11 slow intervals ${JSON.stringify(slow)}; editor tab streams before ${JSON.stringify(streamsBefore)} after ${JSON.stringify(streamsAfter)}; output long tasks during busy ${outputLongTasks.length} ${JSON.stringify(outputLongTasks.map(([s0, d]) => [+(s0 - t0).toFixed(0), +d.toFixed(0)]))}`,
  );
  expect(runs).toBeGreaterThanOrEqual(8);
  expect(Math.max(...control)).toBeGreaterThan(150);
  expect(Math.abs(pct(busy, 0.95) - pct(base, 0.95))).toBeLessThan(1);
  // decision 0026: an interval spanning 3+ vsyncs fails only when it overlaps a busy run (+ 50 ms);
  // the action times are widened by the clock alignment's error bound (stricter, not looser)
  const actions = busyRunsOut.map(([s0, e0]): [number, number] => [
    s0 - clock.err,
    e0 + A11_TAIL_MS + clock.err,
  ]);
  const { failing, outside } = attributeOverVsyncs(intervalsOfTicks(busyTicks), actions, vsync);
  console.log(
    `[window-split] A11 over 2 vsync: in busy runs ${failing.length}, outside ${outside.length} ${JSON.stringify(describeOutside(outside, t0))}; editor clock offset ${clock.offset.toFixed(2)} ms (+-${clock.err.toFixed(2)})`,
  );
  expect(
    describeOutside(failing, t0),
    `host tick intervals spanning more than 2 vsync (${vsync.toFixed(2)} ms) during an editor busy run (+ ${A11_TAIL_MS} ms)`,
  ).toEqual([]);
});

test('A12: reloading the editor keeps the output running, params unchanged; the editor gets the sources back', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const { page: output, editor } = h;
    expect((await applyFromEditor(h, FAST_GLSL)).status).toBe('applied');
    await output.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({ 'bloom.intensity': 2.5, 'tonemap.mode': 'neutral' }),
    );
    const postBefore = await output.evaluate(() =>
      window.__renderRiffTest!.graph.failure.postValues(),
    );
    const revBefore = (await h.stats()).computeRevision;
    const f0 = (await h.stats()).frames;

    const during = intervals(output, 5000);
    await editor.reload();
    await waitHook(editor);
    const iv = await during;
    const f1 = (await h.stats()).frames;
    console.log(
      `[window-split] A12 editor reload: output frames ${f0} -> ${f1}, intervals ${JSON.stringify(summary(iv))}`,
    );
    expect(f1 - f0).toBeGreaterThan(100);
    expect(Math.max(...iv)).toBeLessThan(100);
    expect(
      await output.evaluate(() => window.__renderRiffTest!.graph.failure.postValues()),
    ).toEqual(postBefore);
    expect((await h.stats()).computeRevision).toBe(revBefore);

    // the reloaded editor shows the code the output runs (unsaved: the file still has the old text)
    await expect
      .poll(() => editor.evaluate((id) => window.__renderRiffTest!.functions!.text(id), FREE_FN), {
        timeout: 20_000,
      })
      .toBe(FAST_GLSL);
    expect(await editor.evaluate(() => window.__renderRiffTest!.functions!.dirty())).toContain(
      FREE_FN,
    );
    await expect(editor.locator('.cm-content')).toContainText('* 4.0');
    // and its input reaches the output again (forwarded key; the output never had focus)
    const panic = () => output.evaluate(() => window.__renderRiffTest!.graph.failure.stats().panic);
    await editor.keyboard.press(PANIC_BYPASS_PLAYWRIGHT);
    await expect.poll(panic).toBe('bypass');
    await editor.keyboard.press(PANIC_BYPASS_PLAYWRIGHT);
    await expect.poll(panic).toBe('off');
    expect((await applyFromEditor(h, BASE_GLSL)).status).toBe('applied');
  } finally {
    await app.close();
  }
});

test('A12: an editor crash keeps the output running; main reloads the editor and it links again', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const output = h.page;
    expect((await applyFromEditor(h, FAST_GLSL)).status).toBe('applied');
    const f0 = (await h.stats()).frames;
    const during = intervals(output, 5000);
    await h.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('role=editor'),
      );
      w!.webContents.forcefullyCrashRenderer();
    });
    const iv = await during;
    const f1 = (await h.stats()).frames;
    console.log(
      `[window-split] A12 editor crash: output frames ${f0} -> ${f1}, intervals ${JSON.stringify(summary(iv))}`,
    );
    expect(f1 - f0).toBeGreaterThan(100);
    expect(Math.max(...iv)).toBeLessThan(100);
    // main reloads the crashed editor; it gets the running source back and can apply again.
    // (Playwright's page object stays "crashed" after the renderer is replaced: drive the
    // reloaded page through main's webContents instead.)
    const inEditor = (js: string) =>
      h.app.evaluate(async ({ BrowserWindow }, code) => {
        const w = BrowserWindow.getAllWindows().find((x) =>
          x.webContents.getURL().includes('role=editor'),
        );
        if (!w || w.webContents.isCrashed() || w.webContents.isLoading()) return null;
        return (await w.webContents.executeJavaScript(code)) as unknown;
      }, js);
    await expect
      .poll(
        () =>
          inEditor(
            `window.__renderRiffTest?.functions?.text(${JSON.stringify(FREE_FN)}) ?? null`,
          ).catch(() => null),
        { timeout: 60_000, intervals: [500] },
      )
      .toBe(FAST_GLSL);
    const r = (await inEditor(
      `window.__renderRiffTest.functions.apply(${JSON.stringify(FREE_FN)}, ${JSON.stringify(BASE_GLSL)})`,
    )) as { status: string };
    expect(r.status).toBe('applied');
    expect(h.consoleLog.join('\n')).not.toContain('[engine] command');
  } finally {
    await app.close();
  }
});

const sceneState = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const RV02_CUBE: Entity = testEntity({
  id: 'rv02-cube',
  name: 'Cube',
  parent: null,
  transform: { t: [1, 0.5, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0.2, 0.2] },
  components: [],
});
const cubeT = async (p: Page) =>
  (await sceneState(p))?.scene.entities.find((e) => e.id === RV02_CUBE.id)?.transform.t ?? null;
const outputPlaying = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.play!.playing());
const restarts = (h: Hook) =>
  h.consoleLog.filter((l) => l.includes('[engine] scene.restart (')).length;

/** Edit: add the cube (autosaved); Play Standalone; move it (the override). */
async function playWithOverride(h: Hook): Promise<void> {
  const { editor, page: output } = h;
  await expect
    .poll(async () => (await sceneState(editor))?.origin, { timeout: 30_000 })
    .toBeTruthy();
  await editor.evaluate(
    (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }] as never),
    RV02_CUBE,
  );
  await expect.poll(() => cubeT(output)).toEqual([1, 0.5, 0]);
  await output.waitForTimeout(1500); // autosaved + last-good saved with the authored cube
  await editor.getByTestId('header-standalone').click();
  await expect.poll(() => outputPlaying(h)).toBe(true);
  await editor.evaluate(
    (id) =>
      window.__renderRiffTest!.scene!.apply!([
        { op: 'set', id, path: ['transform', 't'], value: [-2, 1, 3] },
      ] as never),
    RV02_CUBE.id,
  );
  await expect.poll(() => cubeT(output)).toEqual([-2, 1, 3]);
}

test('RV02 (A12, Play): reloading the editor while playing keeps the output in Play; the editor adopts it', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const { page: output, editor } = h;
    await playWithOverride(h);
    const r0 = restarts(h);
    const log0 = h.consoleLog.length;
    const f0 = (await h.stats()).frames;
    await editor.reload();
    await waitHook(editor);
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffPlay?.state() ?? null), {
        timeout: 30_000,
      })
      .toEqual({ mode: 'play', target: 'standalone' });
    await expect(editor.locator('main')).toHaveAttribute('data-playing', 'true');
    // the output never left Play: the override is still there, nothing restarted
    expect(await outputPlaying(h)).toBe(true);
    await expect.poll(() => cubeT(editor), { timeout: 20_000 }).toEqual([-2, 1, 3]);
    await output.waitForTimeout(500);
    expect(await cubeT(output)).toEqual([-2, 1, 3]);
    expect(restarts(h)).toBe(r0);
    expect((await h.stats()).frames - f0).toBeGreaterThan(30);
    expect(h.consoleLog.slice(log0).join('\n')).not.toContain('[engine] play.set: Edit');
    // Stop from the reloaded editor: the authored cube is back in both windows
    await editor.getByTestId('header-stop').click();
    await expect.poll(() => outputPlaying(h)).toBe(false);
    await expect.poll(() => cubeT(output)).toEqual([1, 0.5, 0]);
    expect(await cubeT(editor)).toEqual([1, 0.5, 0]);
  } finally {
    await app.close();
  }
});

test("RV02 (A12, Play): reloading the output while playing rejoins the editor's Play; last-good keeps the authored scene", async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const { page: output, editor } = h;
    await playWithOverride(h);
    await output.reload();
    await waitHook(output);
    await output.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    await expect.poll(() => outputPlaying(h), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => cubeT(output), { timeout: 20_000 }).toEqual([-2, 1, 3]);
    expect(await editor.evaluate(() => window.__renderRiffPlay!.state())).toEqual({
      mode: 'play',
      target: 'standalone',
    });
    // a last-good save while playing (> 1 s) keeps the authored cube, never the override
    await output.waitForTimeout(2500);
    const lastGood = JSON.parse(
      await readFile(lastGoodFileOf(app.userData, h.sketchRoot), 'utf8'),
    ) as {
      scene?: { scene: { entities: Entity[] } };
    };
    const saved = lastGood.scene?.scene.entities.find((e) => e.id === RV02_CUBE.id);
    expect(saved?.transform.t).toEqual([1, 0.5, 0]);
  } finally {
    await app.close();
  }
});

test('reloading the output restores it from last-good; the editor links to the new page', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const { page: output, editor } = h;
    expect((await applyFromEditor(h, FAST_GLSL)).status).toBe('applied');
    await output.evaluate(() => window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false }));
    // the value reaches main's session memory within a HUD tick (P403)
    await output.waitForTimeout(1500);
    await output.reload();
    await waitHook(output);
    await output.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    await expect
      .poll(async () => (await h.stats()).computeRevision, { timeout: 30_000 })
      .not.toBeNull();
    expect(
      (await output.evaluate(() => window.__renderRiffTest!.graph.failure.postValues()))[
        'bloom.enabled'
      ],
    ).toBe(false); // P403: the live value came back with the new output page (app still running)
    expect(h.consoleLog.join('\n')).toContain('last-good restored: 1 sources');
    // the editor (not reloaded) talks to the new output page
    const r = await applyFromEditor(h, BASE_GLSL);
    expect(r.status).toBe('applied');
    await toLayout(editor, 'production'); // U06: the Inspector is in Production (own app instance)
    // P403: the volume's authored value (on) shows with the resumed live override row (off)
    await openSettings(editor);
    await editor.getByTestId('inspector-post-volume-select').click();
    await expect(editor.getByTestId('inspector-post-bloom-enabled')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(editor.getByTestId('inspector-post-bloom-enabled-live')).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('OUT1: a closed output window comes back from Window > Output Window; the editor links again', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    expect((await applyFromEditor(h, FAST_GLSL)).status).toBe('applied');
    // the user closes the output window (its traffic light): the Scene / Game views show
    // "Output not running" and the editor refuses applies until an output page is linked again
    await h.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((x) => x.webContents.getURL().includes('role=output'))!
        .close();
    });
    await expect
      .poll(
        () =>
          applyFromEditor(h, BASE_GLSL).then(
            (r) => r.status,
            () => 'refused',
          ),
        {
          timeout: 10_000,
        },
      )
      .not.toBe('applied');
    // the menu item that shows / hides the output window creates it again
    await h.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()!.getMenuItemById('output-window')!.click();
    });
    await expect
      .poll(
        () =>
          applyFromEditor(h, BASE_GLSL).then(
            (r) => r.status,
            () => 'refused',
          ),
        {
          timeout: 60_000,
          intervals: [500],
        },
      )
      .toBe('applied');
    // the editor saw the new link (not only an apply queued for the old one)
    await expect
      .poll(() => h.consoleLog.filter((l) => l.includes('linked to the output window')).length, {
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(2);
  } finally {
    await app.close();
  }
});

test('OUT2: the Scene view shows "Start output" after the output window is closed; pressing it brings the picture back', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    expect((await applyFromEditor(h, FAST_GLSL)).status).toBe('applied');
    await toLayout(h.editor, 'production');
    await activateTab(h.editor, 'Scene view');
    const view = h.editor.getByTestId('scene-view');
    const closeOutput = () =>
      h.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((x) => x.webContents.getURL().includes('role=output'))!
          .close();
      });
    await closeOutput();
    await expect(view).toHaveAttribute('data-status', 'unlinked', { timeout: 30_000 });
    // no layout shift: the button is part of the empty state, not added later
    const button = h.editor.getByTestId('start-output');
    await expect(button).toHaveText('Start output');
    await button.click();
    await expect(view).not.toHaveAttribute('data-status', 'unlinked', { timeout: 60_000 });
    await expect(h.editor.getByTestId('start-output')).toHaveCount(0);
    await expect
      .poll(
        () =>
          applyFromEditor(h, BASE_GLSL).then(
            (r) => r.status,
            () => 'refused',
          ),
        { timeout: 60_000, intervals: [500] },
      )
      .toBe('applied');

    // SH1: the Settings' output controls follow a close, and each of them opens the window again
    await openSettings(h.editor);
    const shown = h.editor.getByTestId('placement-window');
    const fullscreen = h.editor.getByTestId('placement-fullscreen');
    const outputVisible = () =>
      h.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (x) => x.webContents.getURL().includes('role=output') && x.isVisible(),
        ),
      );
    for (const open of [
      () => shown.click(), // one click, not two
      () => chooseOption(h.editor, 'placement-select', 'display:0'),
      () => fullscreen.click(),
    ]) {
      await expect(shown).toHaveAttribute('aria-checked', 'true');
      await closeOutput();
      await expect(shown).toHaveAttribute('aria-checked', 'false');
      expect(await outputVisible()).toBe(false);
      await open();
      await expect.poll(outputVisible, { timeout: 30_000 }).toBe(true);
      await expect(shown).toHaveAttribute('aria-checked', 'true');
      await expect(view).not.toHaveAttribute('data-status', 'unlinked', { timeout: 60_000 });
    }
    await expect(fullscreen).toHaveAttribute('aria-pressed', 'true');
    await expectSelected(h.editor, 'placement-select', 'display:0'); // kept over the closes
  } finally {
    await app.close();
  }
});
