import { app, ipcMain, utilityProcess } from 'electron';
import { join, resolve } from 'node:path';
import { CHANNELS } from '../shared/channels';
import { isCompileRequest } from '../shared/compiler-protocol';
import { createCompilerHost, type UtilityHandle } from './compiler-host';

/**
 * Where the shader-compiler WASM entry lives. Explicit, never import.meta.url
 * guesses. Packaged: the dist folder ships as an extraResource (outside
 * app.asar) at `<Resources>/shader-compiler-wasm/`.
 */
export function resolveWasmEntry(): string {
  const override = process.env['RENDER_RIFF_WASM_ENTRY'];
  if (override) return override;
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
  ipcMain.handle(CHANNELS.compile, (_e, req: unknown) => {
    if (!isCompileRequest(req)) throw new Error('invalid compile request');
    const { sketchPath, fragmentId, code, revision } = req;
    return host.compile({ sketchPath, fragmentId, code, revision });
  });
  app.on('before-quit', () => host.dispose());
  return { compile: host.compile, wasmEntry };
}
