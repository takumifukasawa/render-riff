/**
 * S1b: the API's composition in main. The router works with the endpoint off (nothing listens, no
 * file); with it on, exactly one discovery file appears and goes away on quit.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeApiCall, type ApiInstance } from 'app-mcp-bridge/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppRole } from '../../shared/app-windows';
import type { ApiCall } from '../../shared/api/protocol';
import { CHANNELS } from '../../shared/channels';
import { registerSenderRole } from '../ipc-guard';
import { setupExternalApi, type ExternalApi } from './setup';

const electron = vi.hoisted(() => ({
  ipc: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  appEvents: new Map<string, () => void>(),
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '9.9.9',
    getAppPath: () => '/nowhere',
    on: (name: string, fn: () => void) => electron.appEvents.set(name, fn),
  },
  ipcMain: {
    on: (ch: string, fn: (e: unknown, ...a: unknown[]) => void) => electron.ipc.set(ch, fn),
  },
}));

const DEV_URL = 'http://localhost:5173';
let dir = '';
let listen: ReturnType<typeof vi.spyOn>;

/** A page that answers every call like the window's registry does. */
function fakeWindow(role: AppRole) {
  const webContents = {
    isDestroyed: () => false,
    send: (_ch: string, call: ApiCall) =>
      queueMicrotask(() =>
        fromPage(CHANNELS.apiReply, { id: call.id, ok: true, result: `${role}:${call.method}` }),
      ),
  };
  const fromPage = (ch: string, ...args: unknown[]) =>
    electron.ipc.get(ch)!(
      { sender: webContents, senderFrame: { url: `${DEV_URL}/?role=${role}` } },
      ...args,
    );
  registerSenderRole(webContents, role);
  return {
    win: { isDestroyed: () => false, webContents },
    ready: () => fromPage(CHANNELS.apiReady),
  };
}

function setup(): { api: ExternalApi; ready: () => void; log: string[] } {
  const pages = { editor: fakeWindow('editor'), output: fakeWindow('output') };
  const log: string[] = [];
  const unused = () => Promise.reject(new Error('not used'));
  const api = setupExternalApi({
    live: (role) => pages[role].win as never,
    projectRoot: () => '/work/proj',
    writeTypes: unused,
    listAudio: unused,
    runExport: unused,
    modules: { list: unused, set: unused },
    log: (l) => log.push(l),
  } as Parameters<typeof setupExternalApi>[0]);
  return {
    api,
    ready: () => {
      pages.editor.ready();
      pages.output.ready();
    },
    log,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rr-setup-'));
  listen = vi.spyOn(Server.prototype, 'listen');
  vi.stubEnv('RENDER_RIFF_API', join(dir, 'instances'));
  vi.stubEnv('ELECTRON_RENDERER_URL', DEV_URL);
});
afterEach(() => {
  electron.appEvents.get('will-quit')?.();
  electron.appEvents.clear();
  electron.ipc.clear();
  vi.unstubAllEnvs();
  listen.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

describe('external API with the endpoint off (S1b)', () => {
  it('answers in-process, and nothing listens or is written', async () => {
    vi.stubEnv('RENDER_RIFF_API_ENDPOINT', '0');
    const { api, ready, log } = setup();
    await expect(routeApiCall(api.router, 'selection.get', {})).rejects.toMatchObject({
      apiError: { code: 'noEditor' },
    });
    ready();
    await expect(routeApiCall(api.router, 'selection.get', {})).resolves.toBe(
      'editor:selection.get',
    );
    await expect(routeApiCall(api.router, 'rr.status', {})).resolves.toMatchObject({
      app: { version: '9.9.9', mode: 'dev' },
      windows: { editor: 'up', output: 'up' },
    });
    api.windowGone('output');
    await expect(routeApiCall(api.router, 'rr.status', {})).resolves.toMatchObject({
      windows: { editor: 'up', output: 'down' },
    });
    expect(listen).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
    expect(electron.appEvents.size).toBe(0);
    expect(log).toEqual([]);
  });

  it("RENDER_RIFF_API_REFUSE can name render-riff's own effect (0021 G)", async () => {
    vi.stubEnv('RENDER_RIFF_API_ENDPOINT', '0');
    vi.stubEnv('RENDER_RIFF_API_REFUSE', 'writesProject');
    const { api } = setup();
    const call = routeApiCall(api.router, 'modules.set', { name: 'a', enabled: true });
    await expect(call).rejects.toMatchObject({
      apiError: {
        code: 'disabled',
        message:
          'refused from the API by the method policy (decision 0021 G): modules.set has effect writesProject (RENDER_RIFF_API_REFUSE)',
      },
    });
  });
});

describe('external API with the endpoint on', () => {
  it('writes this instance as before and removes it on quit', async () => {
    vi.stubEnv('RENDER_RIFF_API_ENDPOINT', '1');
    const { log } = setup();
    const file = join(dir, 'instances', `${process.pid}.json`);
    await vi.waitFor(() => expect(log.join()).toContain('[api] listening'));
    const inst = JSON.parse(readFileSync(file, 'utf8')) as ApiInstance;
    expect(inst).toEqual({
      kind: 'render-riff-instance',
      version: 1,
      pid: process.pid,
      socket: expect.stringContaining(
        process.platform === 'win32' ? 'render-riff-' : `rr-${process.pid}.sock`,
      ),
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      projectRoot: '/work/proj',
      worktreeRoot: null,
      appVersion: '9.9.9',
      apiVersion: 1,
      mode: 'dev',
      startedAt: expect.any(Number),
    });
    expect(log.join()).not.toContain(inst.token);
    expect(listen).toHaveBeenCalledTimes(1);
    electron.appEvents.get('will-quit')!();
    expect(existsSync(file)).toBe(false);
  });
});
