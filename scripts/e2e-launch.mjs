// How the e2e / measure launchers start the app (F408): from the e2e build output (out-e2e/), not
// from `.` (whose package.json main is out/, the dev / production output).
// Electron's app path is then the directory of the entry (out-e2e/main), not apps/desktop, so the
// paths the main process derives from app.getAppPath() are passed explicitly:
//   RENDER_RIFF_WASM_ENTRY  the shader-compiler WASM (honoured by unpackaged builds only)
//   RENDER_RIFF_SKETCH_ROOT the sketch folder (only when the caller did not set one)
// and the external API endpoint (AI01, decision 0021 F) is kept off (RENDER_RIFF_API_ENDPOINT=0)
// even when the caller's shell has it on: a test that wants it passes its own env on top.
import process from 'node:process';
import { join, resolve } from 'node:path';
import { E2E_MAIN } from './e2e-build-marker.mjs';

/** Playwright `_electron.launch` args. */
export function e2eLaunchArgs(userData) {
  return [E2E_MAIN, `--user-data-dir=${userData}`];
}

/** Env entries every e2e-launched app needs on top of its own. `appDir` is apps/desktop. */
export function e2eLaunchEnv(appDir, env = process.env) {
  const repo = resolve(appDir, '..', '..');
  return {
    RENDER_RIFF_WASM_ENTRY:
      env['RENDER_RIFF_WASM_ENTRY'] ??
      join(repo, 'packages', 'shader-compiler-wasm', 'dist', 'shader_compiler_wasm.js'),
    RENDER_RIFF_SKETCH_ROOT: env['RENDER_RIFF_SKETCH_ROOT'] ?? join(repo, 'sketches'),
    RENDER_RIFF_API_ENDPOINT: '0',
  };
}
