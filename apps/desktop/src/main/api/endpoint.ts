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
  MAX_LINE_CHARS,
  MAX_PREAUTH_LINE_CHARS,
  rpcError,
  type ApiSessionDeps,
} from './rpc';

export type ApiEndpoint = {
  readonly server: Server;
  readonly path: string;
  readonly sockets: Set<Socket>;
};

export type ApiEndpointOptions = Pick<
  ApiSessionDeps,
  'token' | 'helloMethod' | 'hello' | 'dispatch' | 'log' | 'audit' | 'maxInFlight'
> & {
  path: string;
  /** Simultaneous connections (default API_MAX_CONNECTIONS); beyond it a connection is refused. */
  maxConnections?: number;
  /** An unauthenticated connection is closed after this long (default API_HELLO_TIMEOUT_MS). */
  helloTimeoutMs?: number;
};

export const API_MAX_CONNECTIONS = 16;
export const API_HELLO_TIMEOUT_MS = 5_000;

const isPipe = (path: string) => path.startsWith('\\\\.\\pipe\\');

/** Listen on `path` (a stale socket file at the same path is replaced). */
export function startApiEndpoint(opts: ApiEndpointOptions): Promise<ApiEndpoint> {
  const sockets = new Set<Socket>();
  const maxConnections = opts.maxConnections ?? API_MAX_CONNECTIONS;
  const helloTimeoutMs = opts.helloTimeoutMs ?? API_HELLO_TIMEOUT_MS;
  const server = createServer((socket) => {
    socket.on('error', () => {});
    if (sockets.size >= maxConnections) {
      opts.log?.('[api] connection refused (too many connections)');
      socket.end(encodeLine(rpcError(null, { code: 'busy', message: 'too many connections' })));
      return;
    }
    sockets.add(socket);
    socket.setEncoding('utf8');
    const decoder = createLineDecoder(MAX_PREAUTH_LINE_CHARS);
    const session = createApiSession({
      token: opts.token,
      helloMethod: opts.helloMethod,
      hello: opts.hello,
      dispatch: opts.dispatch,
      log: opts.log,
      ...(opts.audit ? { audit: opts.audit } : {}),
      ...(opts.maxInFlight !== undefined ? { maxInFlight: opts.maxInFlight } : {}),
      send: (line) => {
        if (!socket.destroyed) socket.write(line);
      },
      close: () => socket.end(),
    });
    // an idle unauthenticated connection does not live forever
    const helloTimer = setTimeout(() => {
      if (session.authed || session.closed) return;
      opts.log?.(`[api] connection closed (no ${opts.helloMethod} in time)`);
      if (!socket.destroyed)
        socket.write(
          encodeLine(
            rpcError(null, {
              code: 'unauthorized',
              message: `${opts.helloMethod} deadline passed`,
            }),
          ),
        );
      closeApiSession(session);
    }, helloTimeoutMs);
    helloTimer.unref();
    socket.on('data', (chunk: string) => {
      if (session.closed) return;
      decoder.maxLine = session.authed ? MAX_LINE_CHARS : MAX_PREAUTH_LINE_CHARS;
      const lines = feedLineDecoder(decoder, chunk);
      if (lines === 'overflow') {
        socket.write(encodeLine(rpcError(null, { code: 'parse', message: 'line too long' })));
        closeApiSession(session);
        return;
      }
      for (const line of lines) void execLineApiSession(session, line);
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      session.closed = true;
      sockets.delete(socket);
    });
  });
  return new Promise((resolve, reject) => {
    // a stale socket file at the path is replaced; one that cannot be removed (someone else's)
    // rejects instead of throwing out of the caller (the endpoint stays off, the app goes on)
    try {
      if (!isPipe(opts.path)) rmSync(opts.path, { force: true });
    } catch (e) {
      reject(e);
      return;
    }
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
