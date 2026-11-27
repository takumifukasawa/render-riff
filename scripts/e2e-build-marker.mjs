// Marks apps/desktop/out as built WITH test hooks (build:e2e writes it; the build script
// removes it first). e2e/fixtures.ts and e2e/run-check.sh refuse to run without it, because a
// later production build (e.g. the packaged smoke) leaves out/ without the hooks and Playwright
// would only time out waiting for window.__renderRiffTest.
//   node scripts/e2e-build-marker.mjs write|clear|check   (cwd: apps/desktop)
import process from 'node:process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

export const MARKER = 'out/.e2e-build';
export const STALE_MESSAGE =
  'out/ is not an e2e build (no test hooks; a production build or the packaged smoke overwrote it). ' +
  'Run: npm run build:e2e -w @render-riff/desktop';

const cmd = process.argv[1]?.endsWith('e2e-build-marker.mjs') ? process.argv[2] : undefined;
if (cmd === 'write') {
  mkdirSync('out', { recursive: true });
  writeFileSync(MARKER, `${new Date().toISOString()}\n`);
} else if (cmd === 'clear') {
  rmSync(MARKER, { force: true });
} else if (cmd === 'check') {
  if (!existsSync(MARKER)) {
    process.stderr.write(STALE_MESSAGE + '\n');
    process.exit(1);
  }
}
