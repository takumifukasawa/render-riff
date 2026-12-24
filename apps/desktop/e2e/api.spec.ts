// AI01 (decision 0021 A / B / F / G): the external API endpoint of the running app.
//  - an e2e app opens no endpoint unless the test asks (the shared app wrote no discovery file);
//  - this spec's own app opts in (RENDER_RIFF_API_ENDPOINT=1, discovery dir RENDER_RIFF_API = a
//    temp dir): its discovery file names the socket and token; a raw NDJSON client is refused
//    before rr.hello, then rr.hello lists the methods and rr.status reads app / project / scene /
//    engine / playing / errors / panic from main and both windows; the file is removed on quit.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RENDER_RIFF_API_IDENTITY as APP } from '../src/main/api/app-identity';
import {
  discoveryDir,
  discoveryFile,
  listApiInstances,
  type ApiInstance,
} from '../src/main/api/discovery';
import { expect, launchApp, test } from './fixtures';

type Client = {
  socket: Socket;
  call(method: string, params?: unknown): Promise<Record<string, unknown>>;
};

function rawClient(path: string): Promise<Client> {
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
    socket.once('connect', () =>
      resolve({
        socket,
        call: (method, params) =>
          new Promise((r) => {
            const id = next++;
            waiting.set(id, r);
            socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          }),
      }),
    );
  });
}

test('the shared e2e app opens no endpoint (e2e runs keep it off unless a test asks)', async ({
  hook,
}) => {
  const pid = hook.app.process().pid!;
  expect(listApiInstances(APP, discoveryDir(APP)).some((i) => i.pid === pid)).toBe(false);
});

test('opt-in app: discovery file, token, rr.hello, rr.status over a raw socket', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-api-'));
  const app = await launchApp({ env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir } });
  let client: Client | null = null;
  try {
    const pid = app.hook.app.process().pid!;
    await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
    const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
    expect(inst).toMatchObject({
      kind: 'render-riff-instance',
      pid,
      projectRoot: app.hook.sketchRoot,
      mode: 'dev',
      apiVersion: 1,
    });
    expect(inst.token).toMatch(/^[0-9a-f]{64}$/);
    expect(listApiInstances(APP, dir).map((i) => i.pid)).toEqual([pid]);

    client = await rawClient(inst.socket);
    // refused before rr.hello
    expect(await client.call('rr.status', {})).toMatchObject({
      error: { data: { code: 'unauthorized' } },
    });
    const hello = await client.call('rr.hello', { token: inst.token });
    expect(hello['result']).toMatchObject({
      app: { name: 'render-riff', mode: 'dev' },
      apiVersion: 1,
    });
    const methods = (hello['result'] as { methods: { name: string; hash: string }[] }).methods;
    expect(methods.map((m) => m.name)).toEqual(expect.arrayContaining(['rr.hello', 'rr.status']));
    for (const m of methods) expect(m.hash).toMatch(/^[0-9a-f]{16}$/);

    // both windows answer once booted (their parts arrive; not 'down')
    await expect
      .poll(
        async () => {
          const r = (await client!.call('rr.status', {}))['result'] as {
            windows: { editor: string; output: string };
            scene: unknown;
          };
          return [r.windows.editor, r.windows.output, r.scene !== null];
        },
        { timeout: 30_000 },
      )
      .toEqual(['up', 'up', true]);
    const status = (await client.call('rr.status', {}))['result'] as Record<string, unknown>;
    expect(status).toMatchObject({
      app: { mode: 'dev' },
      project: { root: app.hook.sketchRoot },
      playing: false,
      panic: 'off',
      windows: { editor: 'up', output: 'up' },
    });
    expect(typeof (status['scene'] as { name: string }).name).toBe('string');
    expect(['ready', 'running']).toContain((status['engine'] as { state: string }).state);
    expect(typeof status['errors']).toBe('number');

    expect(await client.call('nope.method', {})).toMatchObject({
      error: { code: -32601, data: { code: 'unknownMethod' } },
    });
    // internal window methods are not reachable from outside
    expect(await client.call('rr.status.editor', {})).toMatchObject({
      error: { data: { code: 'unknownMethod' } },
    });
  } finally {
    client?.socket.destroy();
    await app.close();
  }
  // removed on quit
  expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual([]);
  rmSync(dir, { recursive: true, force: true });
});
