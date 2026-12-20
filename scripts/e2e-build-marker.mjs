// Marks apps/desktop/out-e2e (the e2e build, built WITH test hooks) as complete. F408: dev
// (`npm run dev`, out/), the production build (out/) and the packaged smoke (out-package/) never
// write out-e2e/, so a user's dev run cannot overwrite the e2e build any more. build:e2e writes
// the marker after the build. As a second guard (F405) the marker only counts while no file under
// out-e2e/ is newer than it, so a half-finished or foreign rebuild is still caught.
// e2e/fixtures.ts, e2e/stage3.spec.ts and e2e/run-check.sh refuse to run on a stale marker with a
// clear message instead of timing out 90 s waiting for window.__renderRiffTest.
//   node scripts/e2e-build-marker.mjs write|clear|check   (cwd: apps/desktop)
import process from 'node:process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The e2e build output, relative to apps/desktop. Only build:e2e writes it. */
export const E2E_OUT = 'out-e2e';
export const MARKER = `${E2E_OUT}/.e2e-build`;
export const STALE_MESSAGE =
  `${E2E_OUT}/ is missing or incomplete (never built, or a build was interrupted): ` +
  'run npm run build:e2e -w @render-riff/desktop';
/** The main entry the e2e launchers start (instead of `.`, whose package.json main is out/). */
export const E2E_MAIN = `${E2E_OUT}/main/index.js`;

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

/** `appDir` is apps/desktop (default: cwd). Returns null when out-e2e/ is an e2e build, else a message. */
export function checkMarker(appDir = '.') {
  const marker = join(appDir, MARKER);
  if (!existsSync(marker)) return STALE_MESSAGE;
  return newestMtime(join(appDir, E2E_OUT), marker) > statSync(marker).mtimeMs
    ? STALE_MESSAGE
    : null;
}
export function writeMarker(appDir = '.') {
  mkdirSync(join(appDir, E2E_OUT), { recursive: true });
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
