import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
let schemeHandler: ((req: { url: string }) => Response | Promise<Response>) | null = null;

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  protocol: {
    handle: (_scheme: string, fn: typeof schemeHandler) => {
      schemeHandler = fn;
    },
    registerSchemesAsPrivileged: () => {},
  },
}));

const PAGE = 'http://localhost:5173/?role=output';
const editor = {};
const output = {};
const root = mkdtempSync(join(tmpdir(), 'rr-scripts-ipc-'));
let stop: (() => void) | null = null;

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts', 'spin.ts'), "import { prop } from 'render-riff';\n");
  const { installScripts } = await import('./scripts-ipc');
  stop = installScripts(
    () => root,
    () => null,
    () => {},
  ).dispose;
});
afterAll(() => {
  stop?.();
  rmSync(root, { recursive: true, force: true });
});

const call = (sender: object, ...args: unknown[]) =>
  handlers.get(CHANNELS.scriptsBegin)!({ sender, senderFrame: { url: PAGE } }, ...args);

describe('scripts:begin', () => {
  it('rejects the editor window', () => {
    expect(() => call(editor, { active: {}, inactive: [] })).toThrow(/not available/);
  });
  it('gives the output window a generation, served by the scheme handler', async () => {
    const b = (await call(output, {
      active: { 'render-riff': ['prop', 7] },
      inactive: 'x',
    })) as { gen: number; files: string[] };
    expect(b.files).toEqual(['scripts/spin.ts']);
    const res = await schemeHandler!({ url: `rr-script://g${b.gen}/scripts/spin.ts` });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.text()).toContain('rr-script://api/render-riff.js');
    const shim = await schemeHandler!({ url: 'rr-script://api/render-riff.js' });
    expect(await shim.text()).toContain('export const { prop } = m;');
  });
});

describe('cleanModulesInfo', () => {
  it('keeps well-formed entries only', async () => {
    const { cleanModulesInfo } = await import('./scripts-ipc');
    expect(cleanModulesInfo({ active: { a: ['x', 1], b: 'no' }, inactive: ['c', 2] })).toEqual({
      active: { a: ['x'] },
      inactive: ['c'],
    });
    expect(cleanModulesInfo(null)).toEqual({ active: {}, inactive: [] });
  });
});
