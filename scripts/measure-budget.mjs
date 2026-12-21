// npm run measure:budget [-- --seconds 30] [--warmup 5] [--rows a,b,c,d,s] [--no-build]
//                          [--clip FILE.rrclip] [--no-doc]
// Stage-4 frame budget (T413, acceptance A6; judging logic revised T424, 2026-11-28). Runs the built e2e app (test hooks on, background
// mode, through the LSUIElement Electron copy; two windows, the engine hooks live on the OUTPUT
// page) with a clip looping and the PointCloud + Voxels + Trails lanes at full Throttle, then
// measures one configuration (row) after another: WARMUP s of warm-up, SECONDS s of sampling.
//
// Rows (all 1920x1080 render resolution unless noted):
//   a  3 lanes + bloom + tonemap (post on)            the A6 main row
//   b  the same with post off (bloom off, tonemap none)
//   c  scene monitor open (960x540, half rate), post on
//   d  4K render resolution, post on                  reference only
//   e  3 lanes + the free-particles lane (1M) at full Throttle, post on   reference only (opt-in)
//   g  row a with the Render Graph panel shown (F3-7: `graph.describe` at 2 Hz in the editor, output side
//      unchanged). Reference, opt-in; compare with row a of the same run (`--rows a,g --no-doc`). Also
//      reports the editor page's long tasks, rAF rate and describe rate per row.
//   l  row a with the T414 deferred lighting pass off (G-buffer still written)   reference only (opt-in)
//   m  row c with the deferred lighting pass off                                 reference only (opt-in)
//   n  row a with the T415 directional shadow off (`shadow.enabled` false)         reference only (opt-in)
//   o  row c with the directional shadow off                                       reference only (opt-in)
//   p  row a + one T416 SDF object (default sphere map, 1 m radius, 3 m ahead)     reference only (opt-in)
//   q  row p with the SDF real-depth early-out off                                 reference only (opt-in)
//   s  stage 3 closed: the stage-1 view alone (1M particle draw + its own post chain)
// Default rows: a,b,c,d,s.
//
// A6 (revised): rows a and c are judged, row s is the baseline (same run), the others are reference.
//   interval p95 <= row s interval p95 + 0.5 ms; 0 intervals over 2 vsync; GPU busy p95 <= vsync / 2
//   (row a only; row c reports it); frame span is recorded, not judged. Judged rows and the baseline
//   sample at least 30 s of intervals (budget-verdict.mjs holds the pure verdict function).
// GPU busy (ms per frame) = p95 of the per-moment sum of the three lanes' compute passes
//   (pointcloud + voxels + trails, GPU timestamps, ~4 Hz rolling-mean series) + the median GPU time of
//   the post chain (graph.postTiming, render passes from the end of the scene pass to after grade, the
//   game view's resolution). NOT included: the lanes' and the stage-1 view's draw passes (their
//   timestamps over-count 9-10x on Apple GPUs, so the frame span is recorded instead).
//
// Per row: frame span (submit -> onSubmittedWorkDone of the one graph submit), wall time (rAF
// frame timestamp -> GPU done), frame interval (distinct rAF timestamps) against vsync, intervals
// spanning 3+ vsyncs (Q96; 2-vsync ones counted separately), the lanes' compute ms (timestamp-query, sampled from the VFX HUD stats) and the
// post chain's GPU time alone (graph.postTiming). Writes docs/references/stage4-budget.md and
// out/measure/stage4-budget-<stamp>.json. The clip is the synthetic demo clip unless --clip.
//
// Not measurable from outside the app (no hook yet): stage 3 with the stage-1 view hidden while
// stage 3 stays open. Row s gives the stage-1 view's own cost; the stage-3 share is read as the
// difference, which is indicative only (GPU work does not add up exactly).
/* global window, document, performance, PerformanceObserver, requestAnimationFrame, setTimeout, GPUQueue -- used inside page.evaluate (browser context) */
import console from 'node:console';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { cpus, loadavg, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { URL } from 'node:url';
import { register } from 'tsx/esm/api';
import { _electron as electron } from '@playwright/test';
import { electronBgExecutable } from './electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from './e2e-launch.mjs';
import { judgeRow, TARGET } from './budget-verdict.mjs';
import { classifyVsyncs } from './vsync.mjs';

const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const seconds = Number(opt('--seconds', 30));
const warmup = Number(opt('--warmup', 5));
const clipArg = opt('--clip', null);
const wantRows = opt('--rows', 'a,b,c,d,s').split(',');

// A6 targets: scripts/budget-verdict.mjs (TARGET, judgeRow).

const ROWS = [
  {
    id: 'a',
    name: '(a) 3 lanes + bloom + tonemap',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    judged: true,
  },
  { id: 'b', name: '(b) post off', post: false, res: '1080p', scene: false, stage3: true },
  {
    id: 'c',
    name: '(c) scene monitor open (960x540, half rate)',
    post: true,
    res: '1080p',
    scene: true,
    stage3: true,
    judged: true,
    judgeGpu: false,
  },
  {
    id: 'd',
    name: '(d) 4K render resolution (reference)',
    post: true,
    res: '4k',
    scene: false,
    stage3: true,
    reference: true,
  },
  {
    id: 'e',
    name: '(e) + free particles 1M (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    free: true,
    reference: true,
  },
  {
    id: 'g',
    name: '(g) row a with the Render Graph panel shown (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    rgPanel: true,
    reference: true,
  },
  {
    id: 'l',
    name: '(l) row a with the deferred lighting pass off (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    lightingOff: true,
    reference: true,
  },
  {
    id: 'm',
    name: '(m) row c with the deferred lighting pass off (reference)',
    post: true,
    res: '1080p',
    scene: true,
    stage3: true,
    lightingOff: true,
    reference: true,
  },
  {
    id: 'n',
    name: '(n) row a with the directional shadow off (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    shadowOff: true,
    reference: true,
  },
  {
    id: 'o',
    name: '(o) row c with the directional shadow off (reference)',
    post: true,
    res: '1080p',
    scene: true,
    stage3: true,
    shadowOff: true,
    reference: true,
  },
  {
    id: 'p',
    name: '(p) row a + one SDF object (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    sdf: true,
    reference: true,
  },
  {
    id: 'q',
    name: '(q) row p with the SDF early-out off (reference)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: true,
    sdf: true,
    sdfEarlyOut: false,
    reference: true,
  },
  {
    id: 's',
    name: '(s) stage-1 view alone (stage 3 closed)',
    post: true,
    res: '1080p',
    scene: false,
    stage3: false,
    reference: true,
    baseline: true,
  },
].filter((r) => wantRows.includes(r.id));

const sysctl = (k) => {
  try {
    return execFileSync('sysctl', ['-n', k], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};

if (!flag('--no-build')) {
  console.log('[budget] building the e2e app (test hooks on)');
  execFileSync('npm', ['run', 'build:e2e', '-w', '@render-riff/desktop', '--silent'], {
    cwd: root,
    stdio: 'ignore',
  });
}

const userData = mkdtempSync(join(tmpdir(), 'render-riff-budget-'));
mkdirSync(join(userData, 'recordings'), { recursive: true });
const clipPath = join(userData, 'recordings', 'demo.rrclip');
if (clipArg) copyFileSync(clipArg, clipPath);
else {
  register();
  const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');
  writeFileSync(clipPath, await generateDemoClip());
}

const stats = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, median: null, p95: null, max: null, mean: null };
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    n: s.length,
    median: q(0.5),
    p95: q(0.95),
    max: s[s.length - 1],
    mean: s.reduce((a, b) => a + b, 0) / s.length,
  };
};

/** In the output page (once): record rAF ticks and the submit -> done of the last onSubmittedWorkDone per tick. */
function installProbe(page) {
  return page.evaluate(() => {
    if (window.__budgetProbe) return;
    const p = { ticks: [], frames: [], tickTs: 0, tickIdx: -1, inTick: false, last: null };
    const origRaf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      origRaf((ts) => {
        if (ts !== p.tickTs) {
          p.tickTs = ts;
          p.tickIdx++;
          p.ticks.push(ts);
        }
        p.inTick = true;
        try {
          cb(ts);
        } finally {
          p.inTick = false;
        }
      });
    const origDone = GPUQueue.prototype.onSubmittedWorkDone;
    GPUQueue.prototype.onSubmittedWorkDone = function () {
      const promise = origDone.call(this);
      if (p.inTick) {
        const t0 = performance.now();
        const rec = { tick: p.tickIdx, ts: p.tickTs, span: null, wall: null };
        // the last call inside a tick is the one after the graph submit: replace an earlier one
        if (p.last && p.last.tick === rec.tick) p.frames.splice(p.frames.indexOf(p.last), 1);
        p.last = rec;
        p.frames.push(rec);
        void promise.then(() => {
          const t = performance.now();
          rec.span = t - t0;
          rec.wall = t - rec.ts;
        });
      }
      return promise;
    };
    window.__budgetProbe = p;
  });
}

// Runs in the page: samples for `ms` and returns the raw series.
async function samplePhase(page, ms) {
  return page.evaluate(async (durationMs) => {
    const p = window.__budgetProbe;
    const vfx = window.__renderRiffVfx;
    const field = window.__renderRiffField;
    const st3 = window.__renderRiffStage3;
    st3?.frameTimes(true);
    p.ticks.length = 0;
    p.frames.length = 0;
    p.last = null;
    const laneMs = {};
    const alive = {};
    let timing = null;
    const fieldMs = [];
    const prev = {};
    const t0 = performance.now();
    while (performance.now() - t0 < durationMs) {
      for (const l of vfx?.stats() ?? []) {
        timing = l.timing ?? timing;
        // the app refreshes a lane's ms ~4 Hz: record a value only when it changed (or first seen)
        if (l.ms != null && prev[l.id] !== l.ms) (laneMs[l.id] ??= []).push(l.ms);
        if (l.ms != null) prev[l.id] = l.ms;
        if (l.alive != null) (alive[l.id] ??= []).push(l.alive);
      }
      const fm = field?.stats()?.ms?.field;
      if (fm != null && prev.__field !== fm) fieldMs.push(fm);
      if (fm != null) prev.__field = fm;
      await new Promise((r) => setTimeout(r, 100));
    }
    // frames still waiting for their GPU-done (the last few) are dropped
    const ticks = p.ticks.slice();
    const frames = p.frames
      .filter((f) => f.span != null)
      .map((f) => ({ span: f.span, wall: f.wall }));
    return { laneMs, alive, timing, fieldMs, ticks, frames, hookSpan: st3?.frameTimes(true) ?? [] };
  }, ms);
}

/** The output + editor pages (`?role=` of their URL), once both exist. */
async function appWindows(app) {
  const role = (w, r) => new RegExp(`[?&]role=${r}\\b`).test(w.url());
  for (let t0 = Date.now(); Date.now() - t0 < 90000;) {
    const page = app.windows().find((w) => role(w, 'output'));
    const editor = app.windows().find((w) => role(w, 'editor'));
    if (page && editor) return { page, editor };
    await app.waitForEvent('window', { timeout: 1000 }).catch(() => {});
  }
  throw new Error('app windows (output + editor) not found');
}

const loads = () => loadavg().map((x) => Number(x.toFixed(2)));
const results = {};
let electronVersion;
let canvas;
const app = await electron.launch({
  args: e2eLaunchArgs(userData),
  cwd: appDir,
  executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
  env: { ...process.env, ...e2eLaunchEnv(appDir), RENDER_RIFF_BACKGROUND: '1' },
});
try {
  // T411: two windows. `page` = the OUTPUT window (engine hooks), `editor` = the EDITOR window (keys).
  const { page, editor } = await appWindows(app);
  await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90000 });
  // the toggle key goes to the editor: wait until its page (keymap, scene hooks) is up too
  await editor.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
    timeout: 90000,
  });
  electronVersion = await app.evaluate(() => process.versions.electron);
  // The toggle key has one definition (shared/stage3-toggle.ts); a .mjs cannot import .ts, so read it.
  const toggleKey = readFileSync(
    new URL('../apps/desktop/src/shared/stage3-toggle.ts', import.meta.url),
    'utf8',
  ).match(/STAGE3_TOGGLE_KEY = '(.)'/)?.[1];
  if (!toggleKey) throw new Error('STAGE3_TOGGLE_KEY not found in shared/stage3-toggle.ts');
  const toggle = () => editor.keyboard.press(`Control+Shift+${toggleKey.toUpperCase()}`);
  const stage3Present = () => page.evaluate(() => window.__renderRiffStage3 !== undefined);
  const setStage3 = async (open) => {
    if ((await stage3Present()) === open) return;
    await toggle();
    await page.waitForFunction((o) => (window.__renderRiffStage3 !== undefined) === o, open, {
      timeout: 30000,
    });
  };
  await setStage3(true);
  await page.evaluate(() => window.api.capture.play({ file: 'demo.rrclip', loop: true }));
  const setLanes = () =>
    page.evaluate(() =>
      ['pointcloud', 'voxels', 'trails'].forEach((id) => window.__renderRiffVfx.setThrottle(id, 1)),
    );
  await setLanes();
  await installProbe(page);
  const readCanvas = () =>
    page.evaluate(() => {
      const s = window.__renderRiffStage3?.state();
      return s && { width: s.canvas.width, height: s.canvas.height, dpr: window.devicePixelRatio };
    });

  const sceneButton = editor.getByTestId('monitor-scene');
  // the scene monitor button is no longer in the toolbar (it moved into Settings): read the state from the graph;
  // opening it (rows c / m / o) still needs the button and fails with a timeout until that is updated
  const sceneOpen = () =>
    page.evaluate(
      () => !!window.__renderRiffTest.graph.json()?.views.some((v) => v.name === 'scene'),
    );
  const setScene = async (open) => {
    if ((await sceneOpen()) === open) return;
    await sceneButton.click();
    await page.waitForFunction(
      (o) => window.__renderRiffTest.graph.json()?.views.some((v) => v.name === 'scene') === o,
      open,
      { timeout: 30000 },
    );
  };

  // F3-7: the Render Graph panel (Production layout, Window > Panels > Render Graph). Closed = behind
  // the Code tab of its group (hidden: the store drops its hud.tick subscription).
  let rgOpened = false;
  const rgStatus = () => editor.getByTestId('render-graph-status');
  const setRgPanel = async (open) => {
    if (open) {
      if (
        (await editor.locator('[data-ui-layout]').getAttribute('data-ui-layout')) !== 'production'
      )
        await editor.keyboard.press('F5');
      await editor.waitForFunction(
        () =>
          document.querySelector('[data-ui-layout]')?.getAttribute('data-ui-layout') ===
          'production',
      );
      await editor.waitForTimeout(1000);
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('panel:render-graph')?.click(),
      );
      await rgStatus().waitFor({ state: 'visible', timeout: 15000 });
      rgOpened = true;
    } else if (rgOpened) {
      await editor.locator('.dv-tab', { hasText: 'Code' }).first().click();
      await editor.waitForTimeout(500);
      if (
        (await editor.locator('[data-ui-layout]').getAttribute('data-ui-layout')) === 'production'
      )
        await editor.keyboard.press('F5');
      rgOpened = false;
    }
  };
  const describes = () =>
    editor.evaluate(() => {
      const el = document.querySelector('[data-testid="render-graph-status"]');
      return el ? Number(el.getAttribute('data-describes')) : null;
    });
  // editor page main thread: long tasks (>= 50 ms) and rAF frame count over the sampling window
  await editor.evaluate(() => {
    const p = (window.__budgetEditor = { longMs: 0, longN: 0, raf: 0 });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        p.longMs += e.duration;
        p.longN++;
      }
    }).observe({ type: 'longtask', buffered: false });
    const loop = () => {
      p.raf++;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  for (const row of ROWS) {
    // judged rows and the baseline sample >= 30 s of intervals (A6)
    const rowSeconds =
      row.judged || row.baseline ? Math.max(seconds, TARGET.minSampleSeconds) : seconds;
    const loadStart = loads();
    console.log(
      `[budget] ${row.name}: ${warmup} s warm-up + ${rowSeconds} s (load ${loadStart.join('/')})`,
    );
    const reopened = row.stage3 && !(await stage3Present());
    await setStage3(row.stage3);
    if (row.stage3) {
      if (reopened) await setLanes(); // a new stage-3 runtime starts from its defaults
      await setScene(row.scene);
      // T416: rows p / q add one SDF object 3 m in front of the game camera (removed otherwise)
      await editor.evaluate((want) => {
        const sc = window.__renderRiffTest.scene;
        const has = sc.state()?.scene.entities.some((e) => e.id === 'budget-sdf');
        if (has && !want) sc.apply([{ op: 'remove', id: 'budget-sdf' }]);
      }, !!row.sdf);
      if (row.sdf) {
        const c2w = await page.evaluate(() => window.__renderRiffStage3.gameCamera());
        const t = [0, 1, 2].map((k) => c2w[12 + k] - 3 * c2w[8 + k]);
        await editor.evaluate((pos) => {
          const sc = window.__renderRiffTest.scene;
          if (sc.state()?.scene.entities.some((e) => e.id === 'budget-sdf')) return;
          sc.apply([
            {
              op: 'add',
              entities: [
                {
                  id: 'budget-sdf',
                  name: 'budget SDF',
                  parent: null,
                  // scene v7 (decision 0024): rotation in Euler degrees, the role = the primary
                  // `sdf` component
                  transform: { t: pos, r: [0, 0, 0], s: [2, 2, 2] },
                  components: [
                    {
                      id: 'c-sdf',
                      type: 'sdf',
                      data: {
                        map: 'sphere.glsl',
                        size: [0.5, 0.5, 0.5],
                        color: [0.9, 0.5, 0.2],
                      },
                    },
                  ],
                },
              ],
            },
          ]);
        }, t);
        await page.waitForFunction(() => window.__renderRiffStage3.sdf().drawn === 1, null, {
          timeout: 30000,
        });
      }
      await page.evaluate(
        ({ post, free, lightingOff, shadowOff, sdfEarlyOut }) => {
          const h = window.__renderRiffTest.graph;
          h.setPost(post ? null : { 'bloom.enabled': false, 'tonemap.mode': 'none' });
          window.__renderRiffStage3.setFreeThrottle(free ? 1 : 0);
          // T414: rows l / m switch the full-screen deferred lighting pass off
          window.__renderRiffStage3.setLighting?.({ enabled: !lightingOff });
          // T415: rows n / o switch the directional shadow map off
          window.__renderRiffStage3.setShadow?.({ enabled: !shadowOff });
          // T416: row q switches the SDF real-depth early-out off
          window.__renderRiffStage3.setSdf?.({ earlyOut: sdfEarlyOut });
        },
        {
          post: row.post,
          free: !!row.free,
          lightingOff: !!row.lightingOff,
          shadowOff: !!row.shadowOff,
          sdfEarlyOut: row.sdfEarlyOut !== false,
        },
      );
    }
    await page.evaluate((r) => window.__renderRiffTest.graph.setResolution(r), row.res);
    await setRgPanel(!!row.rgPanel);
    await page.waitForTimeout(warmup * 1000);
    if (row.stage3) canvas ??= await readCanvas(); // after layout: the canvas has its real size
    const ed0 = await editor.evaluate(() => ({ ...window.__budgetEditor }));
    const d0 = row.rgPanel ? await describes() : null;
    const phase = await samplePhase(page, rowSeconds * 1000);
    const ed1 = await editor.evaluate(() => ({ ...window.__budgetEditor }));
    const d1 = row.rgPanel ? await describes() : null;
    phase.editor = {
      longTaskMs: ed1.longMs - ed0.longMs,
      longTasks: ed1.longN - ed0.longN,
      rafPerSec: (ed1.raf - ed0.raf) / rowSeconds,
      describesPerSec: d0 != null && d1 != null ? (d1 - d0) / rowSeconds : null,
    };
    console.log(`[budget] ${row.id} editor ${JSON.stringify(phase.editor)}`);
    const loadEnd = loads();
    const views = await page.evaluate(() =>
      window.__renderRiffTest.graph
        .json()
        ?.views.map((v) => `${v.name} ${v.renderSize.width}x${v.renderSize.height}`),
    );
    // post chain alone, isolated graph at the row's resolution (blocks the frame loop briefly)
    const size = row.res === '4k' ? { width: 3840, height: 2160 } : { width: 1920, height: 1080 };
    const postTiming = await page.evaluate((o) => window.__renderRiffTest.graph.postTiming(o), {
      ...size,
      frames: 200,
    });
    // T415: per-pass GPU ms of the deferred passes (display only, rolling mean), end of the row
    const deferredPasses = await page.evaluate(() => {
      const p = window.__renderRiffTest.graph.timings()?.passes ?? {};
      return Object.fromEntries(
        Object.entries(p).filter(([k]) =>
          /shadow-map|lighting|scene-meshes|vfx-lanes-lit|sdf-objects/.test(k),
        ),
      );
    });
    console.log(`[budget] ${row.id} deferred passes ${JSON.stringify(deferredPasses)}`);
    results[row.id] = {
      row,
      deferredPasses,
      phase,
      loadBefore: loadStart,
      loadAfter: loadEnd,
      rowSeconds,
      views,
      postTiming,
    };
  }
  await setRgPanel(false).catch(() => {});
  await setScene(false).catch(() => {});
  await page.evaluate(() => window.__renderRiffTest.graph.setResolution('1080p'));
} finally {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
}

// ---- summarise ----
const LANES = ['pointcloud', 'voxels', 'trails'];
const summarize = (r) => {
  const { phase, row } = r;
  const lanes = Object.fromEntries(Object.entries(phase.laneMs).map(([k, v]) => [k, stats(v)]));
  // per-moment total: pair the series by index (each is a ~4 Hz series of changed values)
  const n = Math.min(...LANES.map((id) => phase.laneMs[id]?.length ?? 0));
  const totals = [];
  for (let i = 0; i < n; i++) totals.push(LANES.reduce((a, id) => a + phase.laneMs[id][i], 0));
  const intervals = phase.ticks.slice(1).map((t, i) => t - phase.ticks[i]);
  return {
    id: row.id,
    name: row.name,
    reference: !!row.reference,
    views: r.views,
    timing: phase.timing,
    lanesTotal: stats(totals),
    lanes,
    alive: Object.fromEntries(Object.entries(phase.alive).map(([k, v]) => [k, stats(v)])),
    span: stats(phase.frames.map((f) => f.span)),
    wall: stats(phase.frames.map((f) => f.wall)),
    hookSpan: stats(phase.hookSpan),
    interval: stats(intervals),
    intervalsRaw: intervals,
    sampledSeconds: intervals.reduce((a, b) => a + b, 0) / 1000,
    rowSeconds: r.rowSeconds,
    fps: intervals.length ? 1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length) : null,
    postOn: r.postTiming.gpuOn,
    postOff: r.postTiming.gpuOff,
    postWallOn: r.postTiming.on,
    postWallOff: r.postTiming.off,
    loadBefore: r.loadBefore,
    loadAfter: r.loadAfter,
    deferredPasses: r.deferredPasses,
    editor: phase.editor,
  };
};
const summary = ROWS.map((row) => summarize(results[row.id]));
// vsync estimate: the median frame interval of the main row (or the first row measured)
const vsync = (summary.find((s) => s.id === 'a') ?? summary[0]).interval.median;
const baseline = summary.find((s) => ROWS.find((r) => r.id === s.id).baseline);
for (const s of summary) {
  // counted in vsyncs spanned (Q96): 3+ vsyncs fails, 2 vsyncs is reported
  const cls = classifyVsyncs(s.intervalsRaw, vsync);
  s.over2 = cls.over.length;
  s.twoVsync = cls.twoVsync.length;
  const post = s.id === 'b' ? s.postOff : s.postOn;
  s.gpuBusyP95 = s.lanesTotal.n && post?.median != null ? s.lanesTotal.p95 + post.median : null;
  s.judged = !!ROWS.find((r) => r.id === s.id).judged;
  s.verdict = judgeRow({
    intervalP95: s.interval.p95,
    baselineP95: baseline?.interval.p95 ?? null,
    over2: s.over2,
    gpuBusyP95: s.gpuBusyP95,
    vsync,
    sampledSeconds: s.sampledSeconds,
    judgeGpu: ROWS.find((r) => r.id === s.id).judgeGpu,
  });
  delete s.intervalsRaw;
}
const machine = {
  model: sysctl('hw.model'),
  chip: sysctl('machdep.cpu.brand_string') ?? cpus()[0]?.model,
  macos: sysctl('kern.osproductversion') ?? release(),
  cores: cpus().length,
};
const date = new Date().toISOString();
const json = {
  date,
  machine,
  electron: electronVersion,
  seconds,
  warmup,
  vsyncMs: vsync,
  targets: TARGET,
  baselineRow: baseline?.id ?? null,
  clip: clipArg ? 'real recording' : 'synthetic demo clip',
  canvas,
  summary,
};
const outDir = join(root, 'out', 'measure');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `stage4-budget-${date.replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify(json, null, 2) + '\n');
console.log(`[budget] json: ${out}`);

// ---- document ----
const f = (v, d = 2) => (v == null ? '-' : v.toFixed(d));
const tri = (s) => `${f(s.median)} / ${f(s.p95)} / ${f(s.max)}`;
const maxLoad = Math.max(...summary.flatMap((s) => [s.loadBefore[0], s.loadAfter[0]]));
const word = (v) => (v == null ? 'n/a' : v ? 'ok' : 'FAIL');
const rowVerdict = (s) => {
  const v = s.verdict;
  if (!s.judged) {
    if (ROWS.find((r) => r.id === s.id).baseline) return 'baseline';
    return v.failed.length ? `reference (${v.failed.join(', ')} over)` : 'reference (within)';
  }
  if (v.failed.length) return `**FAIL** (${v.failed.join(', ')})`;
  if (v.unknown.length) return `**UNDECIDED** (${v.unknown.join(', ')} missing)`;
  return '**PASS**';
};
const heavyLoad = maxLoad > 4;
const judgedRows = summary.filter((s) => s.judged);
const a6 = judgedRows.every((s) => s.verdict.ok);
// a hand-written history section survives a re-run: everything from "## History" down
const docPath = join(root, 'docs', 'references', 'stage4-budget.md');
let history = '';
try {
  const old = readFileSync(docPath, 'utf8');
  const k = old.indexOf('\n## History');
  if (k >= 0) history = old.slice(k);
} catch {
  /* first run */
}
const a = summary.find((s) => s.id === 'a');
const sOnly = summary.find((s) => s.id === 's');
const md = `# Stage 4 frame budget (T413, A6 revised T424)

Acceptance A6 (\`docs/plans/active/stage4-render-pipeline.md\`), game view at 1080p, 3 lanes + bloom + tonemap:

- frame interval p95 <= baseline row (row s, stage 1 alone, same run) + ${TARGET.intervalAboveBaselineMs} ms;
- 0 intervals over 2 vsync in >= ${TARGET.minSampleSeconds} s;
- GPU busy time p95 <= half a frame (vsync / 2 = ${f(vsync / 2, 2)} ms at ${f(1000 / vsync, 1)} Hz) (a partial sum: rolling-mean lane compute + post chain median; the draw passes are not in it);
- frame span recorded, not judged;
- scene view open (960x540, half rate, row c) judged on the game view's interval and over-2-vsync count with the same rule (its GPU busy time is reported only).

Generated by \`npm run measure:budget\` (\`scripts/measure-budget.mjs\`, verdict function in \`scripts/budget-verdict.mjs\`); everything above "## History" is overwritten by each run (\`--no-doc\` to skip). Raw numbers: \`out/measure/stage4-budget-*.json\` (not committed). The stage-3 version of this measurement is kept in \`stage3-budget.md\` (history).

## Result of this run

**A6 ${a6 ? (heavyLoad ? 'holds under load, quiet repeat pending' : 'holds') : 'does NOT hold'} in this run${heavyLoad ? ' (LOADED: the machine was busy, see Machine conditions)' : ''}.** ${judgedRows.map((s) => `Row ${s.id}: ${rowVerdict(s).replace(/\*/g, '')}`).join('; ')}.

## Method

- The e2e build (test hooks on) runs in background mode through the LSUIElement Electron copy, two windows (output + editor); all engine hooks and the timing probe live on the **output** page. The stage-3 view is opened with its toggle key from the editor, the demo clip loops, PointCloud + Voxels + Trails are at Throttle 1.
- Per row: ${warmup} s warm-up after the configuration change, then ${seconds} s of sampling (judged rows and the baseline: at least ${TARGET.minSampleSeconds} s; actual sampled seconds are in the table). Rows run one after another in one app session, so the baseline row is from the same run.
- **Frame interval** = differences of distinct rAF timestamps (every host tick). vsync = the median interval of row (a) = **${f(vsync, 2)} ms** (${f(1000 / vsync, 1)} Hz). "Over 2 vsync" is counted in vsyncs spanned (Q96): intervals > ${f(2.5 * vsync, 2)} ms (3+ vsyncs) fail; intervals of 2 vsync (${f(1.5 * vsync, 2)} .. ${f(2.5 * vsync, 2)} ms) are only reported.
- **GPU busy** (per frame, ms) = p95 of the per-moment sum of the three lanes' compute passes (pointcloud + voxels + trails; GPU timestamps; the app publishes a 16-reading rolling mean ~4 Hz, sampled every 100 ms, changed values only) **plus** the median GPU time of the post chain (\`graph.postTiming\`: isolated host graph at the row's resolution, render-pass GPU timestamps from the end of the scene pass to after grade, 200 frames; row b uses the "off" value). Not included: the lanes' and the stage-1 view's draw passes, because per-pass timestamps over-count 9-10x on Apple GPUs (\`stage4-probes-s402.md\`) and read 0 on Metal. Those draws are inside the frame span. Because the lane series is a rolling mean its p95 understates single-frame spikes; the over-2-vsync count and the interval p95 cover the tail.
- **Frame span** = submit -> \`queue.onSubmittedWorkDone()\` of the one host graph submit (all views, stage 1 included), by wrapping \`GPUQueue.onSubmittedWorkDone\` (the last call inside each rAF tick). It includes waiting for vsync-paced presentation, so it is recorded (info) and not judged. **Wall** = the same GPU-done moment minus the rAF timestamp of that tick (info).
- Stage 1: the stage-1 Engine view (1M particles + its own post chain) renders in the same graph submit underneath stage 3. Row (s) measures it alone (stage 3 closed) and is the interval baseline.
- Load: \`os.loadavg()\` (the \`uptime\` figures) at the start of each row (before its warm-up) and at the end of its sampling.

## Machine conditions

| | |
| --- | --- |
| Mac | ${machine.chip} (${machine.model}, macOS ${machine.macos}, ${machine.cores} cores) |
| Date | ${date} |
| Electron | ${electronVersion} |
| Clip | ${json.clip}, looping |
| Render resolution | 1920x1080 (row d: 3840x2160); canvas ${canvas ? `${canvas.width} x ${canvas.height} px (devicePixelRatio ${canvas.dpr})` : 'n/a'} |
| Views | ${[...new Set(summary.flatMap((s) => s.views))].join('; ')} |
| Load average (1/5/15 min) per row, start -> end | ${summary.map((s) => `${s.id}: ${s.loadBefore.join('/')} -> ${s.loadAfter.join('/')}`).join('; ')} |
| Max 1-min load seen | ${f(maxLoad, 1)}${heavyLoad ? ' (**above 4: LOADED run, other processes were competing for the GPU / CPU; the result is pessimistic and should be repeated on a quiet machine**)' : ' (quiet)'} |

## Verdict per row

| Row | sampled s | interval p95 (ms) | baseline p95 | delta (limit +${TARGET.intervalAboveBaselineMs}) | 2 vsync (info) | > 2 vsync (3+ spanned, > ${f(2.5 * vsync, 2)} ms) | GPU busy p95 (limit ${f(vsync / 2, 2)}) | span p95 (info) | verdict |
| --- | ---: | ---: | ---: | --- | ---: | --- | --- | ---: | --- |
${summary
  .map(
    (s) =>
      `| ${s.name} | ${f(s.sampledSeconds, 1)} | ${f(s.interval.p95)} | ${baseline ? f(baseline.interval.p95) : '-'} | ${s.verdict.intervalDelta == null ? '-' : `${s.verdict.intervalDelta >= 0 ? '+' : ''}${f(s.verdict.intervalDelta)} ${word(s.verdict.pass.interval)}`} | ${s.twoVsync} | ${s.over2} ${word(s.verdict.pass.over2)} | ${s.gpuBusyP95 == null ? '-' : f(s.gpuBusyP95, 3)}${s.judged && s.verdict.pass.gpu != null && s.id === 'a' ? ` ${word(s.verdict.pass.gpu)}` : ''} | ${f(s.span.p95)} | ${rowVerdict(s)} |`,
  )
  .join('\n')}

## Details (median / p95 / max, ms)

| Row | frame span | wall | interval | lanes compute (3, median / p95) | post chain GPU (isolated, median) | fps |
| --- | --- | --- | --- | --- | ---: | ---: |
${summary
  .map(
    (s) =>
      `| ${s.name} | ${tri(s.span)} | ${tri(s.wall)} | ${tri(s.interval)} | ${s.lanesTotal.n ? `${f(s.lanesTotal.median)} / ${f(s.lanesTotal.p95)}` : '-'} | ${s.id === 'b' ? `${f(s.postOff?.median, 3)} (off)` : s.id === 's' ? '-' : f(s.postOn?.median, 3)} | ${f(s.fps, 1)} |`,
  )
  .join('\n')}

Post chain alone (isolated): ${summary
  .filter((s) => s.postOn)
  .map(
    (s) =>
      `row ${s.id} on ${f(s.postOn.median, 3)} / off ${f(s.postOff?.median, 3)} ms (wall on ${f(s.postWallOn?.median)} / off ${f(s.postWallOff?.median)} ms)`,
  )
  .join('; ')}.

${
  a && sOnly
    ? `Stage-1 view alone (row s): span median / p95 ${f(sOnly.span.median)} / ${f(sOnly.span.p95)} ms. Row (a) with stage 3 on top: ${f(a.span.median)} / ${f(a.span.p95)} ms (stage-3 share, indicative only: median ${f(a.span.median - sOnly.span.median)} ms, p95 ${f(a.span.p95 - sOnly.span.p95)} ms).
`
    : ''
}
## Notes

- Every row's span includes the stage-1 view's 1M-particle draw and its own post chain (stage 1 stays attached under stage 3, as in the running app).
- A busy machine inflates the intervals. A 1-min load above 4 marks the run "loaded". Numbers are one session, not a guarantee.
- The hook-side per-frame span of the stage-3 view (\`__renderRiffStage3.frameTimes\`), same run, cross-check of the wrapper: ${
  summary
    .filter((s) => s.hookSpan.n)
    .map((s) => `row ${s.id} median / p95 ${f(s.hookSpan.median)} / ${f(s.hookSpan.p95)} ms`)
    .join('; ') || 'n/a'
}.
- Rows (b), (d), (e) and (s) are not judged (post off, 4K, free particles, baseline).

## Re-run

\`\`\`sh
npm run build:e2e -w @render-riff/desktop       # the script builds first unless --no-build; a stale out-e2e/ is a trap
npm run measure:budget                       # all rows, ${warmup} s warm-up + ${seconds} s each (judged rows >= ${TARGET.minSampleSeconds} s)
npm run measure:budget -- --rows a,s --no-build --no-doc   # quick look, nothing written (needs row s for the baseline)
npm run measure:budget -- --clip FILE.rrclip # a real recording instead of the demo clip
\`\`\`

Never run it at the same time as another Playwright / Electron run. Check \`uptime\` first; above a 1-min load of 4 the run is marked loaded.
${history}`;
if (!flag('--no-doc')) {
  writeFileSync(docPath, md);
  console.log(`[budget] wrote ${docPath}`);
}
console.log(md);
