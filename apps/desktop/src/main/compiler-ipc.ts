import { app, ipcMain, utilityProcess } from 'electron';
import { join, resolve } from 'node:path';
import { CHANNELS } from '../shared/channels';
import type { CompileRequest } from '../shared/compiler-protocol';
import { assertCompileRequest } from '../shared/ipc-validation';
import { guardedHandle } from './ipc-guard';
import { createCompilerHost, type UtilityHandle } from './compiler-host';

/**
 * Where the shader-compiler WASM entry lives. Explicit, never import.meta.url
 * guesses. Packaged: the dist folder ships as an extraResource (outside
 * app.asar) at `<Resources>/shader-compiler-wasm/`.
 */
export function resolveWasmEntry(): string {
  // Test-only override; never honoured in a packaged build (it would let the environment
  // swap the compiler code that runs in the utility process).
  const override = process.env['RENDER_RIFF_WASM_ENTRY'];
  if (override && !app.isPackaged) return override;
  if (app.isPackaged) {
    return join(process.resourcesPath, 'shader-compiler-wasm', 'shader_compiler_wasm.js');
  }
  // Dev: app path is apps/desktop; the package sits in the monorepo.
  return resolve(
    app.getAppPath(),
    '../../packages/shader-compiler-wasm/dist/shader_compiler_wasm.js',
  );
}

function forkUtility(wasmEntry: string): UtilityHandle {
  const child = utilityProcess.fork(
    join(import.meta.dirname, 'compiler.js'),
    [`--wasm-entry=${wasmEntry}`],
    { serviceName: 'render-riff-compiler' },
  );
  return {
    post: (m) => child.postMessage(m),
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => child.on('exit', cb),
    kill: () => {
      child.kill();
    },
  };
}

/** Start the compiler utility once and register the single `compile` IPC handler. */
export function setupCompiler() {
  const wasmEntry = resolveWasmEntry();
  const host = createCompilerHost(() => forkUtility(wasmEntry));
  guardedHandle(
    ipcMain,
    CHANNELS.compile,
    (_e, req: unknown) => {
      assertCompileRequest(req);
      const { sketchPath, fragmentId, code, revision } = req as CompileRequest;
      return host.compile({ sketchPath, fragmentId, code, revision });
    },
    ['output'],
  ); // the compiler client lives on the output side
  guardedHandle(
    ipcMain,
    CHANNELS.compileRestart,
    () => {
      host.restart();
    },
    ['output'],
  );
  // e2e only: lets the test force the crash cap from the main process (not reachable by the page).
  if (!app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1') {
    (globalThis as Record<string, unknown>)['__renderRiffCompilerHost'] = host;
  }
  // not `before-quit`: that quit may still be cancelled (MS1)
  app.on('will-quit', () => host.dispose());
  return { compile: host.compile, wasmEntry };
}
