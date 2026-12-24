/**
 * S1b: a second app built from the reusable pieces only (no file of render-riff's side besides its
 * identity, to prove the two do not meet): one window, two methods, one error code of its own.
 * Endpoint, client and MCP run end to end in plain Node.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RENDER_RIFF_API_IDENTITY } from '../../../apps/desktop/src/main/api/app-identity';
import { createCallLog, withCallLog } from '../../../apps/desktop/src/main/api/call-log';
import {
  discoveryDir,
  listApiInstances,
  writeApiInstance,
} from '../../../apps/desktop/src/main/api/discovery';
import type { ApiAppIdentity } from '../../../apps/desktop/src/main/api/identity';
import {
  closeOpenedEndpoint,
  openApiEndpoint,
  type OpenedEndpoint,
} from '../../../apps/desktop/src/main/api/open-endpoint';
import {
  createApiRouter,
  helloOf,
  registerMainApiHandler,
  routeApiCall,
} from '../../../apps/desktop/src/main/api/router';
import {
  callWindowBridge,
  createWindowBridge,
  goneWindowBridge,
  readyWindowBridge,
  replyWindowBridge,
} from '../../../apps/desktop/src/main/api/window-bridge';
import {
  connectApiHandlerRegistry,
  createApiHandlerRegistry,
  registerApiHandler,
} from '../../../apps/desktop/src/renderer/src/api/registry';
import {
  createApiError,
  type ApiCall,
  type ApiMethodSpec,
} from '../../../apps/desktop/src/shared/api/contract';
import { bridgeConnection, createBridge } from './bridge';
import type { McpApp } from './mcp-app';
import { createMcpServer } from './server';

const FOTO: ApiAppIdentity = {
  id: 'foto-test',
  displayName: 'Foto',
  discoveryKind: 'foto-instance',
  socketPrefix: 'fototest',
  helloMethod: 'foto.hello',
  env: {
    dir: 'FOTO_API',
    endpoint: 'FOTO_API_ENDPOINT',
    refuse: 'FOTO_API_REFUSE',
    testRun: 'FOTO_TEST',
  },
  endpointSwitch: '--foto-api',
  startCommand: 'open Foto',
};

const METHODS: readonly ApiMethodSpec<'photo' | 'main'>[] = [
  {
    name: 'photo.view',
    target: 'main',
    traits: { access: 'read' },
    summary: 'The photo as shown.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: { type: 'object' },
    resultKind: 'image',
  },
  {
    name: 'develop.set',
    target: 'photo',
    traits: { access: 'write', undo: 'app', effects: [] },
    summary: 'Change one setting.',
    params: {
      type: 'object',
      properties: { exposure: { type: 'number' } },
      additionalProperties: false,
    },
    result: { type: 'object' },
  },
];

const FOTO_MCP: McpApp = {
  serverName: 'foto',
  serverVersion: '1.0.0',
  displayName: FOTO.displayName,
  catalogue: METHODS,
  notTools: [FOTO.helloMethod],
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** The app: a router in "main", a registry in its one "window", a function call as the IPC. */
function createFoto(dir: string) {
  const develop = { exposure: 0, open: true };
  const lines: string[] = [];
  let toWindow: ((c: ApiCall) => void) | null = null;
  const bridge = createWindowBridge({
    gone: { photo: 'noWindow' },
    send: (_role, call) => {
      toWindow?.(call);
      return toWindow !== null;
    },
  });
  const router = createApiRouter<'photo'>({
    methods: METHODS,
    callWindow: (role, method, params, ms) => callWindowBridge(bridge, role, method, params, ms),
  });
  registerMainApiHandler(router, 'photo.view', () => {
    const path = join(dir, 'view.png');
    writeFileSync(path, PNG);
    return { path, width: 1, height: 1 };
  });

  const page = createApiHandlerRegistry('photo');
  registerApiHandler(page, 'develop.set', (params) => {
    if (!develop.open) throw createApiError('noPhoto', 'no photo is open', { hint: 'photo.view' });
    develop.exposure = (params as { exposure: number }).exposure;
    return { exposure: develop.exposure };
  });
  connectApiHandlerRegistry(page, {
    onCall: (cb) => {
      toWindow = cb;
      return () => (toWindow = null);
    },
    reply: (r) => replyWindowBridge(bridge, 'photo', r),
    ready: () => readyWindowBridge(bridge, 'photo'),
  });

  const log = createCallLog({
    write: async (l) => lines.push(`${l.method} ${l.outcome}`),
  });
  const open = (): OpenedEndpoint =>
    openApiEndpoint({
      identity: FOTO,
      dir: join(dir, 'instances'),
      hello: () =>
        helloOf(router, { name: FOTO.id, version: '1.0.0', mode: 'packaged', apiVersion: 1 }),
      dispatch: withCallLog(log, (method, params) => routeApiCall(router, method, params)),
      audit: log,
      describe: () => ({
        projectRoot: '/photos',
        worktreeRoot: null,
        appVersion: '1.0.0',
        apiVersion: 1,
        mode: 'packaged',
      }),
      log: () => {},
    });
  return { develop, router, bridge, lines, open };
}

let dir = '';
let opened: OpenedEndpoint | null = null;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'foto-'));
});
afterEach(async () => {
  if (opened) await closeOpenedEndpoint(opened);
  opened = null;
  rmSync(dir, { recursive: true, force: true });
});

/** An MCP client talking to the fake app's MCP server, as Claude Desktop would (cwd "/"). */
async function mcpClient() {
  const conn = bridgeConnection(
    createBridge({
      identity: FOTO,
      app: FOTO_MCP,
      cwd: '/',
      env: { FOTO_API: join(dir, 'instances') },
    }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(FOTO_MCP, conn).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return {
    client,
    close: async () => {
      await client.close();
      conn.close();
    },
  };
}

describe('a second app from the reusable pieces (S1b)', () => {
  it('lists and calls its tools over MCP: a write, an image, its own error code', async () => {
    const foto = createFoto(dir);
    opened = foto.open();
    const file = await opened.opened;
    const { client, close } = await mcpClient();

    expect(client.getServerVersion()).toMatchObject({ name: 'foto', version: '1.0.0' });
    const { tools } = await client.listTools();
    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ['photo_view', true],
      ['develop_set', false],
    ]);

    const set = await client.callTool({ name: 'develop_set', arguments: { exposure: 1.5 } });
    expect(set.isError).toBeFalsy();
    expect(foto.develop.exposure).toBe(1.5);

    const view = (await client.callTool({ name: 'photo_view', arguments: {} })) as {
      content: unknown[];
    };
    expect(view.content[0]).toEqual({
      type: 'image',
      data: PNG.toString('base64'),
      mimeType: 'image/png',
    });

    foto.develop.open = false;
    const refused = await client.callTool({ name: 'develop_set', arguments: { exposure: 0 } });
    expect(refused).toMatchObject({
      isError: true,
      content: [
        {
          text: 'error noPhoto: no photo is open\n{"hint":"photo.view"}\nhint: use the photo_view tool (photo.view)',
        },
      ],
    });
    goneWindowBridge(foto.bridge, 'photo');
    const down = await client.callTool({ name: 'develop_set', arguments: { exposure: 0 } });
    expect(down).toMatchObject({
      isError: true,
      content: [{ text: 'error noWindow: photo window is reloading or missing' }],
    });

    expect(foto.lines).toEqual([
      'foto.hello ok',
      'develop.set ok',
      'photo.view ok',
      'develop.set noPhoto',
      'develop.set noWindow',
    ]);
    await close();
    await closeOpenedEndpoint(opened);
    expect(existsSync(file!)).toBe(false);
  });

  it('with no app running the tools stay listed and a call says how to start it', async () => {
    const { client, close } = await mcpClient();
    expect((await client.listTools()).tools).toHaveLength(2);
    const r = await client.callTool({ name: 'photo_view', arguments: {} });
    expect(JSON.stringify(r)).toContain('No running Foto app found');
    expect(JSON.stringify(r)).toContain('start one with `open Foto`, then retry');
    await close();
  });

  it('the two apps never see each other: other folders, and another kind in a shared one', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const)
      expect(discoveryDir(FOTO, {}, platform, '/h')).not.toBe(
        discoveryDir(RENDER_RIFF_API_IDENTITY, {}, platform, '/h'),
      );
    // each ignores the other's override variable
    expect(discoveryDir(FOTO, { RENDER_RIFF_API: '/x' }, 'darwin', '/h')).toBe(
      '/h/.foto-test/instances',
    );

    const foto = createFoto(dir);
    opened = foto.open();
    await opened.opened;
    const shared = join(dir, 'instances');
    writeApiInstance(shared, {
      kind: RENDER_RIFF_API_IDENTITY.discoveryKind,
      version: 1,
      pid: process.ppid,
      socket: join(dir, 'rr.sock'),
      token: 't',
      projectRoot: '/p',
      worktreeRoot: null,
      appVersion: '0',
      apiVersion: 1,
      mode: 'dev',
      startedAt: 1,
    });
    const pids = (app: ApiAppIdentity) => listApiInstances(app, shared).map((i) => i.pid);
    expect(pids(FOTO)).toEqual([process.pid]);
    expect(pids(RENDER_RIFF_API_IDENTITY)).toEqual([process.ppid]);
  });
});
