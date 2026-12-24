// MD1: the e2e builds' trash folder is removed on quit; a normal build has neither the folder nor
// the quit handler, and nothing but the folder this process made is touched.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWriteGate } from './write-gate';

const m = vi.hoisted(() => ({
  packaged: false,
  quit: [] as (() => void)[],
  trashItem: vi.fn<(path: string) => Promise<void>>(async () => {}),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
  app: {
    get isPackaged() {
      return m.packaged;
    },
    getPath: () => '/nowhere',
    getAppPath: () => '/nowhere',
    on: () => {},
    once: (ev: string, cb: () => void) => void (ev === 'will-quit' && m.quit.push(cb)),
  },
  shell: { trashItem: m.trashItem, showItemInFolder: () => {} },
  clipboard: { writeText: () => {} },
}));

type Trashed = { from: string; to: string };
const g = globalThis as { __renderRiffTrashed?: Trashed[] };

let base: string;
const envWas = { e2e: process.env['RENDER_RIFF_E2E'], tmp: process.env['TMPDIR'] };
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'rr-md1-trash-')));
  mkdirSync(join(base, 'tmp'));
  process.env['TMPDIR'] = join(base, 'tmp'); // os.tmpdir() of the code under test
  m.quit.length = 0;
  m.packaged = false;
  m.trashItem.mockClear();
  delete g.__renderRiffTrashed;
  vi.resetModules();
});
afterEach(() => {
  for (const [k, v] of [
    ['RENDER_RIFF_E2E', envWas.e2e],
    ['TMPDIR', envWas.tmp],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  delete g.__renderRiffTrashed;
  rmSync(base, { recursive: true, force: true });
});
const host = async () => {
  const { fileOpsHost } = await import('./project-files-ipc');
  return fileOpsHost('/nowhere/recordings', (fn) => fn([]) as never, createWriteGate());
};

describe('the e2e trash folder (MD1)', () => {
  it('is removed on quit, and nothing beside it or behind a link in it', async () => {
    process.env['RENDER_RIFF_E2E'] = '1';
    const other = join(base, 'tmp', 'rr-e2e-trash-other'); // another process's
    const kept = join(base, 'kept');
    for (const d of [other, kept]) {
      mkdirSync(d);
      writeFileSync(join(d, 'x'), 'x');
    }
    const item = join(base, 'item');
    mkdirSync(item);
    symlinkSync(kept, join(item, 'link'));
    const h = await host();
    expect(m.quit).toEqual([]); // nothing trashed: no folder, nothing to do on quit
    await h.trash(item);
    writeFileSync(join(base, 'b'), 'b');
    await h.trash(join(base, 'b'));
    const [first] = g.__renderRiffTrashed!;
    expect(existsSync(first!.to)).toBe(true);
    const dir = dirname(dirname(first!.to));
    expect(dirname(dir)).toBe(join(base, 'tmp'));
    expect(m.quit).toHaveLength(1);
    m.quit[0]!();
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(other)).toEqual(['x']);
    expect(readdirSync(kept)).toEqual(['x']);
    expect(m.trashItem).not.toHaveBeenCalled();
  });

  for (const [name, packaged, env] of [
    ['a packaged build, whatever the environment says', true, '1'],
    ['an unpackaged build without RENDER_RIFF_E2E', false, undefined],
  ] as const)
    it(`${name}: the OS trash, no folder, no quit handler`, async () => {
      m.packaged = packaged;
      if (env === undefined) delete process.env['RENDER_RIFF_E2E'];
      else process.env['RENDER_RIFF_E2E'] = env;
      await (await host()).trash('/some/item');
      expect(m.trashItem).toHaveBeenCalledWith('/some/item');
      expect(m.quit).toEqual([]);
      expect(readdirSync(join(base, 'tmp'))).toEqual([]);
    });
});
