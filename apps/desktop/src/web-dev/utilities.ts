/** The app's utility processes, run in the dev server's own process (electron-node.ts). */
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { ShaderCompiler } from '@render-riff/shader-compiler-wasm';
import type { CaptureRequest, CapturePortInbound } from '../shared/capture';
import type { UtilityRequest } from '../shared/compiler-protocol';
import { createCompileService } from '../utility/compile-service';
import { createBonjourBrowser } from '../utility/capture/discovery';
import { createCaptureService } from '../utility/capture/service';
import { createUsbmuxClient } from '../utility/capture/usbmux';

/** One end of a main-side MessageChannel (Electron's MessagePortMain, as far as it is used). */
export type NodePort = EventEmitter & {
  postMessage(data: unknown): void;
  start(): void;
  close(): void;
};

export function createPortPair(): [NodePort, NodePort] {
  let closed = false;
  const make = (other: () => NodePort): NodePort => {
    const queue: unknown[] = [];
    let started = false;
    const port = Object.assign(new EventEmitter(), {
      postMessage: (data: unknown) => {
        if (!closed) other().emit('arrived', data);
      },
      start: () => {
        started = true;
        for (const data of queue.splice(0)) port.emit('message', { data });
      },
      close: () => {
        if (closed) return;
        closed = true;
        port.emit('close');
        other().emit('close');
      },
    });
    port.on('arrived', (data) => {
      if (started) port.emit('message', { data });
      else queue.push(data);
    });
    return port;
  };
  const a: NodePort = make(() => b);
  const b: NodePort = make(() => a);
  return [a, b];
}

type Child = EventEmitter & { postMessage(m: unknown, ports?: NodePort[]): void; kill(): void };
const argOf = (args: readonly string[], name: string): string | undefined =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** src/utility/compiler.ts */
function forkCompiler(args: readonly string[]): Child {
  const requireWasm = createRequire(import.meta.url);
  const service = createCompileService(
    () => requireWasm(argOf(args, 'wasm-entry')!) as ShaderCompiler,
  );
  const child = new EventEmitter();
  const send = (m: unknown) => setImmediate(() => child.emit('message', m));
  send({ type: 'ready', wasmLoads: service.wasmLoads });
  return Object.assign(child, {
    postMessage: (m: unknown) => send(service.handle(m as UtilityRequest)),
    kill: () => void child.emit('exit', 0),
  });
}

/** src/utility/capture.ts */
function forkCapture(args: readonly string[]): Child {
  const child = new EventEmitter();
  const send = (m: unknown) => setImmediate(() => child.emit('message', m));
  const service = createCaptureService({
    usbmux: process.platform === 'darwin' ? createUsbmuxClient() : null,
    bonjour: createBonjourBrowser(),
    recordingsDir: argOf(args, 'recordings-dir') ?? null,
    emitStatus: (status) => send({ type: 'status', status }),
  });
  return Object.assign(child, {
    postMessage: (m: unknown, ports: NodePort[] = []) => {
      const port = ports[0];
      if (!port) return void service.handle(m as CaptureRequest).then(send);
      service.attachPort({
        postMessage: (x) => port.postMessage(x),
        onMessage: (cb) => {
          port.on('message', (e: { data: CapturePortInbound }) => cb(e.data));
          port.start();
        },
        close: () => port.close(),
      });
    },
    kill: () => {
      service.dispose();
      child.emit('exit', 0);
    },
  });
}

export function forkUtility(name: string, args: readonly string[]): Child {
  if (name === 'render-riff-compiler') return forkCompiler(args);
  if (name === 'render-riff-capture') return forkCapture(args);
  throw new Error(`no utility ${name} in the browser version`);
}
