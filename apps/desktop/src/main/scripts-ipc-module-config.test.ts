import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { serializeProjectFile } from '../shared/project';
import { registerSenderRole } from './ipc-guard';

/** SC04 / RC02 C-AZ-4, CC3: `scripts:module-config` is output-only; read failures are logged. */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: () => {},
  },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
}));

const PAGE = 'http://localhost:5173/?role=';
const editorSender = {};
const outputSender = {};
const dir = mkdtempSync(join(tmpdir(), 'rr-scripts-modcfg-'));
const root = join(dir, 'proj');
const logs: string[] = [];
let stop: (() => void) | null = null;

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editorSender, 'editor');
  registerSenderRole(outputSender, 'output');
  mkdirSync(root, { recursive: true });
  const { installScripts } = await import('./scripts-ipc');
  stop = installScripts(
    () => root,
    () => null,
    (m: string) => void logs.push(m),
  ).dispose;
});
afterAll(() => {
  stop?.();
  rmSync(dir, { recursive: true, force: true });
});

const invoke = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: `${PAGE}x` } }, ...args);
const project = (modules: unknown) =>
  serializeProjectFile({ name: 'p', settings: { modules } as never });

describe('scripts:module-config', () => {
  it('C-AZ-4: the editor window is rejected, the output window is served', async () => {
    expect(() => invoke(CHANNELS.scriptsModuleConfig, editorSender)).toThrow(
      /not available to this window/,
    );
    await expect(invoke(CHANNELS.scriptsModuleConfig, outputSender)).resolves.toBeUndefined();
  });

  it('no project.json: nothing configured, nothing logged', async () => {
    logs.length = 0;
    expect(await invoke(CHANNELS.scriptsModuleConfig, outputSender)).toBeUndefined();
    expect(logs).toEqual([]);
  });

  it('reads settings.modules', async () => {
    const modules = { 'render-riff/midi': { enabled: false } };
    writeFileSync(join(root, 'project.json'), project(modules));
    expect(await invoke(CHANNELS.scriptsModuleConfig, outputSender)).toEqual(modules);
  });

  it('CC3: an unreadable project.json is logged and rejects with the reason', async () => {
    logs.length = 0;
    writeFileSync(join(root, 'project.json'), '{ not json');
    await expect(invoke(CHANNELS.scriptsModuleConfig, outputSender)).rejects.toThrow(
      /project\.json/,
    );
    expect(logs.some((l) => l.includes('project.json'))).toBe(true);
  });
});
