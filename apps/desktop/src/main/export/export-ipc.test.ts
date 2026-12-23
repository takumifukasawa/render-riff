// MD1: the menu's `export:run` asks the editor for the shader table right before the write, as the
// API's `export.run` does (what the writer does with it: write.test.ts conc-3).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../../shared/channels';
import type { ExportReport, ExportWindowInfo } from '../../shared/export/report';
import { registerSenderRole } from '../ipc-guard';
import { registerExportIpc, type ExportHost } from './export-host';

const m = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => m.handlers.set(ch, fn),
  },
  app: { isPackaged: false, getPath: () => '/nowhere-userdata' },
}));

const base = realpathSync(mkdtempSync(join(tmpdir(), 'rr-md1-export-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const editor = {};
registerSenderRole(editor, 'editor');
process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
const call = (ch: string, ...args: unknown[]) =>
  m.handlers.get(ch)!({ sender: editor, senderFrame: { url: 'http://localhost:5173/' } }, ...args);

const info: ExportWindowInfo = {
  scene: 'main',
  shaders: { table: {}, problems: [] },
  settings: { resolution: '1080p', stage3: true, compiling: 0, functions: [], effects: [] },
};
const run = vi.fn<ExportHost['run']>(async () => ({ ok: true }) as ExportReport);
const ask = vi.fn<() => Promise<unknown>>();

beforeEach(async () => {
  run.mockClear();
  ask.mockReset();
  registerExportIpc({ run }, () => join(base, 'project'), ask);
  expect(await call(CHANNELS.exportChooseConfirm, join(base, 'out'))).toMatchObject({ ok: true });
});

describe('export:run (MD1)', () => {
  it('the write gets the table of the moment it asks, not the gathered one', async () => {
    await call(CHANNELS.exportRun, info, { write: false });
    expect(run.mock.calls[0]![2]).toEqual({ dryRun: true });
    await call(CHANNELS.exportRun, info);
    expect(ask).not.toHaveBeenCalled(); // asked by the writer, once the files are read
    const moved = { table: { 'slot/post.grade/1': { text: 'x' } }, problems: [] };
    ask.mockResolvedValue(moved);
    expect(await run.mock.calls[1]![2]!.shadersNow!()).toEqual(moved);
  });

  it('an unusable or missing answer fails the write instead of passing unchecked', async () => {
    await call(CHANNELS.exportRun, info);
    const { shadersNow } = run.mock.calls[0]![2]!;
    ask.mockResolvedValue(undefined);
    await expect(shadersNow!()).rejects.toThrow(/no usable shader table/);
    ask.mockRejectedValue(new Error('the editor window went away'));
    await expect(shadersNow!()).rejects.toThrow(/went away/);
  });
});
