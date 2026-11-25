// Utility-process entry (electron-vite main-side entry, forked once by main).
// Loads the shader-compiler WASM once from an explicit path given by main
// (argv `--wasm-entry=<path>`) and serves compile requests over parentPort.
import { createRequire } from 'node:module';
import type { ShaderCompiler } from '@render-riff/shader-compiler-wasm';
import type { UtilityMessage, UtilityRequest } from '../shared/compiler-protocol';
import { createCompileService } from './compile-service';

const parentPort = process.parentPort;
const prefix = '--wasm-entry=';
const entry = process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);

function send(m: UtilityMessage): void {
  parentPort.postMessage(m);
}

if (!entry) {
  throw new Error('compiler utility: --wasm-entry=<path> not provided');
}

const requireWasm = createRequire(import.meta.url);
const service = createCompileService(() => requireWasm(entry) as ShaderCompiler);
send({ type: 'ready', wasmLoads: service.wasmLoads });

parentPort.on('message', (e) => {
  send(service.handle(e.data as UtilityRequest));
});
