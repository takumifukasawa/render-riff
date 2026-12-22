// A raw NDJSON JSON-RPC client of the external API (decision 0021 B) for e2e specs: connects to
// the socket of a launched app's discovery file and authenticates with `rr.hello`.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoveryFile, type ApiInstance } from '../src/main/api/discovery';
import { expect, launchApp } from './fixtures';

export type ApiClient = {
  socket: Socket;
  call(method: string, params?: unknown): Promise<Record<string, unknown>>;
  /** The `result` of a call that must succeed. */
  result<T>(method: string, params?: unknown): Promise<T>;
  /** The `error.data` of a call that must be refused (always has `code`). */
  refused(
    method: string,
    params?: unknown,
  ): Promise<{ code: string; path?: string } & Record<string, unknown>>;
};

export function rawClient(path: string): Promise<ApiClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const waiting = new Map<number, (v: Record<string, unknown>) => void>();
    let buf = '';
    let next = 1;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)) as Record<string, unknown>;
        buf = buf.slice(i + 1);
        waiting.get(msg['id'] as number)?.(msg);
        waiting.delete(msg['id'] as number);
      }
    });
    socket.once('error', reject);
    socket.once('connect', () => {
      const call: ApiClient['call'] = (method, params) =>
        new Promise((r) => {
          const id = next++;
          waiting.set(id, r);
          socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
      resolve({
        socket,
        call,
        result: async <T>(method: string, params?: unknown) => {
          const r = await call(method, params);
          expect(r['error'], `${method} failed: ${JSON.stringify(r['error'])}`).toBeUndefined();
          return r['result'] as T;
        },
        refused: async (method, params) => {
          const r = await call(method, params);
          expect(r['error'], `${method} was not refused`).toBeDefined();
          return (r['error'] as { data: never }).data;
        },
      });
    });
  });
}

/**
 * Launch an app with the endpoint on, connect and say hello. `dir` holds its discovery file.
 * `env`: more environment for the app (F6-9: `RENDER_RIFF_PLAYER_DIR`).
 * `userData` / `sketchRoot`: as `launchApp` (VI1c: the same project again after a restart).
 */
export async function launchApiApp(
  opts: { env?: Record<string, string>; userData?: string; sketchRoot?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-api-'));
  const app = await launchApp({
    ...opts,
    env: { ...opts.env, RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const pid = app.hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  await client.result('rr.hello', { token: inst.token });
  // both windows answer once booted
  await expect
    .poll(
      async () => {
        const s = await client.result<{ windows: { editor: string; output: string } }>('rr.status');
        return [s.windows.editor, s.windows.output];
      },
      { timeout: 30_000 },
    )
    .toEqual(['up', 'up']);
  return { app, client, dir };
}
