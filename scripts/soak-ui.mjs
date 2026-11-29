// UI soak (P01): keeps the BUILT app (test-hook build) running for minutes and samples what grows.
//
//   npm run build:e2e -w @render-riff/desktop          # once (test hooks + soak probes)
//   node scripts/soak-ui.mjs --mode idle --minutes 15 [--interval 30] [--out out/soak/idle.json]
//   node scripts/soak-ui.mjs --mode busy --minutes 15 [--interval 30] [--out out/soak/busy.json]
//   [--gc-output]   also force a full GC in the output window before each sample
//   [--assert]      exit 1 when an endurance criterion fails (runs of >= 30 min, see endurance())
//   node scripts/soak-ui.mjs --analyze out/soak/busy.json [--assert]   # re-read saved samples
// Run it under `caffeinate -dims` (a locked / sleeping display throttles the output frames and
// looks like a degradation), and wrap it in scripts/frontmost-watch.sh to prove no focus steal
// (that watcher matches ANY Electron app: check the pid it names is this app's).
//
// Modes
//   idle   the app as launched (stage-1 particles, default layout), no input at all
//   busy   stage-3 view open + the synthetic demo clip looping (capture playback), and every few
//          seconds: re-apply the stage-1 shader (alternating texts), F5 layout switch, open/close
//          the scene monitor (Inspector, Production layout)
//
// Launch: the e2e way only (Playwright `_electron`, background mode RENDER_RIFF_BACKGROUND=1, the
// LSUIElement Electron copy from scripts/electron-bg.mjs, a temp --user-data-dir and a temp sketch
// root), so it never takes focus and never touches the real userData or the repo's sketches/.
//
// Every --interval seconds it prints one line and keeps a sample with:
//   rss / cpu per process (main, editor, output, GPU, utility: app.getAppMetrics), JS heap, DOM
//   nodes and event listeners per window (CDP Performance.getMetrics; the editor after a forced
//   full GC, the output only with --gc-output), React commits / rendered
//   function fibers / App renders in the editor, live intervals / pending timeouts / rAF calls per
//   window, GPU objects created / destroyed by kind (output window), output frame interval
//   p50 / p95 (2 s window), GPU frame span, console messages so far, VTDecoderXPCService CPU (ps;
//   split into processes that existed before the launch, which other apps share, and new ones).
// CPU is also taken from `ps` (cumulative CPU time per pid between samples, 100 = one core). GPU
// utilisation of the whole GPU (powermetrics / ioreg) needs sudo and is NOT measured here.
// At the end it prints a table (metric, start, end, slope per 10 min, least-squares line at 4 h)
// and writes the samples as
// JSON to --out (default out/soak/<mode>-<stamp>.json). Needs a Mac with WebGPU.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { register } from 'tsx/esm/api';
import { _electron as electron } from '@playwright/test';
import { electronBgExecutable } from './electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from './e2e-launch.mjs';
import { MARKER, STALE_MESSAGE } from './e2e-build-marker.mjs';

/* global window -- used inside page.evaluate (browser context) */
register();
const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const { seedSketchRoot } = await import('../apps/desktop/e2e/sketch-root.ts');
const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const mode = arg('mode', 'idle');
const minutes = Number(arg('minutes', '10'));
const intervalS = Number(arg('interval', '30'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = arg('out', join(root, 'out', 'soak', `${mode}-${stamp}.json`));
if (!['idle', 'busy'].includes(mode)) throw new Error(`--mode idle|busy, got ${mode}`);
const analyzeFile = arg('analyze', null);
if (analyzeFile) {
  const d = JSON.parse(readFileSync(analyzeFile, 'utf8'));
  report(d.samples, d.mode, d.minutes);
  const ok = endurance(d.samples);
  process.exit(process.argv.includes('--assert') && !ok ? 1 : 0);
}

const { existsSync } = await import('node:fs');
if (!existsSync(join(appDir, MARKER))) {
  console.error(STALE_MESSAGE);
  process.exit(1);
}

const userData = mkdtempSync(join(tmpdir(), 'rr-soak-userdata-'));
const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-soak-sketches-')));
mkdirSync(join(userData, 'recordings'), { recursive: true });
if (mode === 'busy')
  writeFileSync(join(userData, 'recordings', 'demo.rrclip'), await generateDemoClip());

// busy applies: the boot default and a variant of it (a realistic live edit that keeps the cloud
// in view; the tracked sketches/default text diverges to infinity within minutes)
const BASE = readFileSync(
  join(appDir, 'src', 'renderer', 'src', 'fixtures', 'acceleration-default.glsl'),
  'utf8',
);
const texts = [BASE, BASE.replace('* 1.2;', '* 2.0;')];
if (texts[0] === texts[1])
  throw new Error('soak: the busy variant did not change the default text');

const vtAtStart = (() => {
  try {
    return execFileSync('ps', ['-A', '-o', 'pid=,comm='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes('VTDecoderXPCService'))
      .map((l) => Number(l.trim().split(/\s+/)[0]));
  } catch {
    return [];
  }
})();
console.log(`[soak] mode=${mode} minutes=${minutes} interval=${intervalS}s -> ${out}`);
const app = await electron.launch({
  args: e2eLaunchArgs(userData),
  cwd: appDir,
  executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
  env: {
    ...process.env,
    ...e2eLaunchEnv(appDir),
    RENDER_RIFF_BACKGROUND: '1',
    RENDER_RIFF_SKETCH_ROOT: sketchRoot,
    RENDER_RIFF_E2E: '1',
  },
});
let consoleCount = 0;
const cleanup = async () => {
  await app.close().catch(() => {});
  rmSync(userData, { recursive: true, force: true });
  rmSync(sketchRoot, { recursive: true, force: true });
};
process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));

const role = (p) => /[?&]role=(output|editor)\b/.exec(p.url())?.[1] ?? null;
const t0 = Date.now();
let output;
let editor;
while (!output || !editor) {
  const ws = app.windows();
  output = ws.find((w) => role(w) === 'output');
  editor = ws.find((w) => role(w) === 'editor');
  if (Date.now() - t0 > 90_000) throw new Error('app windows not found');
  if (!output || !editor) await app.waitForEvent('window', { timeout: 1000 }).catch(() => {});
}
for (const p of [output, editor]) p.on('console', () => consoleCount++);
for (const p of [output, editor])
  await p.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90_000 });
await output.waitForFunction(() => window.__renderRiffTest.engineStats().frames > 30, null, {
  timeout: 60_000,
});
const cdp = {
  output: await output.context().newCDPSession(output),
  editor: await editor.context().newCDPSession(editor),
};
for (const s of Object.values(cdp)) await s.send('Performance.enable');

const layout = () => editor.locator('[data-ui-layout]').getAttribute('data-ui-layout');
const toLayout = async (name) => {
  if ((await layout()) !== name) await editor.keyboard.press('F5');
  for (let i = 0; i < 50 && (await layout()) !== name; i++) await sleep(100);
};

if (mode === 'busy') {
  await editor.keyboard.press('Control+Shift+C');
  await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  const pb = await output.evaluate(() =>
    window.api.capture.play({ file: 'demo.rrclip', loop: true }),
  );
  console.log(`[soak] playback active=${pb.active}`);
}

/** process type -> {rssMB, cpu}; renderers by window role */
const processes = async () => {
  const r = await app.evaluate(({ app: a, BrowserWindow }) => ({
    metrics: a.getAppMetrics(),
    windows: BrowserWindow.getAllWindows().map((w) => ({
      url: w.webContents.getURL(),
      pid: w.webContents.getOSProcessId(),
    })),
  }));
  const byPid = new Map(r.windows.map((w) => [w.pid, /role=(\w+)/.exec(w.url)?.[1] ?? 'monitor']));
  const outp = {};
  for (const m of r.metrics) {
    let name =
      m.type === 'Browser' ? 'main' : m.type === 'Tab' ? (byPid.get(m.pid) ?? 'tab') : m.type;
    if (m.type === 'Utility') name = `utility:${m.serviceName ?? m.name ?? m.pid}`;
    const prev = outp[name];
    const rss = m.memory.workingSetSize / 1024;
    const cpu = m.cpu.percentCPUUsage;
    const cpuPs = psCpu(m.pid);
    outp[name] = prev
      ? { rssMB: prev.rssMB + rss, cpu: prev.cpu + cpu, cpuPs: (prev.cpuPs ?? 0) + (cpuPs ?? 0) }
      : { rssMB: rss, cpu, cpuPs };
  }
  return outp;
};
// CPU % per pid from `ps` cumulative CPU time between two samples (independent of Electron's
// percentCPUUsage; 100 = one core).
const psLast = new Map();
let psTable = new Map();
const readPs = () => {
  psTable = new Map();
  try {
    for (const l of execFileSync('ps', ['-A', '-o', 'pid=,time='], { encoding: 'utf8' }).split(
      '\n',
    )) {
      const [pid, time] = l.trim().split(/\s+/);
      if (!pid || !time) continue;
      const parts = time.split(':').map(Number); // [[h:]m:]s.cc
      const secs = parts.reduce((a, v) => a * 60 + v, 0);
      psTable.set(Number(pid), secs);
    }
  } catch {
    /* ps unavailable */
  }
};
const psCpu = (pid) => {
  const now = Date.now();
  const cpuS = psTable.get(pid);
  if (cpuS === undefined) return null;
  const prev = psLast.get(pid);
  psLast.set(pid, { now, cpuS });
  return prev ? ((cpuS - prev.cpuS) / ((now - prev.now) / 1000)) * 100 : null;
};
// VideoToolbox decoder processes are shared system services (a browser tab or a call elsewhere
// keeps one busy too): split the ones that existed before the launch from the ones that appeared
// while the app ran.
const vtList = () => {
  try {
    return execFileSync('ps', ['-A', '-o', 'pid=,%cpu=,comm='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes('VTDecoderXPCService'))
      .map((l) => l.trim().split(/\s+/))
      .map(([pid, cpu]) => ({ pid: Number(pid), cpu: Number(cpu) }));
  } catch {
    return [];
  }
};
const vtBefore = new Set(vtAtStart);
const vtDecoderCpu = () => {
  const l = vtList();
  const sum = (xs) => xs.reduce((s, p) => s + p.cpu, 0);
  return {
    preexisting: sum(l.filter((p) => vtBefore.has(p.pid))),
    appeared: sum(l.filter((p) => !vtBefore.has(p.pid))),
    appearedCount: l.filter((p) => !vtBefore.has(p.pid)).length,
  };
};
// The editor gets a full GC first, so its heap / node / listener counts are what is still
// reachable (not garbage waiting for the collector). The output window is NOT collected by default
// (a forced GC every sample would hide garbage-driven effects there); --gc-output does it too.
const gcOutput = process.argv.includes('--gc-output');
const perf = async (s, gc) => {
  if (gc) await s.send('HeapProfiler.collectGarbage');
  const { metrics } = await s.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return {
    heapMB: m.JSHeapUsedSize / 1048576,
    nodes: m.Nodes,
    listeners: m.JSEventListeners,
    documents: m.Documents,
    taskS: m.TaskDuration,
    scriptS: m.ScriptDuration,
    layouts: m.LayoutCount,
    styles: m.RecalcStyleCount,
  };
};
const pct = (a, q) => {
  if (a.length === 0) return null;
  const b = [...a].sort((x, y) => x - y);
  return b[Math.min(b.length - 1, Math.floor(q * b.length))];
};

// the app's own pids, so a frontmost-watch.sh report naming an Electron pid can be attributed
const appPids = await app.evaluate(({ app: a }) =>
  a.getAppMetrics().map((m) => `${m.type}:${m.pid}`),
);
console.log(`[soak] app pids ${appPids.join(' ')}`);

const samples = [];
const sample = async () => {
  const intervals = await output.evaluate(() => window.__renderRiffTest.timing.intervals(2000));
  const host = await output.evaluate(() => window.__renderRiffTest.graph.stats());
  // stage-1 particle state (first 4096): how far out they are, how fast, how many are not finite
  const particles = await output.evaluate(async () => {
    const f = await window.__renderRiffTest.readParticles(4096);
    let maxR = 0;
    let sumR = 0;
    let maxV = 0;
    let bad = 0;
    let n = 0;
    for (let i = 0; i + 7 < f.length; i += 8) {
      const [x, y, z, , vx, vy, vz] = f.slice(i, i + 7);
      const r = Math.hypot(x, y, z);
      const v = Math.hypot(vx, vy, vz);
      if (!Number.isFinite(r) || !Number.isFinite(v)) {
        bad++;
        continue;
      }
      n++;
      sumR += r;
      maxR = Math.max(maxR, r);
      maxV = Math.max(maxV, v);
    }
    return { meanR: n ? sumR / n : null, maxR, maxV, nonFinite: bad };
  });
  readPs();
  const s = {
    t: (Date.now() - t0) / 1000,
    proc: await processes(),
    vtDecoderCpu: vtDecoderCpu(),
    perf: { editor: await perf(cdp.editor, true), output: await perf(cdp.output, gcOutput) },
    probes: {
      editor: await editor.evaluate(() => window.__renderRiffSoak?.snapshot() ?? null),
      output: await output.evaluate(() => window.__renderRiffSoak?.snapshot() ?? null),
    },
    frame: { p50: pct(intervals, 0.5), p95: pct(intervals, 0.95), n: intervals.length },
    gpuSpanMs: host.timings.frameSpanMs,
    gpuPassSumMs: host.timings.passes.reduce((a, p) => a + (p.gpuMs ?? 0), 0),
    gpuPasses: host.timings.passes,
    particles,
    console: consoleCount,
    layout: await layout(),
  };
  samples.push(s);
  const p = s.proc;
  const f = (v, d = 0) => (v == null ? '-' : v.toFixed(d));
  const gpuLive = (snap) =>
    snap
      ? Object.entries(snap.gpu)
          .filter(([, v]) => v.created > 0)
          .map(([k, v]) => `${k}=${v.created}/${v.destroyed}`)
          .join(' ')
      : '-';
  console.log(
    `[soak] t=${f(s.t)} rss main=${f(p.main?.rssMB)} ed=${f(p.editor?.rssMB)} out=${f(p.output?.rssMB)} gpu=${f(p.GPU?.rssMB)}` +
      ` cpu ed=${f(p.editor?.cpu, 1)} out=${f(p.output?.cpu, 1)} gpu=${f(p.GPU?.cpu, 1)} vt=${f(s.vtDecoderCpu.preexisting, 1)}+new:${f(s.vtDecoderCpu.appeared, 1)}` +
      ` heap ed=${f(s.perf.editor.heapMB, 1)} out=${f(s.perf.output.heapMB, 1)}` +
      ` nodes ed=${s.perf.editor.nodes} lis ed=${s.perf.editor.listeners}` +
      ` commits=${s.probes.editor?.react.commits} App=${s.probes.editor?.react.renders.App ?? 0}` +
      ` ivl ed=${s.probes.editor?.timers.liveIntervals} out=${s.probes.output?.timers.liveIntervals}` +
      ` part r=${f(s.particles.meanR, 1)}/${f(s.particles.maxR, 1)} bad=${s.particles.nonFinite} frame p50=${f(s.frame.p50, 1)} p95=${f(s.frame.p95, 1)} span=${f(s.gpuSpanMs, 2)} console=${s.console}` +
      ` gpuobj ${gpuLive(s.probes.output)}`,
  );
};

let busyStep = 0;
const busyTick = async () => {
  const k = busyStep++;
  const text = texts[k % 2];
  await editor.evaluate((t) => window.__renderRiffTest.adopt(t), text);
  await output.evaluate((t) => window.__renderRiffTest.apply(t), text);
  if (k % 4 === 1) await editor.keyboard.press('F5');
  if (k % 8 === 3) {
    await toLayout('production');
    const b = editor.getByTestId('monitor-scene');
    if (await b.count()) {
      await b.click();
      await sleep(1500);
      await b.click();
    }
  }
};

const endAt = t0 + minutes * 60_000;
let nextSample = Date.now();
try {
  while (Date.now() < endAt) {
    if (Date.now() >= nextSample) {
      await sample();
      nextSample += intervalS * 1000;
    }
    if (mode === 'busy') await busyTick().catch((e) => console.error(`[soak] busy step: ${e}`));
    await sleep(mode === 'busy' ? 3000 : 1000);
  }
  await sample();
} finally {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({ mode, minutes, intervalS, appPids, samples }, null, 2) + '\n',
  );
  await cleanup();
}

report(samples, mode, minutes);
const passed = endurance(samples);
console.log(`[soak] json: ${out}`);
if (process.argv.includes('--assert') && !passed) process.exit(1);

/** Trend table: metric, start, end, slope per 10 min (least squares), the fitted line at 4 h. */
function report(samples, mode, minutes) {
  const metrics = {
    'rss main MB': (s) => s.proc.main?.rssMB,
    'rss editor MB': (s) => s.proc.editor?.rssMB,
    'rss output MB': (s) => s.proc.output?.rssMB,
    'rss GPU MB': (s) => s.proc.GPU?.rssMB,
    'cpu editor %': (s) => s.proc.editor?.cpu,
    'cpu output %': (s) => s.proc.output?.cpu,
    'cpu GPU %': (s) => s.proc.GPU?.cpu,
    'cpu main %': (s) => s.proc.main?.cpu,
    'cpu (ps) main %': (s) => s.proc.main?.cpuPs,
    'cpu (ps) editor %': (s) => s.proc.editor?.cpuPs,
    'cpu (ps) output %': (s) => s.proc.output?.cpuPs,
    'cpu (ps) GPU %': (s) => s.proc.GPU?.cpuPs,
    'VTDecoder cpu %, pre-existing processes (other apps too)': (s) => s.vtDecoderCpu.preexisting,
    'VTDecoder cpu %, processes started during the run': (s) => s.vtDecoderCpu.appeared,
    'heap editor MB': (s) => s.perf.editor.heapMB,
    'heap output MB': (s) => s.perf.output.heapMB,
    'nodes editor': (s) => s.perf.editor.nodes,
    'nodes output': (s) => s.perf.output.nodes,
    'listeners editor': (s) => s.perf.editor.listeners,
    'listeners output': (s) => s.perf.output.listeners,
    'DOM elements editor': (s) => s.probes.editor?.dom.elements,
    'react commits editor (total)': (s) => s.probes.editor?.react.commits,
    'react fibers rendered editor (total)': (s) => s.probes.editor?.react.fibersRendered,
    'App renders (total)': (s) => s.probes.editor?.react.renders.App,
    'react commits output (total)': (s) => s.probes.output?.react.commits,
    'live intervals editor': (s) => s.probes.editor?.timers.liveIntervals,
    'live intervals output': (s) => s.probes.output?.timers.liveIntervals,
    'pending timeouts editor': (s) => s.probes.editor?.timers.liveTimeouts,
    'pending timeouts output': (s) => s.probes.output?.timers.liveTimeouts,
    'rAF calls editor (total)': (s) => s.probes.editor?.timers.rafCalls,
    'rAF calls output (total)': (s) => s.probes.output?.timers.rafCalls,
    'editor task s (total)': (s) => s.perf.editor.taskS,
    'output task s (total)': (s) => s.perf.output.taskS,
    'frame p50 ms': (s) => s.frame.p50,
    'frame p95 ms': (s) => s.frame.p95,
    'GPU frame span ms': (s) => s.gpuSpanMs,
    'GPU sum of pass times ms': (s) => s.gpuPassSumMs,
    'stage-1 particles mean radius': (s) => s.particles?.meanR,
    'stage-1 particles max radius': (s) => s.particles?.maxR,
    'stage-1 particles max speed': (s) => s.particles?.maxV,
    'stage-1 particles not finite (of 4096)': (s) => s.particles?.nonFinite,
    'frame count (2 s window)': (s) => s.frame.n,
    'console messages (total)': (s) => s.console,
  };
  const kinds = new Set(samples.flatMap((s) => Object.keys(s.probes.output?.gpu ?? {})));
  for (const k of kinds) {
    metrics[`gpu ${k} created`] = (s) => s.probes.output?.gpu[k]?.created;
    // only these kinds have destroy(); the others are released by GC (no live count)
    if (!['Buffer', 'Texture', 'QuerySet'].includes(k)) continue;
    metrics[`gpu ${k} live (created-destroyed)`] = (s) => {
      const g = s.probes.output?.gpu[k];
      return g ? g.created - g.destroyed : undefined;
    };
  }
  const slope = (xs, ys) => {
    const n = xs.length;
    if (n < 2) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) ** 2;
    }
    return den === 0 ? 0 : (num / den) * 600; // per 10 min
  };
  const fmt = (v) => (v == null ? '-' : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));
  console.log(`\n| metric (${mode}, ${minutes} min) | start | end | slope / 10 min | fit at 4 h |`);
  console.log('|---|---|---|---|---|');
  for (const [name, get] of Object.entries(metrics)) {
    const pts = samples.map((s) => [s.t, get(s)]).filter(([, v]) => typeof v === 'number');
    if (pts.length === 0) continue;
    // skip the first sample for the slope of process metrics (warm-up), keep it for start
    const fit = pts.length > 3 ? pts.slice(1) : pts;
    const xs = fit.map((p) => p[0]);
    const ys = fit.map((p) => p[1]);
    const k = slope(xs, ys);
    // the least-squares line evaluated at t = 4 h (a 4-hour show)
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const at4h = k === null ? null : my + (k / 600) * (4 * 3600 - mx);
    console.log(
      `| ${name} | ${fmt(pts[0][1])} | ${fmt(pts.at(-1)[1])} | ${fmt(k)} | ${fmt(at4h)} |`,
    );
  }
}

/**
 * Endurance criteria (P01, proposed): compares the last 15 min with minutes 5-15 (the first 5 min
 * are warm-up). Needs >= 30 min of samples; prints one line per criterion and returns whether
 * all passed. `--assert` turns a failure into exit code 1.
 */
function endurance(samples) {
  const T = samples.at(-1)?.t ?? 0;
  if (T < 1800) {
    console.log(`[endurance] skipped: ${Math.round(T / 60)} min of samples (needs >= 30)`);
    return true;
  }
  const win = (a, b) => samples.filter((s) => s.t >= a && s.t < b);
  const warm = samples.filter((s) => s.t >= 300);
  const base = win(300, 900);
  const last = win(T - 900, T + 1);
  const num = (xs) => xs.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const mean = (xs) =>
    num(xs).length ? num(xs).reduce((a, b) => a + b, 0) / num(xs).length : null;
  const median = (xs) => {
    const b = num(xs).sort((x, y) => x - y);
    return b.length ? b[Math.floor(b.length / 2)] : null;
  };
  const perHour = (get) => {
    const pts = warm.map((s) => [s.t, get(s)]).filter(([, v]) => typeof v === 'number');
    if (pts.length < 2) return null;
    const mx = mean(pts.map((p) => p[0]));
    const my = mean(pts.map((p) => p[1]));
    let n = 0;
    let d = 0;
    for (const [x, y] of pts) {
      n += (x - mx) * (y - my);
      d += (x - mx) ** 2;
    }
    return d === 0 ? 0 : (n / d) * 3600;
  };
  const results = [];
  const check = (name, value, limit, ok) =>
    results.push({ name, value, limit, ok: value === null || ok });
  const vsync = median(base.map((s) => s.frame.p50));
  check(
    'fps: frame p50 never above minutes 5-15 + 1 ms',
    Math.max(...num(warm.map((s) => s.frame.p50))),
    vsync + 1,
    Math.max(...num(warm.map((s) => s.frame.p50))) <= vsync + 1,
  );
  const p95ok = warm.filter((s) => s.frame.p95 !== null && s.frame.p95 <= 2 * vsync).length;
  check(
    'fps: frame p95 <= 2 vsync in >= 90% of samples',
    p95ok / warm.length,
    0.9,
    p95ok / warm.length >= 0.9,
  );
  const spanBase = mean(base.map((s) => s.gpuSpanMs));
  const spanLast = mean(last.map((s) => s.gpuSpanMs));
  check(
    'GPU: frame span, last 15 min <= 1.5 x minutes 5-15 + 1 ms',
    spanLast,
    1.5 * spanBase + 1,
    spanLast <= 1.5 * spanBase + 1,
  );
  for (const p of ['main', 'editor', 'output', 'GPU']) {
    const b = mean(base.map((s) => s.proc[p]?.cpuPs));
    const l = mean(last.map((s) => s.proc[p]?.cpuPs));
    check(`CPU: ${p} %, last 15 min <= minutes 5-15 + 5`, l, b + 5, l <= b + 5);
    const k = perHour((s) => s.proc[p]?.rssMB);
    check(`memory: ${p} RSS growth MB/h <= 50`, k, 50, k <= 50);
  }
  const heap = perHour((s) => s.perf.editor.heapMB);
  check('memory: editor JS heap (after GC) growth MB/h <= 5', heap, 5, heap <= 5);
  // DOM nodes / listeners differ by layout (Show vs Production): fit each layout on its own
  for (const m of ['nodes', 'listeners']) {
    let worst = null;
    let limit = null;
    for (const name of new Set(warm.map((s) => s.layout))) {
      const of = (s) => (s.layout === name ? s.perf.editor[m] : null);
      const k = perHour(of);
      const b = mean(base.map(of));
      if (k === null || b === null) continue;
      if (worst === null || k / b > worst / limit) {
        worst = k;
        limit = 0.05 * b;
      }
    }
    check(
      `memory: editor ${m} (after GC, per layout) growth per hour <= 5% of minutes 5-15`,
      worst,
      limit,
      worst === null || worst <= limit,
    );
  }
  for (const kind of ['Buffer', 'Texture', 'QuerySet']) {
    const live = (s) => {
      const g = s.probes.output?.gpu[kind];
      return g ? g.created - g.destroyed : null;
    };
    const b = Math.max(...num(base.map(live)));
    const l = Math.max(...num(last.map(live)));
    check(`GPU objects: live ${kind}, last 15 min <= minutes 5-15 + 8`, l, b + 8, l <= b + 8);
  }
  for (const w of ['editor', 'output']) {
    const b = Math.max(...num(base.map((s) => s.probes[w]?.timers.liveIntervals)));
    const l = Math.max(...num(last.map((s) => s.probes[w]?.timers.liveIntervals)));
    check(`timers: live intervals ${w}, last 15 min <= minutes 5-15`, l, b, l <= b);
  }
  const f = (v) => (v === null ? '-' : Number(v).toFixed(2));
  for (const r of results)
    console.log(
      `[endurance] ${r.ok ? 'PASS' : 'FAIL'} ${r.name}: ${f(r.value)} (limit ${f(r.limit)})`,
    );
  return results.every((r) => r.ok);
}
