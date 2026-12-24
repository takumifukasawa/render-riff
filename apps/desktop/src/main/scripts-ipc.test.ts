import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';
import { createProjectTypes } from './script-types';

const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
let schemeHandler: ((req: { url: string }) => Response | Promise<Response>) | null = null;

vi.mock('electron', () => ({
  app: { isPackaged: false },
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
const types = createProjectTypes({
  root: () => root,
  sourceDir: () => join(import.meta.dirname, '..', '..', 'resources', 'script-types'),
  defaultActive: () => ['render-riff/vfx'],
  log: () => {},
});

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
    types,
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
    })) as { gen: number; files: string[]; notes?: string[] };
    expect(b.files).toEqual(['scripts/spin.ts']);
    // SB04: the first load of a project without .render-riff in .gitignore says so (once)
    expect(b.notes).toEqual([expect.stringContaining('.gitignore')]);
    const res = await schemeHandler!({ url: `rr-script://g${b.gen}/scripts/spin.ts` });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.text()).toContain('rr-script://api/render-riff.js');
    const shim = await schemeHandler!({ url: 'rr-script://api/render-riff.js' });
    expect(await shim.text()).toContain('export const { prop } = m;');
  });
});

describe('scripts:begin and the type definitions (SB04)', () => {
  const modules = (...names: string[]) => ({
    active: Object.fromEntries(['render-riff', ...names].map((n) => [n, []])),
    inactive: [],
  });
  it('writes the types of the enabled modules, rewrites when the set changes', async () => {
    const first = (await call(output, modules('render-riff/vfx'))) as { notes?: string[] };
    expect(existsSync(join(root, '.render-riff', 'types', 'modules', 'vfx.d.ts'))).toBe(true);
    expect(first.notes).toBeUndefined(); // the hint was delivered with the first generation
    const again = (await call(output, modules('render-riff/vfx'))) as { notes?: string[] };
    expect(again.notes).toBeUndefined();
    await call(output, modules());
    expect(existsSync(join(root, '.render-riff', 'types', 'modules', 'vfx.d.ts'))).toBe(false);
    expect(existsSync(join(root, '.render-riff', 'types', 'core', 'index.d.ts'))).toBe(true);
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
