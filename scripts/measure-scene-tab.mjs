// node scripts/measure-scene-tab.mjs [--seconds 15] [--warmup 5] [--rows base,tab,mon] [--repeat 1] [--no-build]
// SC08 budget row for the Scene view tab (decision 0014 addendum Q16; replaces the SC07 spike
// script, whose rejected candidates live in git history and .harness/state/reports/SC07.md).
// Runs the built e2e app (test hooks on) in background mode through the LSUIElement Electron copy
// (never focuses anything) on a temp copy of sketches/ (RENDER_RIFF_SKETCH_ROOT) and a temp
// user-data dir, stage 3 open, the demo clip looping, PointCloud + Voxels + Trails at Throttle 1,
// 1080p game view, and measures one configuration (row) after another:
//
//   base   no scene view (reference)
//   tab    the editor's Scene view tab in front (the real path: off-screen canvas in the output,
//          createImageBitmap after the submit, transferred on the link's frame port, drawn with
//          bitmaprenderer in the editor)
//   mon    the scene monitor window instead (Window > Scene Monitor Window), for comparison
//
// Per row: output frame interval (distinct rAF timestamps: p50 / p95 / max, frames over 2 vsync at
// 120 Hz), frame span (submit -> onSubmittedWorkDone), per-process CPU % (app.getAppMetrics,
// one-core %) and, for `tab`, the stream's own numbers: frames received per second, dropped,
// createImageBitmap ms, postMessage ms (postMs: ~0 = zero-copy transfer; a readback would be
// ~15 ms, SC07), post -> receive latency. Prints `[SC08] <row> <json>` lines and writes
// out/measure/sc08-<stamp>.json (not committed).
/* global window, performance, setTimeout, GPUQueue -- used inside page.evaluate */
import console from 'node:console';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { register } from 'tsx/esm/api';
import { _electron as electron } from '@playwright/test';
import { electronBgExecutable } from './electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from './e2e-launch.mjs';

const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const seconds = Number(opt('--seconds', 15));
const warmup = Number(opt('--warmup', 5));
const repeat = Number(opt('--repeat', 1));
const wantRows = opt('--rows', 'base,tab,mon').split(',');

if (!flag('--no-build')) {
  console.log('[SC08] building the e2e app (test hooks on)');
  execFileSync('npm', ['run', 'build:e2e', '-w', '@render-riff/desktop', '--silent'], {
    cwd: root,
    stdio: 'ignore',
  });
}

const userData = mkdtempSync(join(tmpdir(), 'render-riff-sc08-'));
mkdirSync(join(userData, 'recordings'), { recursive: true });
register();
// a temp copy of sketches/: the app autosaves scenes / VFX sources into its sketch root
const { seedSketchRoot } = await import('../apps/desktop/e2e/sketch-root.ts');
const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'render-riff-sc08-sketches-')));
const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');
writeFileSync(join(userData, 'recordings', 'demo.rrclip'), await generateDemoClip());

const stats = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, median: null, p95: null, max: null };
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const r = (v) => Math.round(v * 100) / 100;
  return { n: s.length, median: r(q(0.5)), p95: r(q(0.95)), max: r(s[s.length - 1]) };
};

// ---- output page probe (as measure-budget.mjs): rAF ticks + submit -> GPU done ----
function installProbe(page) {
  return page.evaluate(() => {
    if (window.__sc08Probe) return;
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
        const rec = { tick: p.tickIdx, span: null };
        if (p.last && p.last.tick === rec.tick) p.frames.splice(p.frames.indexOf(p.last), 1);
        p.last = rec;
        p.frames.push(rec);
        void promise.then(() => (rec.span = performance.now() - t0));
      }
      return promise;
    };
    window.__sc08Probe = p;
  });
}

async function sample(page, ms) {
  return page.evaluate(async (d) => {
    const p = window.__sc08Probe;
    p.ticks.length = 0;
    p.frames.length = 0;
    p.last = null;
    await new Promise((r) => setTimeout(r, d));
    return {
      intervals: p.ticks.slice(1).map((t, i) => t - p.ticks[i]),
      spans: p.frames.filter((f) => f.span != null).map((f) => f.span),
    };
  }, ms);
}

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

/** Per-process CPU % since the previous call + working set (MB), by window role. */
async function processInfo(app) {
  return app.evaluate(({ app: a, BrowserWindow }) => {
    const roles = {};
    for (const w of BrowserWindow.getAllWindows()) {
      const url = w.webContents.getURL();
      const r = /role=(output|editor)/.exec(url)?.[1] ?? `child:${w.getTitle()}`;
      roles[w.webContents.getOSProcessId()] ??= r;
    }
    return a.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      role: m.type === 'Tab' ? (roles[m.pid] ?? 'tab') : m.type,
      cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
      memMB: Math.round(m.memory.workingSetSize / 1024),
    }));
  });
}

const loads = () => loadavg().map((x) => Number(x.toFixed(2)));
const results = {};
const app = await electron.launch({
  args: e2eLaunchArgs(userData),
  cwd: appDir,
  executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
  env: {
    ...process.env,
    ...e2eLaunchEnv(appDir),
    RENDER_RIFF_BACKGROUND: '1',
    RENDER_RIFF_SKETCH_ROOT: sketchRoot,
  },
});
const log = (row, obj) => console.log(`[SC08] ${row} ${JSON.stringify(obj)}`);
try {
  const { page, editor } = await appWindows(app);
  for (const [n, p] of [
    ['output', page],
    ['editor', editor],
  ])
    p.on('console', (m) => {
      if (m.type() === 'error' || process.env.SC08_DEBUG) console.log(`[${n}] ${m.text()}`);
    });
  for (const p of [page, editor])
    await p.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90000 });
  const electronVersion = await app.evaluate(() => process.versions.electron);
  // Production layout (the Scene view tab lives there), Code in front
  const layout = () => editor.locator('[data-ui-layout]').getAttribute('data-ui-layout');
  if ((await layout()) !== 'production') await editor.keyboard.press('F5');
  const tab = (title) => editor.locator('.dv-tab', { hasText: title });
  await tab('Code').click();
  // open stage 3 (the scene view belongs to it): Control+Shift+<toggle key>
  const k = readFileSync(join(appDir, 'src/shared/stage3-toggle.ts'), 'utf8').match(
    /STAGE3_TOGGLE_KEY = '(.)'/,
  )?.[1];
  await editor.keyboard.press(`Control+Shift+${k.toUpperCase()}`);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30000,
  });
  await page.evaluate(() => window.api.capture.play({ file: 'demo.rrclip', loop: true }));
  await page.evaluate(() =>
    ['pointcloud', 'voxels', 'trails'].forEach((id) => window.__renderRiffVfx.setThrottle(id, 1)),
  );
  await page.evaluate(() => window.__renderRiffTest.graph.setResolution('1080p'));
  await installProbe(page);
  // settle: the first seconds after stage 3 opens stall (pipelines, first compile)
  for (let i = 0; i < 30; i++) {
    const s = await sample(page, 1000);
    if (s.intervals.length > 100 && Math.max(...s.intervals) < 50) break;
  }
  log('setup', { electronVersion, dpr: await page.evaluate(() => window.devicePixelRatio) });

  const sceneInGraph = (o) =>
    page.waitForFunction(
      (want) =>
        window.__renderRiffTest.graph.json()?.views.some((v) => v.name === 'scene') === want,
      o,
      { timeout: 30000 },
    );
  // the Inspector's Scene monitor toggle (Production)
  const setMonitor = async (open) => {
    const button = editor.getByTestId('monitor-scene');
    if (((await button.getAttribute('aria-pressed')) === 'true') !== open) await button.click();
    await sceneInGraph(open);
  };

  const measureRow = async (id, own) => {
    await page.waitForTimeout(warmup * 1000);
    const loadStart = loads();
    const before = own ? await own() : null;
    await processInfo(app); // reset the CPU counters
    const s = await sample(page, seconds * 1000);
    const procs = await processInfo(app);
    const after = own ? await own() : null;
    const views = await page.evaluate(() =>
      window.__renderRiffTest.graph
        .json()
        ?.views.map((v) => `${v.name} ${v.renderSize.width}x${v.renderSize.height}`),
    );
    const cpu = (role) =>
      Math.round(procs.filter((p) => p.role === role).reduce((a, p) => a + p.cpu, 0) * 10) / 10;
    const r = {
      views,
      interval: stats(s.intervals),
      over2: s.intervals.filter((x) => x > 16.6).length,
      fps: s.intervals.length
        ? Math.round((1000 / (s.intervals.reduce((a, b) => a + b, 0) / s.intervals.length)) * 10) /
          10
        : null,
      span: stats(s.spans),
      cpu: { output: cpu('output'), editor: cpu('editor'), gpu: cpu('GPU') },
      load: [loadStart, loads()],
      stream: before && after ? streamDelta(before, after) : null,
    };
    let key = id;
    for (let i = 2; results[key]; i++) key = `${id}#${i}`;
    results[key] = r;
    log(key, r);
  };

  const streamNow = async () => ({
    out: await page.evaluate(() => window.__renderRiffTest.sceneTab.stats()),
    ed: await editor.evaluate(() => window.__renderRiffSceneTab.stats()),
  });
  // the stats rings hold the last 600 samples: at 60 frames/s that is the last ~10 s of a row
  const streamDelta = (a, b) => ({
    tab: b.ed.view,
    bitmap: b.ed.size,
    sentPerS: Math.round(((b.out.sent - a.out.sent) / seconds) * 10) / 10,
    receivedPerS: Math.round(((b.ed.received - a.ed.received) / seconds) * 10) / 10,
    dropped: b.out.dropped - a.out.dropped,
    errors: b.out.errors - a.out.errors + (b.ed.errors - a.ed.errors),
    createMs: stats(b.out.createMs),
    postMs: stats(b.out.postMs),
    latencyMs: stats(b.ed.latencyMs),
  });

  for (let rep = 0; rep < repeat; rep++)
    for (const id of wantRows) {
      console.log(`[SC08] row ${id}: ${warmup} s warm-up + ${seconds} s`);
      if (id === 'base') await measureRow(id);
      else if (id === 'tab') {
        await tab('Scene view').click();
        await sceneInGraph(true);
        await measureRow(id, streamNow);
        await tab('Code').click();
        await sceneInGraph(false);
      } else if (id === 'mon') {
        await setMonitor(true);
        await measureRow(id);
        await setMonitor(false);
      }
    }
  const out = join(
    root,
    'out',
    'measure',
    `sc08-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  mkdirSync(join(root, 'out', 'measure'), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        date: new Date().toISOString(),
        electronVersion,
        cores: cpus().length,
        seconds,
        warmup,
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`[SC08] json: ${out}`);
} finally {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(sketchRoot, { recursive: true, force: true });
}
