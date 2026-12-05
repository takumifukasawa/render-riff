import { existsSync, statSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiError } from '../../shared/api/protocol';
import { apiSocketPath } from './discovery';
import { apiEndpointEnabled } from './enable';
import { startApiEndpoint, stopApiEndpoint, type ApiEndpoint } from './endpoint';

let ep: ApiEndpoint | null = null;
afterEach(async () => {
  if (ep) await stopApiEndpoint(ep);
  ep = null;
});

/** A raw NDJSON client: send lines, read answers in order. */
function client(path: string): Promise<{
  socket: Socket;
  call(msg: object): Promise<Record<string, unknown>>;
  closed: Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    let buf = '';
    const waiting: ((v: Record<string, unknown>) => void)[] = [];
    socket.setEncoding('utf8');
    socket.on('data', (c: string) => {
      buf += c;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        waiting.shift()?.(JSON.parse(line) as Record<string, unknown>);
      }
    });
    const closed = new Promise<void>((r) => socket.on('close', () => r()));
    socket.once('error', reject);
    socket.once('connect', () =>
      resolve({
        socket,
        closed,
        call: (msg) =>
          new Promise((r) => {
            waiting.push(r);
            socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
          }),
      }),
    );
  });
}

const pid = process.pid;

describe('API endpoint over a real local socket (AI01)', () => {
  it('hello with the token, then routed calls; socket file is user-only and removed on stop', async () => {
    const path = apiSocketPath(pid);
    ep = await startApiEndpoint({
      path,
      token: 'tok',
      hello: () => ({ hello: 1 }),
      dispatch: async (m) => {
        if (m === 'busy.thing') throw createApiError('busy', 'drag in progress');
        return { method: m };
      },
    });
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    const c = await client(path);
    expect(await c.call({ id: 1, method: 'rr.status' })).toMatchObject({
      error: { data: { code: 'unauthorized' } },
    });
    expect(await c.call({ id: 2, method: 'rr.hello', params: { token: 'tok' } })).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { hello: 1 },
    });
    expect(await c.call({ id: 3, method: 'rr.status' })).toMatchObject({
      result: { method: 'rr.status' },
    });
    expect(await c.call({ id: 4, method: 'busy.thing' })).toMatchObject({
      error: { code: -32000, data: { code: 'busy' } },
    });
    c.socket.destroy();
    const stopped = ep;
    ep = null;
    await stopApiEndpoint(stopped);
    if (process.platform !== 'win32') expect(existsSync(path)).toBe(false);
  });

  it('a wrong token closes the connection', async () => {
    const path = apiSocketPath(pid);
    ep = await startApiEndpoint({ path, token: 'tok', hello: () => 1, dispatch: async () => 1 });
    const c = await client(path);
    expect(await c.call({ id: 1, method: 'rr.hello', params: { token: 'bad' } })).toMatchObject({
      error: { data: { code: 'unauthorized' } },
    });
    await c.closed;
  });
});

describe('when the endpoint opens (AI01, decision 0021 G)', () => {
  it('on in dev runs, off in packaged / e2e unless the env / switch asks', () => {
    const dev = { ELECTRON_RENDERER_URL: 'http://localhost:5173' };
    expect(apiEndpointEnabled(dev, [], false)).toBe(true);
    expect(apiEndpointEnabled({}, [], false)).toBe(false); // built pages (e2e / measure)
    expect(apiEndpointEnabled({}, [], true)).toBe(false); // packaged
    expect(apiEndpointEnabled({ ...dev, RENDER_RIFF_E2E: '1' }, [], false)).toBe(false);
    expect(
      apiEndpointEnabled({ RENDER_RIFF_E2E: '1', RENDER_RIFF_API_ENDPOINT: '1' }, [], false),
    ).toBe(true);
    expect(apiEndpointEnabled({ RENDER_RIFF_API_ENDPOINT: '1' }, [], true)).toBe(true);
    expect(apiEndpointEnabled({}, ['--render-riff-api'], true)).toBe(true);
    expect(apiEndpointEnabled({ ...dev, RENDER_RIFF_API_ENDPOINT: '0' }, [], false)).toBe(false);
  });
});
