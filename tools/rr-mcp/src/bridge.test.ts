import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bridgeCall, closeBridge, createBridge } from './bridge';
import type { ApiInstance } from '../../../apps/desktop/src/main/api/discovery';

type Fake = { server: Server; sockets: Set<Socket>; connections: number };

let dir = '';
let fakes: Fake[] = [];
let n = 0;
afterEach(() => {
  for (const f of fakes) {
    for (const s of f.sockets) s.destroy();
    f.server.close();
  }
  fakes = [];
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

const sockPath = () =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\rr-mcp-bridge-test-${process.pid}-${n++}`
    : join(dir, `s${n++}.sock`);

/** A fake app: hello + echo, counting connections. */
function listen(path: string): Promise<Fake> {
  const f: Fake = { server: createServer(), sockets: new Set(), connections: 0 };
  f.server.on('connection', (s) => {
    f.connections++;
    f.sockets.add(s);
    s.setEncoding('utf8');
    let buf = '';
    s.on('data', (t: string) => {
      buf += t;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        const result =
          req.method === 'rr.hello'
            ? {
                app: { name: 'render-riff', version: '0', mode: 'dev' },
                apiVersion: 1,
                methods: [],
              }
            : req.params;
        s.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, result })}\n`);
      }
    });
  });
  fakes.push(f);
  return new Promise((resolve) => f.server.listen(path, () => resolve(f)));
}

function describeInstance(pid: number, socket: string, startedAt: number): ApiInstance {
  return {
    kind: 'render-riff-instance',
    version: 1,
    pid,
    socket,
    token: 'tok',
    projectRoot: '/p',
    worktreeRoot: null,
    appVersion: '0',
    apiVersion: 1,
    mode: 'dev',
    startedAt,
  };
}

const publish = (inst: ApiInstance) =>
  writeFileSync(join(dir, `${inst.pid}.json`), JSON.stringify(inst));

const bridge = () => createBridge({ cwd: '/p', env: { RENDER_RIFF_API: dir } });

describe('bridge', () => {
  it('parallel first calls share one connect (one socket)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rr-mcp-b-'));
    const path = sockPath();
    const app = await listen(path);
    publish(describeInstance(process.pid, path, 1));
    const b = bridge();
    const out = await Promise.all([
      bridgeCall(b, 'echo', { i: 1 }),
      bridgeCall(b, 'echo', { i: 2 }),
      bridgeCall(b, 'echo', { i: 3 }),
    ]);
    expect(out).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);
    expect(app.connections).toBe(1);
    closeBridge(b);
  });

  it('reconnects once within the call when the app restarted', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rr-mcp-b-'));
    const path = sockPath();
    const app = await listen(path);
    publish(describeInstance(process.pid, path, 1));
    const b = bridge();
    expect(await bridgeCall(b, 'echo', { a: 1 })).toEqual({ a: 1 });
    // the app restarts: the old connection dies, a new app listens on a new socket
    for (const s of app.sockets) s.destroy();
    app.server.close();
    const path2 = sockPath();
    const app2 = await listen(path2);
    publish(describeInstance(process.pid, path2, 2));
    await new Promise((r) => setTimeout(r, 20));
    expect(await bridgeCall(b, 'echo', { a: 2 })).toEqual({ a: 2 });
    expect(app2.connections).toBe(1);
    closeBridge(b);
  });

  it('a call failing on a dead connection with no app left says how to recover', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rr-mcp-b-'));
    const path = sockPath();
    const app = await listen(path);
    publish(describeInstance(process.pid, path, 1));
    const b = bridge();
    await bridgeCall(b, 'echo', {});
    for (const s of app.sockets) s.destroy();
    app.server.close();
    await new Promise((r) => setTimeout(r, 20));
    const err = (await bridgeCall(b, 'echo', {}).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toMatch(/npm run dev:bg/);
    closeBridge(b);
  });

  it('skips an instance whose socket does not answer and tries the next', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rr-mcp-b-'));
    const live = sockPath();
    const app = await listen(live);
    const dead = sockPath(); // nobody listens
    // the dead one is newer, so it would be chosen first
    publish(describeInstance(process.pid, dead, 9));
    publish(describeInstance(process.ppid, live, 1));
    const b = bridge();
    expect(await bridgeCall(b, 'echo', { ok: true })).toEqual({ ok: true });
    expect(app.connections).toBe(1);
    closeBridge(b);
  });

  it('all sockets dead: noInstance naming the skipped pids', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rr-mcp-b-'));
    publish(describeInstance(process.pid, sockPath(), 1));
    const b = bridge();
    const err = (await bridgeCall(b, 'echo', {}).catch((e: Error) => e)) as Error;
    expect(err).toMatchObject({ code: 'noInstance' });
    expect(err.message).toContain(`pid ${process.pid}`);
  });
});
