// node scripts/measure-play-budget.mjs [--seconds 30] [--warmup 5] [--rows edit,standalone,pie,pie-scene] [--a11 standalone,pie] [--no-build]
// RV03: stage-4 budget (A6) and editor long-task isolation (A11) after P404 (the output window is
// hidden at start; Play = PIE streams the running world into the editor's Game view tab, like the
// Scene view tab; Play Standalone shows the output window). Runs the built e2e app (test hooks on)
// in background mode through the LSUIElement Electron copy (never focuses anything), stage 3 open,
// the demo clip looping, PointCloud + Voxels + Trails at Throttle 1, 1080p render resolution.
//
// Rows (Production layout; the editor's Game view tab is where PIE shows the picture):
//   edit        Edit, nothing playing, output hidden, Code tab in front (the baseline of the same run)
//   standalone  Play Standalone (the output window shown; = today's row a)
//   pie         Play (PIE): output hidden, the Game view tab visible (stream at render resolution)
//   pie-scene   PIE + the Scene view tab visible as well
// Per row: output frame interval (distinct rAF timestamps; Q96 counting in vsyncs spanned, scripts/vsync.mjs:
// 3+ vsyncs = over 2 vsync, 2-vsync ones logged), frame span, per-process CPU %, the streams' own numbers
// (sent / dropped per s, createImageBitmap ms, postMessage ms, latency) and the editor main thread's
// cost per streamed frame (time inside ImageBitmapRenderingContext.transferFromImageBitmap per frame
// + editor CPU %). GPU busy is judged by `npm run measure:budget` (rows a / c), not here.
// A11: with `--a11 <modes>`, per mode: 10 s baseline then the editor main thread blocked 200 ms every
// second for 10 s; p95 change < 1 ms and no interval over 2 vsync (Q96).
// Writes out/measure/rv03-<stamp>.json (not committed).
/* global window, performance, setTimeout, setInterval, clearInterval, GPUQueue, ImageBitmapRenderingContext, PerformanceObserver, document -- used inside page.evaluate */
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
import { classifyVsyncs } from './vsync.mjs';

const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const seconds = Number(opt('--seconds', 30));
const warmup = Number(opt('--warmup', 5));
const wantRows = opt('--rows', 'edit,standalone,pie,pie-scene').split(',').filter(Boolean);
const wantA11 = opt('--a11', '').split(',').filter(Boolean);
const tag = '[RV03]';

if (!flag('--no-build')) {
  console.log(`${tag} building the e2e app (test hooks on)`);
  execFileSync('npm', ['run', 'build:e2e', '-w', '@render-riff/desktop', '--silent'], {
    cwd: root,
    stdio: 'ignore',
  });
}

const userData = mkdtempSync(join(tmpdir(), 'render-riff-rv03-'));
mkdirSync(join(userData, 'recordings'), { recursive: true });
register();
const { seedSketchRoot } = await import('../apps/desktop/e2e/sketch-root.ts');
const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'render-riff-rv03-sketches-')));
const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');
writeFileSync(join(userData, 'recordings', 'demo.rrclip'), await generateDemoClip());

const r2 = (v) => Math.round(v * 100) / 100;
const stats = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, median: null, p95: null, max: null };
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: r2(q(0.5)), p95: r2(q(0.95)), max: r2(s[s.length - 1]) };
};

function installProbe(page) {
  return page.evaluate(() => {
    if (window.__rv03Probe) return;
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
    window.__rv03Probe = p;
  });
}

/** Editor: time spent in the bitmaprenderer draw (the streams' per-frame main-thread work) + long tasks. */
function installEditorProbe(editor) {
  return editor.evaluate(() => {
    if (window.__rv03Editor) return;
    const e = { drawMs: 0, draws: 0, long: [] };
    const orig = ImageBitmapRenderingContext.prototype.transferFromImageBitmap;
    ImageBitmapRenderingContext.prototype.transferFromImageBitmap = function (b) {
      const t = performance.now();
      try {
        return orig.call(this, b);
      } finally {
        e.drawMs += performance.now() - t;
        e.draws++;
      }
    };
    try {
      new PerformanceObserver((l) => {
        for (const x of l.getEntries()) e.long.push(x.duration);
      }).observe({ entryTypes: ['longtask'] });
    } catch {
      /* no longtask support */
    }
    window.__rv03Editor = e;
  });
}

async function sample(page, ms) {
  return page.evaluate(async (d) => {
    const p = window.__rv03Probe;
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
    }));
  });
}

const loads = () => loadavg().map((x) => Number(x.toFixed(2)));
const results = {};
const a11 = {};
const log = (row, obj) => console.log(`${tag} ${row} ${JSON.stringify(obj)}`);
let electronVersion;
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
try {
  const { page, editor } = await appWindows(app);
  for (const [n, p] of [
    ['output', page],
    ['editor', editor],
  ])
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(`[${n}] ${m.text()}`);
    });
  for (const p of [page, editor])
    await p.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90000 });
  electronVersion = await app.evaluate(() => process.versions.electron);
  const layout = () => editor.locator('[data-ui-layout]').getAttribute('data-ui-layout');
  if ((await layout()) !== 'production') await editor.keyboard.press('F5');
  const tab = (title) => editor.locator('.dv-tab', { hasText: title });
  await tab('Code').click();
  if (!(await page.evaluate(() => window.__renderRiffStage3 !== undefined))) {
    const k = readFileSync(join(appDir, 'src/shared/stage3-toggle.ts'), 'utf8').match(
      /STAGE3_TOGGLE_KEY = '(.)'/,
    )?.[1];
    await editor.keyboard.press(`Control+Shift+${k.toUpperCase()}`);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30000,
    });
  }
  await page.evaluate(() => window.api.capture.play({ file: 'demo.rrclip', loop: true }));
  await page.evaluate(() =>
    ['pointcloud', 'voxels', 'trails'].forEach((id) => window.__renderRiffVfx.setThrottle(id, 1)),
  );
  await page.evaluate(() => window.__renderRiffTest.graph.setResolution('1080p'));
  await installProbe(page);
  await installEditorProbe(editor);
  for (let i = 0; i < 30; i++) {
    const s = await sample(page, 1000);
    if (s.intervals.length > 100 && Math.max(...s.intervals) < 50) break;
  }
  log('setup', {
    electronVersion,
    dpr: await page.evaluate(() => window.devicePixelRatio),
    cores: cpus().length,
  });

  const playState = () => editor.evaluate(() => window.__renderRiffPlay.state());
  const setPlay = async (mode) => {
    // mode: 'edit' | 'standalone' | 'pie'
    const now = await playState();
    const isNow = now.mode === 'play' ? now.target : 'edit';
    if (isNow === mode) return;
    if (now.mode === 'play') await editor.evaluate(() => window.__renderRiffPlay.run('stop'));
    if (mode !== 'edit')
      await editor.evaluate(
        (a) => window.__renderRiffPlay.run(a),
        mode === 'pie' ? 'toggle' : 'standalone',
      );
    await page.waitForFunction(
      (want) => window.__renderRiffTest.play.playing() === want,
      mode !== 'edit',
      {
        timeout: 30000,
      },
    );
  };
  const sceneInGraph = (o) =>
    page.waitForFunction(
      (want) =>
        window.__renderRiffTest.graph.json()?.views.some((v) => v.name === 'scene') === want,
      o,
      { timeout: 30000 },
    );
  const outStreams = () =>
    page.evaluate(() => ({
      game: window.__renderRiffTest.gameTab.stats(),
      scene: window.__renderRiffTest.sceneTab.stats(),
    }));
  const edStreams = () =>
    editor.evaluate(() => ({
      game: window.__renderRiffGameTab?.stats() ?? null,
      scene: window.__renderRiffSceneTab?.stats() ?? null,
      draw: { ms: window.__rv03Editor.drawMs, n: window.__rv03Editor.draws },
      long: window.__rv03Editor.long.length,
    }));
  const visibleTabs = () =>
    editor.evaluate(() =>
      [...document.querySelectorAll('.dv-tab.dv-active-tab')].map((t) => t.textContent),
    );

  const setup = async (id) => {
    if (id === 'edit') {
      await setPlay('edit');
      await tab('Code').click();
    } else if (id === 'standalone') {
      await tab('Code').click();
      await setPlay('standalone');
    } else if (id === 'pie' || id === 'pie-scene') {
      await setPlay('pie');
      await tab('Game view').click();
      if (id === 'pie-scene') {
        // Scene view and Game view share one dock group: split the Scene view out beside the Game view
        // so both are visible (dragging the tab onto the right edge of the group's panel area)
        await tab('Scene view').click();
        const panel = editor
          .locator('.dv-groupview', { has: tab('Scene view') })
          .locator('.dv-content-container');
        const box = await panel.boundingBox();
        await tab('Scene view').dragTo(panel, {
          targetPosition: { x: box.width - 12, y: box.height / 2 },
        });
        await sceneInGraph(true);
        await page.waitForFunction(() => window.__renderRiffTest.gameTab.stats().open, null, {
          timeout: 15000,
        });
      }
    }
  };
  const teardown = async (id) => {
    if (id === 'pie-scene') {
      await tab('Code').click();
      await sceneInGraph(false).catch(() => {});
    }
  };

  const delta = (a, b, out, ed, key) => {
    const o0 = a.out[key];
    const o1 = b.out[key];
    const e0 = a.ed[key];
    const e1 = b.ed[key];
    if (!o1 || !e1) return null;
    return {
      view: e1.view,
      bitmap: e1.size,
      sentPerS: r2((o1.sent - o0.sent) / out),
      receivedPerS: r2((e1.received - e0.received) / out),
      dropped: o1.dropped - o0.dropped,
      errors: o1.errors - o0.errors + (e1.errors - e0.errors),
      createMs: stats(o1.createMs),
      postMs: stats(o1.postMs),
      latencyMs: stats(e1.latencyMs),
    };
  };

  for (const id of wantRows) {
    console.log(`${tag} row ${id}: ${warmup} s warm-up + ${seconds} s (load ${loads().join('/')})`);
    await setup(id);
    await page.waitForTimeout(warmup * 1000);
    const loadStart = loads();
    const a = { out: await outStreams(), ed: await edStreams() };
    await processInfo(app);
    const s = await sample(page, seconds * 1000);
    const procs = await processInfo(app);
    const b = { out: await outStreams(), ed: await edStreams() };
    const views = await page.evaluate(() =>
      window.__renderRiffTest.graph
        .json()
        ?.views.map((v) => `${v.name} ${v.renderSize.width}x${v.renderSize.height}`),
    );
    const cpu = (role) =>
      Math.round(procs.filter((p) => p.role === role).reduce((x, p) => x + p.cpu, 0) * 10) / 10;
    const { over, twoVsync } = classifyVsyncs(s.intervals);
    const frames = (b.ed.game?.received ?? 0) - (a.ed.game?.received ?? 0);
    const sceneFrames = (b.ed.scene?.received ?? 0) - (a.ed.scene?.received ?? 0);
    const drawn = b.ed.draw.n - a.ed.draw.n;
    const r = {
      mode: await playState(),
      visibleTabs: await visibleTabs(),
      outputTabs: { game: b.out.game.open, scene: b.out.scene.open },
      views,
      interval: stats(s.intervals),
      vsync: r2(classifyVsyncs(s.intervals).vsync),
      over2vsync: over.length,
      over2vsyncValues: over.map(r2),
      twoVsync: twoVsync.length,
      fps: s.intervals.length
        ? r2(1000 / (s.intervals.reduce((x, y) => x + y, 0) / s.intervals.length))
        : null,
      span: stats(s.spans),
      cpu: { output: cpu('output'), editor: cpu('editor'), gpu: cpu('GPU') },
      game: delta(a, b, seconds, null, 'game'),
      scene: delta(a, b, seconds, null, 'scene'),
      editorDrawMsPerFrame: drawn ? r2((b.ed.draw.ms - a.ed.draw.ms) / drawn) : null,
      editorDrawsPerS: r2(drawn / seconds),
      editorCpuMsPerStreamedFrame:
        frames + sceneFrames
          ? r2(((cpu('editor') / 100) * 1000 * seconds) / (frames + sceneFrames))
          : null,
      editorLongTasks: b.ed.long - a.ed.long,
      load: [loadStart, loads()],
    };
    results[id] = r;
    log(id, r);
    await teardown(id);
  }

  // A11: editor long task 200 ms every 1 s for 10 s
  for (const mode of wantA11) {
    console.log(`${tag} A11 ${mode} (load ${loads().join('/')})`);
    await setup(mode === 'standalone' ? 'standalone' : 'pie');
    await page.waitForTimeout(warmup * 1000);
    const base = await sample(page, 10000);
    await editor.evaluate(() => {
      window.__busyRuns = 0;
      window.__busy = setInterval(() => {
        const t = performance.now();
        while (performance.now() - t < 200) {
          /* busy */
        }
        window.__busyRuns++;
      }, 1000);
    });
    const loadStart = loads();
    const busy = await sample(page, 10000);
    const runs = await editor.evaluate(() => {
      clearInterval(window.__busy);
      return window.__busyRuns;
    });
    const q = (xs, p) =>
      [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
    const vsync = classifyVsyncs(base.intervals).vsync;
    const { over, twoVsync } = classifyVsyncs(busy.intervals, vsync);
    const r = {
      runs,
      vsync: r2(vsync),
      base: stats(base.intervals),
      busy: stats(busy.intervals),
      p95Delta: r2(q(busy.intervals, 0.95) - q(base.intervals, 0.95)),
      over2vsync: over.length,
      over2vsyncValues: over.map(r2),
      twoVsync: twoVsync.length,
      pass:
        runs >= 8 &&
        Math.abs(q(busy.intervals, 0.95) - q(base.intervals, 0.95)) < 1 &&
        over.length === 0,
      load: [loadStart, loads()],
    };
    a11[mode] = r;
    log(`A11 ${mode}`, r);
  }
  await setPlay('edit').catch(() => {});

  const out = join(
    root,
    'out',
    'measure',
    `rv03-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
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
        a11,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`${tag} json: ${out}`);
} finally {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(sketchRoot, { recursive: true, force: true });
}
