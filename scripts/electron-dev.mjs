// `npm run dev` / `npm run dev:bg` launcher (T313): runs `electron-vite dev` in apps/desktop.
// In background mode (RENDER_RIFF_BACKGROUND=1, or CLAUDECODE set without
// RENDER_RIFF_BACKGROUND=0 — same rule as apps/desktop/src/main/window-options.ts) it points
// electron-vite at the LSUIElement Electron copy (scripts/electron-bg.mjs) so the launch cannot
// activate the app. A human running `npm run dev` outside Claude Code gets the stock Electron.
//   node scripts/electron-dev.mjs [--bg] [electron-vite dev args...]
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { electronBgEnv, isBackgroundMode } from './electron-bg.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const env = { ...process.env };
if (args[0] === '--bg') {
  args.shift();
  env.RENDER_RIFF_BACKGROUND = '1';
}

if (isBackgroundMode(env)) Object.assign(env, electronBgEnv());

const bin = join(root, 'node_modules', '.bin', 'electron-vite');
const child = spawn(bin, ['dev', ...args], {
  cwd: join(root, 'apps', 'desktop'),
  stdio: 'inherit',
  env,
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
