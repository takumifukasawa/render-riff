/**
 * NDJSON JSON-RPC 2.0 client of the app's socket (decision 0021 B): connect, the app's hello with the token,
 * then calls. Plain functions over a small data record; one connection serves many calls.
 */
import { connect, type Socket } from 'node:net';
import type { ApiInstance } from '../../../apps/desktop/src/main/api/discovery';
import type { ApiHello } from '../../../apps/desktop/src/shared/api/contract';
import { createRpcError } from './rpc-error';

export { createRpcError, isRpcError } from './rpc-error';

export type RpcClient = {
  readonly socket: Socket;
  readonly pending: Map<number, { resolve(v: unknown): void; reject(e: Error): void }>;
  next: number;
  closed: boolean;
  hello: ApiHello | null;
};

function onData(c: RpcClient, chunks: { buf: string }, text: string): void {
  chunks.buf += text;
  let i: number;
  while ((i = chunks.buf.indexOf('\n')) >= 0) {
    const line = chunks.buf.slice(0, i);
    chunks.buf = chunks.buf.slice(i + 1);
    if (line.trim() === '') continue;
    let msg: { id?: number; result?: unknown; error?: { message?: string; data?: unknown } };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const waiter = typeof msg.id === 'number' ? c.pending.get(msg.id) : undefined;
    if (!waiter) continue;
    c.pending.delete(msg.id!);
    if (msg.error) {
      const data = (msg.error.data ?? {}) as Record<string, unknown>;
      const { code, ...rest } = data;
      waiter.reject(
        createRpcError(typeof code === 'string' ? code : 'internal', msg.error.message ?? '', rest),
      );
    } else waiter.resolve(msg.result);
  }
}

function failAll(c: RpcClient, e: Error): void {
  c.closed = true;
  for (const w of c.pending.values()) w.reject(e);
  c.pending.clear();
}

/** Connect to the instance's socket (no hello yet). */
export function openRpc(socketPath: string): Promise<RpcClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const c: RpcClient = { socket, pending: new Map(), next: 1, closed: false, hello: null };
    const chunks = { buf: '' };
    socket.setEncoding('utf8');
    socket.on('data', (t: string) => onData(c, chunks, t));
    socket.on('close', () =>
      failAll(c, createRpcError('internal', 'connection to the app closed')),
    );
    socket.once('error', (e) => {
      failAll(c, e);
      reject(e);
    });
    socket.once('connect', () => resolve(c));
  });
}

export function callRpc(c: RpcClient, method: string, params?: unknown): Promise<unknown> {
  // `notSent`: nothing was written, so the app cannot have run the call (safe to resend)
  if (c.closed) return Promise.reject(createRpcError('notSent', 'connection to the app closed'));
  return new Promise((resolve, reject) => {
    const id = c.next++;
    c.pending.set(id, { resolve, reject });
    c.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

export function closeRpc(c: RpcClient): void {
  c.socket.destroy();
}

/** Connect to a discovered instance and authenticate with its token. */
export async function connectInstance(inst: ApiInstance, helloMethod: string): Promise<RpcClient> {
  const c = await openRpc(inst.socket);
  try {
    c.hello = (await callRpc(c, helloMethod, { token: inst.token })) as ApiHello;
  } catch (e) {
    closeRpc(c);
    throw e;
  }
  return c;
}
