// npm run measure:budget [-- --seconds 30] [--no-build] [--clip FILE.rrclip] [--no-doc]
// Stage-3 GPU budget (T311): runs the built e2e app (test hooks on, background mode, through the
// LSUIElement Electron copy) with a clip looping, the PointCloud + Voxels + Trails lanes at full
// Throttle (phase A), then the free-particles lane (1M particles) on top (phase B). For SECONDS
// each it samples per-lane GPU ms (timestamp-query of the lane's compute pass, readback ~4 Hz in
// the app, sampled here every 100 ms and de-duplicated), the field's GPU ms, the frame interval
// (requestAnimationFrame) and the submit -> GPU-done wall time per frame, then writes
// docs/references/stage3-budget.md and out/measure/stage3-budget-<stamp>.json.
// The clip is the synthetic demo clip unless --clip (a real recording) is given.
/* global window, performance, requestAnimationFrame, setTimeout -- used inside page.evaluate (browser context) */
import console from 'node:console';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { cpus, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { URL } from 'node:url';
import { register } from 'tsx/esm/api';
import { _electron as electron } from '@playwright/test';
import { electronBgExecutable } from './electron-bg.mjs';

const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const seconds = Number(opt('--seconds', 30));
const clipArg = opt('--clip', null);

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

// Runs in the page: samples for `ms` and returns the raw series.
async function samplePhase(page, ms) {
  return page.evaluate(async (durationMs) => {
    const vfx = window.__renderRiffVfx;
    const field = window.__renderRiffField;
    const st3 = window.__renderRiffStage3;
    st3.frameTimes(true);
    const laneMs = {};
    const alive = {};
    let timing = null;
    const fieldMs = [];
    const frameDt = [];
    let last = performance.now();
    let running = true;
    const raf = () => {
      const now = performance.now();
      frameDt.push(now - last);
      last = now;
      if (running) requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
    const prev = {};
    const t0 = performance.now();
    while (performance.now() - t0 < durationMs) {
      for (const l of vfx.stats()) {
        timing = l.timing ?? timing;
        // the app refreshes a lane's ms ~4 Hz: record a value only when it changed (or first seen)
        if (l.ms != null && prev[l.id] !== l.ms) (laneMs[l.id] ??= []).push(l.ms);
        if (l.ms != null) prev[l.id] = l.ms;
        if (l.alive != null) (alive[l.id] ??= []).push(l.alive);
      }
      const fs = field?.stats();
      const fm = fs?.ms?.field;
      if (fm != null && prev.__field !== fm) fieldMs.push(fm);
      if (fm != null) prev.__field = fm;
      await new Promise((r) => setTimeout(r, 100));
    }
    running = false;
    return { laneMs, alive, timing, fieldMs, frameDt, gpuWall: st3.frameTimes(true) };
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

const results = {};
let electronVersion;
const app = await electron.launch({
  args: ['.', `--user-data-dir=${userData}`],
  cwd: appDir,
  executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
  env: { ...process.env, RENDER_RIFF_BACKGROUND: '1' },
});
try {
  // T411: two windows. `page` = the OUTPUT window (engine hooks), `editor` = the EDITOR window (keys).
  const { page, editor } = await appWindows(app);
  await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90000 });
  electronVersion = await app.evaluate(() => process.versions.electron);
  // The toggle key has one definition (shared/stage3-toggle.ts); a .mjs cannot import .ts, so read it.
  const toggleKey = readFileSync(
    new URL('../apps/desktop/src/shared/stage3-toggle.ts', import.meta.url),
    'utf8',
  ).match(/STAGE3_TOGGLE_KEY = '(.)'/)?.[1];
  if (!toggleKey) throw new Error('STAGE3_TOGGLE_KEY not found in shared/stage3-toggle.ts');
  await editor.keyboard.press(`Control+Shift+${toggleKey.toUpperCase()}`);
  await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30000,
  });
  await page.evaluate(() => window.api.capture.play({ file: 'demo.rrclip', loop: true }));
  const lanes = ['pointcloud', 'voxels', 'trails'];
  await page.evaluate((ls) => ls.forEach((id) => window.__renderRiffVfx.setThrottle(id, 1)), lanes);
  await page.waitForTimeout(5000); // warm-up: pipelines, first frames, pools filling
  const canvas = await page.evaluate(() => {
    const s = window.__renderRiffStage3.state();
    return { width: s.canvas.width, height: s.canvas.height, dpr: window.devicePixelRatio };
  });
  console.log(`[budget] phase A: PointCloud + Voxels + Trails, ${seconds} s`);
  results.A = await samplePhase(page, seconds * 1000);
  console.log('[budget] phase B: + free particles (1M)');
  await page.evaluate(() => window.__renderRiffStage3.setFreeThrottle(1));
  await page.waitForTimeout(3000);
  results.B = await samplePhase(page, seconds * 1000);
  results.canvas = canvas;
} finally {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
}

const summarize = (r) => {
  const lanes = Object.fromEntries(Object.entries(r.laneMs).map(([k, v]) => [k, stats(v)]));
  const sumLanes = ['pointcloud', 'voxels', 'trails'].map((id) => lanes[id]?.median ?? 0);
  // per-moment total: pair the series by index (each is a ~4 Hz series of changed values)
  const n = Math.min(...['pointcloud', 'voxels', 'trails'].map((id) => r.laneMs[id]?.length ?? 0));
  const totals = [];
  for (let i = 0; i < n; i++)
    totals.push(['pointcloud', 'voxels', 'trails'].reduce((a, id) => a + r.laneMs[id][i], 0));
  const dt = r.frameDt.slice(2);
  // quantum: smallest positive difference between distinct lane readings (timestamp resolution)
  const vals = [...new Set(Object.values(r.laneMs).flat())].sort((a, b) => a - b);
  let quantum = null;
  for (let i = 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    if (d > 1e-9 && (quantum === null || d < quantum)) quantum = d;
  }
  const zero = Object.values(r.laneMs)
    .flat()
    .filter((v) => v === 0).length;
  return {
    timing: r.timing,
    lanes,
    alive: Object.fromEntries(Object.entries(r.alive).map(([k, v]) => [k, stats(v)])),
    lanesSumOfMedians: sumLanes.reduce((a, b) => a + b, 0),
    lanesTotal: stats(totals),
    field: stats(r.fieldMs),
    frameMs: stats(dt),
    fps: dt.length ? 1000 / (dt.reduce((a, b) => a + b, 0) / dt.length) : null,
    gpuWall: stats(r.gpuWall),
    quantumMs: quantum,
    zeroReadings: zero,
  };
};
const summary = { A: summarize(results.A), B: summarize(results.B) };
const machine = {
  model: sysctl('hw.model'),
  chip: sysctl('machdep.cpu.brand_string') ?? cpus()[0]?.model,
  macos: sysctl('kern.osproductversion') ?? release(),
};
const date = new Date().toISOString();
const json = {
  date,
  machine,
  electron: electronVersion,
  seconds,
  clip: clipArg ? 'real recording' : 'synthetic demo clip',
  canvas: results.canvas,
  summary,
};
const outDir = join(root, 'out', 'measure');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `stage3-budget-${date.replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify(json, null, 2) + '\n');
console.log(`[budget] json: ${out}`);

const f = (v, d = 2) => (v == null ? '-' : v.toFixed(d));
const row = (name, s) =>
  `| ${name} | ${f(s?.median)} | ${f(s?.p95)} | ${f(s?.max)} | ${s?.n ?? 0} |`;
const A = summary.A;
const B = summary.B;
const BUDGET = 8;
const wall = (s) =>
  s.gpuWall.p95 <= BUDGET
    ? `within ${BUDGET} ms at p95`
    : s.gpuWall.median <= BUDGET
      ? `median within ${BUDGET} ms, p95 above (the wall time includes queueing behind the previous frame)`
      : `above ${BUDGET} ms`;
const verdict = (s) => {
  const t = s.lanesTotal.p95 ?? s.lanesSumOfMedians;
  return t <= BUDGET ? 'within budget' : 'OVER budget';
};
const md = `# Stage 3 GPU budget (T311)

Budget (spec "段階3の合意", 性能): **60 fps, 3 effects at most 8 ms GPU on an M4 Pro**.

Generated by \`npm run measure:budget\` (\`scripts/measure-budget.mjs\`); this file is overwritten by each run.
Raw numbers: \`out/measure/stage3-budget-*.json\` (not committed).

## Setup

| | |
| --- | --- |
| Mac | ${machine.chip} (${machine.model}, macOS ${machine.macos}) |
| Date | ${date.slice(0, 10)} |
| Electron | ${electronVersion} |
| Clip | ${json.clip}, looping (30 fps, 128x96 depth, 320x240 RGB, person + hand in view) |
| Canvas | ${results.canvas.width} x ${results.canvas.height} px (devicePixelRatio ${results.canvas.dpr}) |
| Lanes | PointCloud, Voxels, Trails at Throttle 1 (full); phase B adds the free-particles lane (1M) at Throttle 1 |
| Duration | ${seconds} s per phase after a 5 s warm-up |
| Timing source | ${A.timing === 'gpu' ? 'timestamp-query (GPU)' : `**${A.timing}** (no timestamp-query: CPU encode time, not GPU time)`} |

## Per-lane GPU ms (compute pass of the lane: spawn + update + sort/compact)

Phase A: three effects at full throttle.

| Lane | median ms | p95 ms | max ms | samples |
| --- | ---: | ---: | ---: | ---: |
${row('PointCloud', A.lanes.pointcloud)}
${row('Voxels', A.lanes.voxels)}
${row('Trails', A.lanes.trails)}
| **Sum of the three (paired samples)** | **${f(A.lanesTotal.median)}** | **${f(A.lanesTotal.p95)}** | ${f(A.lanesTotal.max)} | ${A.lanesTotal.n} |
${row('Field (update + splat, one timestamp pair)', A.field)}

Alive particles (median): ${Object.entries(A.alive)
  .filter(([k]) => ['pointcloud', 'voxels', 'trails'].includes(k))
  .map(([k, v]) => `${k} ${f(v.median, 0)}`)
  .join(', ')}.

Phase B: the same plus the free-particles lane.

| Lane | median ms | p95 ms | max ms | samples |
| --- | ---: | ---: | ---: | ---: |
${row('PointCloud', B.lanes.pointcloud)}
${row('Voxels', B.lanes.voxels)}
${row('Trails', B.lanes.trails)}
| **Sum of the three (paired samples)** | **${f(B.lanesTotal.median)}** | **${f(B.lanesTotal.p95)}** | ${f(B.lanesTotal.max)} | ${B.lanesTotal.n} |
${row('Field', B.field)}

## Frame

| Phase | fps (mean) | frame interval median / p95 / max ms | submit -> GPU-done wall median / p95 / max ms |
| --- | ---: | --- | --- |
| A: 3 lanes | ${f(A.fps, 1)} | ${f(A.frameMs.median)} / ${f(A.frameMs.p95)} / ${f(A.frameMs.max)} | ${f(A.gpuWall.median)} / ${f(A.gpuWall.p95)} / ${f(A.gpuWall.max)} |
| B: + free particles | ${f(B.fps, 1)} | ${f(B.frameMs.median)} / ${f(B.frameMs.p95)} / ${f(B.frameMs.max)} | ${f(B.gpuWall.median)} / ${f(B.gpuWall.p95)} / ${f(B.gpuWall.max)} |

## Verdict vs the 8 ms budget

- Three effects (compute passes, timestamp-query), phase A: median ${f(A.lanesTotal.median)} ms, p95 ${f(A.lanesTotal.p95)} ms against 8 ms: **${verdict(A)}**.
- Whole frame, phase A (all passes of the stage-3 view plus the stage-1 Engine underneath, submit -> GPU-done): median ${f(A.gpuWall.median)} ms, p95 ${f(A.gpuWall.p95)} ms: ${wall(A)}. Frame interval p95 ${f(A.frameMs.p95)} ms (${f(A.fps, 1)} fps mean): ${A.frameMs.p95 <= 16.7 ? '60 fps held' : '60 fps NOT held'}.
- Whole frame, phase B (+ free particles, 1M): median ${f(B.gpuWall.median)} ms, p95 ${f(B.gpuWall.p95)} ms: ${wall(B)}. Frame interval p95 ${f(B.frameMs.p95)} ms (${f(B.fps, 1)} fps mean): ${B.frameMs.p95 <= 16.7 ? '60 fps held' : '60 fps NOT held'}. The 8 ms budget is about three effects; the free-particles lane is the stage-1 1M simulation drawn on top and is reported separately.
- Machine: **${machine.chip}** (the spec's target is an M4 Pro: ${/M4 Pro/.test(machine.chip ?? '') ? 'same chip, so this is a direct measurement' : 'a different chip, so treat the numbers as indicative'}).

## Caveats

- **Draw passes are not timed per lane.** The per-lane number is the lane's compute pass only (spawn, update, compaction); the instanced draw of each lane is inside the "submit -> GPU-done wall" figure, which also contains the background pass, the field, the free-particles draw and the stage-1 Engine's own 1M-particle step, and includes queueing behind the previous frame when the GPU is busy.
- **Timestamp coarseness.** On Metal, Chromium's timestamp-query is quantised (about 0.065 ms) and a single reading of a very short pass is 0 or one step. The app therefore reports each lane's (and the field's) GPU ms as the mean of the last 16 readings (\`LaneTimer\` / \`PassTimers\`, \`RollingMean\`; a reading is taken whenever no readback is in flight), which resolves sub-step costs. Smallest distinct step seen between the averaged values: ${A.quantumMs == null ? 'n/a' : `${A.quantumMs.toExponential(2)} ms`}; averaged values of exactly 0: ${A.zeroReadings} (phase A) / ${B.zeroReadings} (phase B). A lane at or below ~0.01 ms is still not resolvable; the sum row and the whole-frame wall time remain the figures to trust for the budget. The unaveraged per-frame path is \`new LaneTimer(device, label, 1)\` (one reading every 250 ms, \`msRaw\` = latest reading).
- Lane ms is a 16-reading rolling mean refreshed with each readback (a few per second or faster); this script samples every 100 ms and keeps changed values only, so each phase holds up to ${seconds * 10} averaged values per lane (consecutive values share most of their window).
- The synthetic demo clip stands in for real iPhone clips (T310); the person / hand cover a large part of the view, which is the heavy case for human-only spawning. Re-run with \`--clip <real>.rrclip\` after T310.
`;
if (!flag('--no-doc')) {
  const doc = join(root, 'docs', 'references', 'stage3-budget.md');
  writeFileSync(doc, md);
  console.log(`[budget] wrote ${doc}`);
}
console.log(md);
