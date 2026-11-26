// Background Electron bundle (T313): a copy of node_modules/electron/dist/Electron.app whose
// Info.plist has LSUIElement=true, so macOS starts it as an agent app (no Dock icon, no menu bar,
// never activated at launch). The app's own background mode (setActivationPolicy('accessory') +
// showInactive, apps/desktop/src/main/window-options.ts) runs too late to stop the launch-time
// activation of a regular bundle; the bundle flag acts before any app code. All non-interactive
// launchers (dev:bg / dev under CLAUDECODE, e2e fixtures, measure.mjs) run this copy.
//
//   node scripts/electron-bg.mjs [--strict]   build/refresh the copy (idempotent; postinstall).
//                                             Errors exit 0 unless --strict.
//   ensureElectronBg() -> dir for ELECTRON_OVERRIDE_DIST_PATH; electronBgExecutable() -> binary
//   (Playwright executablePath); electronBgEnv() -> both env vars (electron pkg + electron-vite)
//
// Cache: node_modules/.cache/render-riff/electron-bg/ (Electron.app + stamp.json). Rebuilt when
// the Electron version or the recipe changes. macOS only: elsewhere every helper returns null
// and callers fall back to the stock binary.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import console from 'node:console';
import process from 'node:process';

const root = resolve(import.meta.dirname, '..');
/** Bump when the recipe below changes so existing caches are rebuilt. */
const RECIPE = 1;

/**
 * Same rule as isBackgroundMode() in apps/desktop/src/main/window-options.ts (parity is tested in
 * apps/desktop/src/main/electron-bg.test.ts): RENDER_RIFF_BACKGROUND=1 forces it, =0 opts out,
 * otherwise CLAUDECODE (set in every Claude Code shell) turns it on.
 */
export function isBackgroundMode(env) {
  if (env.RENDER_RIFF_BACKGROUND === '1') return true;
  if (env.RENDER_RIFF_BACKGROUND === '0') return false;
  return !!env.CLAUDECODE;
}

function electronPackageDir() {
  const require = createRequire(join(root, 'apps', 'desktop', 'package.json'));
  return dirname(require.resolve('electron/package.json'));
}

/** Directory to use as ELECTRON_OVERRIDE_DIST_PATH (holds Electron.app). */
export function cacheDir() {
  return join(root, 'node_modules', '.cache', 'render-riff', 'electron-bg');
}

function stampFor(pkgDir) {
  const version = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version;
  return { recipe: RECIPE, electron: version, LSUIElement: true };
}

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Build the LSUIElement copy if missing or stale. Returns the dist dir (for
 * ELECTRON_OVERRIDE_DIST_PATH), or null off macOS / when Electron is not installed.
 */
export function ensureElectronBg({ quiet = false } = {}) {
  if (process.platform !== 'darwin') return null;
  const log = (m) => quiet || console.log(`electron-bg: ${m}`);
  let pkgDir;
  try {
    pkgDir = electronPackageDir();
  } catch {
    log('electron is not installed; skipped');
    return null;
  }
  const src = join(pkgDir, 'dist', 'Electron.app');
  if (!existsSync(src)) {
    log(`${src} is missing (run: node node_modules/electron/install.js); skipped`);
    return null;
  }
  const dir = cacheDir();
  const app = join(dir, 'Electron.app');
  const stampPath = join(dir, 'stamp.json');
  const stamp = JSON.stringify(stampFor(pkgDir));
  if (existsSync(app) && existsSync(stampPath) && readFileSync(stampPath, 'utf8') === stamp) {
    return dir;
  }

  log(`building ${app} (LSUIElement copy of Electron ${stampFor(pkgDir).electron})`);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `Electron.app.tmp-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  try {
    run('cp', ['-c', '-R', src, tmp]); // APFS clone: instant, no extra disk
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    run('cp', ['-R', src, tmp]);
  }
  const plist = join(tmp, 'Contents', 'Info.plist');
  run('plutil', ['-replace', 'LSUIElement', '-bool', 'YES', plist]);
  // Electron's dist is only linker-signed (no sealed resources: `codesign --verify` already fails
  // on the stock bundle, and it launches anyway). Re-sign the copy ad-hoc so it carries a valid
  // seal over the edited Info.plist instead of an inconsistent one.
  run('codesign', ['--force', '--deep', '-s', '-', tmp]);
  run('codesign', ['--verify', '--deep', tmp]);
  rmSync(app, { recursive: true, force: true });
  renameSync(tmp, app);
  writeFileSync(stampPath, stamp);
  return dir;
}

/** Path to the LSUIElement Electron binary (Playwright executablePath / ELECTRON_EXEC_PATH). */
export function electronBgExecutable(opts) {
  const dir = ensureElectronBg(opts);
  if (!dir) return null;
  const pathTxt = readFileSync(join(electronPackageDir(), 'path.txt'), 'utf8').trim();
  return join(dir, pathTxt);
}

/**
 * Env overrides that make every Electron launcher use the LSUIElement copy: the `electron` npm
 * package honours ELECTRON_OVERRIDE_DIST_PATH, electron-vite only ELECTRON_EXEC_PATH.
 * Empty off macOS.
 */
export function electronBgEnv(opts) {
  const exe = electronBgExecutable(opts);
  if (!exe) return {};
  return { ELECTRON_OVERRIDE_DIST_PATH: cacheDir(), ELECTRON_EXEC_PATH: exe };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  if (process.platform !== 'darwin') {
    console.log('electron-bg: not macOS; nothing to do');
  } else {
    try {
      const exe = electronBgExecutable();
      if (exe) console.log(`electron-bg: ready ${exe}`);
    } catch (e) {
      // Never fail `npm install` over this; the launchers retry lazily and fail loudly there.
      console.error(`electron-bg: could not build the LSUIElement copy: ${String(e)}`);
      process.exitCode = process.argv.includes('--strict') ? 1 : 0;
    }
  }
}
