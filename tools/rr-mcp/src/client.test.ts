import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { callRpc, closeRpc, connectInstance, isRpcError } from './client';
import type { ApiInstance } from '../../../apps/desktop/src/main/api/discovery';

let server: Server | undefined;
let dir: string | undefined;
afterEach(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function fake(): Promise<ApiInstance> {
  dir = mkdtempSync(join(tmpdir(), 'rr-mcp-'));
  const socket =
    process.platform === 'win32' ? `\\\\.\\pipe\\rr-mcp-test-${process.pid}` : join(dir, 's.sock');
  server = createServer((s) => {
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', (t: string) => {
      buf += t;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        let res: object;
        if (req.method === 'rr.hello')
          res =
            req.params.token === 'tok'
              ? {
                  result: {
                    app: { name: 'render-riff', version: '0', mode: 'dev' },
                    apiVersion: 1,
                    methods: [{ name: 'rr.status', hash: 'h' }],
                  },
                }
              : { error: { code: -32001, message: 'bad token', data: { code: 'unauthorized' } } };
        else if (req.method === 'echo') res = { result: req.params };
        else
          res = {
            error: { code: -32601, message: 'nope', data: { code: 'unknownMethod', path: ['x'] } },
          };
        // answer in two chunks to exercise line buffering
        const line = `${JSON.stringify({ jsonrpc: '2.0', id: req.id, ...res })}\n`;
        s.write(line.slice(0, 5));
        s.write(line.slice(5));
      }
    });
  });
  return new Promise((resolve) =>
    server!.listen(socket, () =>
      resolve({
        kind: 'render-riff-instance',
        version: 1,
        pid: process.pid,
        socket,
        token: 'tok',
        projectRoot: '/p',
        worktreeRoot: null,
        appVersion: '0',
        apiVersion: 1,
        mode: 'dev',
        startedAt: 0,
      }),
    ),
  );
}

describe('rpc client', () => {
  it('hello, calls, error codes from error.data', async () => {
    const inst = await fake();
    const c = await connectInstance(inst, 'rr.hello');
    expect(c.hello?.methods.map((m) => m.name)).toEqual(['rr.status']);
    expect(await callRpc(c, 'echo', { a: 1 })).toEqual({ a: 1 });
    const err = await callRpc(c, 'zzz').catch((e) => e);
    expect(isRpcError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'unknownMethod', data: { path: ['x'] } });
    closeRpc(c);
  });

  it('a wrong token is unauthorized', async () => {
    const inst = await fake();
    const err = await connectInstance({ ...inst, token: 'wrong' }, 'rr.hello').catch((e) => e);
    expect(err).toMatchObject({ code: 'unauthorized' });
  });

  it('a dead socket rejects the connect', async () => {
    const inst = await fake();
    server!.close();
    await expect(connectInstance(inst, 'rr.hello')).rejects.toBeTruthy();
  });
});
