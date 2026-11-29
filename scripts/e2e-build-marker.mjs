// Marks apps/desktop/out as built WITH test hooks. build:e2e writes the marker after the build;
// every other build of out/ (npm run build, the packaged smoke via scripts/package-dir.sh) clears
// it first. As a second guard, the marker only counts while no file under out/ is newer than it,
// so a build that forgot to clear it (F405) is still caught. e2e/fixtures.ts, e2e/stage3.spec.ts
// and e2e/run-check.sh refuse to run on a stale marker with a clear message instead of timing out
// 90 s waiting for window.__renderRiffTest.
//   node scripts/e2e-build-marker.mjs write|clear|check   (cwd: apps/desktop)
import process from 'node:process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MARKER = 'out/.e2e-build';
export const STALE_MESSAGE =
  'out/ has no test hooks (a production build or the packaged smoke overwrote it): ' +
  'run npm run build:e2e -w @render-riff/desktop';

/** Newest mtime (ms) of any file under `dir`, ignoring the marker; 0 when there is none. */
function newestMtime(dir, skip) {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (p === skip) continue;
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p, skip) : statSync(p).mtimeMs);
  }
  return newest;
}

/** `appDir` is apps/desktop (default: cwd). Returns null when out/ is an e2e build, else a message. */
export function checkMarker(appDir = '.') {
  const marker = join(appDir, MARKER);
  if (!existsSync(marker)) return STALE_MESSAGE;
  return newestMtime(join(appDir, 'out'), marker) > statSync(marker).mtimeMs ? STALE_MESSAGE : null;
}
export function writeMarker(appDir = '.') {
  mkdirSync(join(appDir, 'out'), { recursive: true });
  writeFileSync(join(appDir, MARKER), `${new Date().toISOString()}\n`);
}
export function clearMarker(appDir = '.') {
  rmSync(join(appDir, MARKER), { force: true });
}

const cmd = process.argv[1]?.endsWith('e2e-build-marker.mjs') ? process.argv[2] : undefined;
if (cmd === 'write') writeMarker();
else if (cmd === 'clear') clearMarker();
else if (cmd === 'check') {
  const problem = checkMarker();
  if (problem) {
    process.stderr.write(problem + '\n');
    process.exit(1);
  }
}
