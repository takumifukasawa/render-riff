// npm run measure [-- N]  — apply -> first-frame latency, 1 first + N continuous edits.
// Launches the app in background mode (no focus steal; on macOS through the LSUIElement Electron
// copy from scripts/electron-bg.mjs, so the launch itself cannot activate it), waits for the
// result JSON, adds machine info, prints a docs/references/apply-latency.md table row, and makes
// sure Electron is gone.
//   MEASURE_N=30 (default)   number of continuous edits
//   MEASURE_TIMEOUT_MS=180000
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cpus, release } from 'node:os';
import console from 'node:console';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { electronBgEnv } from './electron-bg.mjs';

const root = resolve(import.meta.dirname, '..');
const n = Number(process.argv[2] ?? process.env.MEASURE_N ?? 30);
const timeoutMs = Number(process.env.MEASURE_TIMEOUT_MS ?? 180000);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(root, 'out', 'measure');
const out = process.env.RENDER_RIFF_MEASURE_OUT ?? join(outDir, `${stamp}.json`);
mkdirSync(outDir, { recursive: true });

const sysctl = (k) => {
  try {
    return execFileSync('sysctl', ['-n', k], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};

console.log(`[measure] 1 first + ${n} continuous edits -> ${out}`);
const child = spawn('npx', ['electron-vite', 'dev'], {
  cwd: join(root, 'apps', 'desktop'),
  detached: true, // own process group so the whole tree can be killed
  stdio: 'ignore',
  env: {
    ...process.env,
    ...electronBgEnv(),
    RENDER_RIFF_BACKGROUND: '1',
    VITE_RENDER_RIFF_MEASURE: String(n),
    RENDER_RIFF_MEASURE_OUT: out,
  },
});

const killTree = () => {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
};
process.on('SIGINT', () => {
  killTree();
  process.exit(130);
});

const exited = new Promise((r) => child.once('exit', r));
const timer = setTimeout(() => {
  console.error(`[measure] timeout after ${timeoutMs} ms`);
  killTree();
}, timeoutMs);
// The app quits itself after writing the result; give electron-vite a moment, then force.
// (Clear the race's own timer too: a pending timer kept the process alive until timeoutMs after
// the result was already printed.)
let raceTimer;
await Promise.race([exited, new Promise((r) => (raceTimer = setTimeout(r, timeoutMs + 1000)))]);
clearTimeout(timer);
clearTimeout(raceTimer);
await new Promise((r) => setTimeout(r, 500));
killTree(); // leftovers (electron-vite dev server) if the group survived

if (!existsSync(out)) {
  console.error('[measure] no result file was written (app failed to start or WebGPU unavailable)');
  process.exit(1);
}
const result = JSON.parse(readFileSync(out, 'utf8'));
result.machine = {
  model: sysctl('hw.model'),
  chip: sysctl('machdep.cpu.brand_string') ?? cpus()[0]?.model,
  macos: sysctl('kern.osproductversion') ?? release(),
};
writeFileSync(out, JSON.stringify(result, null, 2) + '\n');

const f = (v) => (v === null || v === undefined ? '-' : v < 10 ? v.toFixed(2) : v.toFixed(1));
const cell = (p) =>
  ['convert', 'ipc', 'module', 'pipeline', 'frame', 'total']
    .map((s) => `${s} ${f(p[s].median)}/${f(p[s].p95)}`)
    .join(', ');
console.log(
  `[measure] applied ${result.first.total.count} first + ${result.continuous.total.count} continuous, failed ${result.failed}`,
);
console.log(
  '| ' +
    [
      result.date.slice(0, 10),
      `${result.machine.chip} (${result.machine.model}, macOS ${result.machine.macos})`,
      result.electron,
      result.particleCount,
      result.avgFps == null ? '-' : result.avgFps.toFixed(1),
      cell(result.first),
      cell(result.continuous),
    ].join(' | ') +
    ' |',
);
console.log(`[measure] average fps during the run: ${result.avgFps?.toFixed(1) ?? '-'}`);
console.log(`[measure] json: ${out}`);
