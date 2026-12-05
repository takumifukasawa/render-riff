/**
 * The external API's local endpoint (decision 0021 A1): a Node `net` server on a Unix socket
 * (macOS / Linux, mode 0600) or a named pipe (Windows). Never a TCP port. One API session per
 * connection (rpc.ts). Plain Node, no Electron.
 */
import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import {
  closeApiSession,
  createApiSession,
  createLineDecoder,
  encodeLine,
  execLineApiSession,
  feedLineDecoder,
  rpcError,
  type ApiSessionDeps,
} from './rpc';

export type ApiEndpoint = {
  readonly server: Server;
  readonly path: string;
  readonly sockets: Set<Socket>;
};

export type ApiEndpointOptions = Pick<ApiSessionDeps, 'token' | 'hello' | 'dispatch' | 'log'> & {
  path: string;
};

const isPipe = (path: string) => path.startsWith('\\\\.\\pipe\\');

/** Listen on `path` (a stale socket file at the same path is replaced). */
export function startApiEndpoint(opts: ApiEndpointOptions): Promise<ApiEndpoint> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    const decoder = createLineDecoder();
    const session = createApiSession({
      token: opts.token,
      hello: opts.hello,
      dispatch: opts.dispatch,
      log: opts.log,
      send: (line) => {
        if (!socket.destroyed) socket.write(line);
      },
      close: () => socket.end(),
    });
    socket.on('data', (chunk: string) => {
      const lines = feedLineDecoder(decoder, chunk);
      if (lines === 'overflow') {
        socket.write(encodeLine(rpcError(null, { code: 'parse', message: 'line too long' })));
        closeApiSession(session);
        return;
      }
      for (const line of lines) void execLineApiSession(session, line);
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      session.closed = true;
      sockets.delete(socket);
    });
  });
  if (!isPipe(opts.path)) rmSync(opts.path, { force: true });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.path, () => {
      server.off('error', reject);
      if (!isPipe(opts.path)) chmodSync(opts.path, 0o600);
      resolve({ server, path: opts.path, sockets });
    });
  });
}

/** Stop listening, drop the connections, remove the socket file. */
export function stopApiEndpoint(ep: ApiEndpoint): Promise<void> {
  for (const s of ep.sockets) s.destroy();
  ep.sockets.clear();
  return new Promise((resolve) => {
    ep.server.close(() => {
      if (!isPipe(ep.path)) rmSync(ep.path, { force: true });
      resolve();
    });
  });
}

/** Synchronous last-resort cleanup (process `exit`): only the socket file. */
export function removeSocketFileSync(path: string): void {
  if (!isPipe(path)) rmSync(path, { force: true });
}
