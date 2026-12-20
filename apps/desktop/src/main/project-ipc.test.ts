import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

/** PJ02 project IPC: editor-only, validated payloads, the recent list edits (fake ipcMain). */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const userData = mkdtempSync(join(tmpdir(), 'rr-pj02-ipc-'));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  app: {
    isPackaged: false,
    getPath: () => userData,
    getAppPath: () => userData,
    on: () => {},
  },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

const PAGE = 'http://localhost:5173/?role=editor';
const editor = {};
const output = {};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);
const changed = vi.fn();
const a = join(userData, 'proj-a');
const missing = join(userData, 'proj-gone');

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = join(userData, 'sketches');
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  mkdirSync(a);
  writeFileSync(
    join(userData, 'projects.json'),
    JSON.stringify({ kind: 'render-riff.projects', version: 1, last: a, recent: [a, missing] }),
  );
  const { registerProjectIpc } = await import('./project-ipc');
  registerProjectIpc(changed);
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('project channels (PJ02)', () => {
  for (const ch of [
    CHANNELS.projectInfo,
    CHANNELS.projectRecent,
    CHANNELS.projectChoose,
    CHANNELS.projectChooseImport,
    CHANNELS.projectChooseConfirm,
    CHANNELS.projectBrowseList,
    CHANNELS.projectBrowseCreate,
    CHANNELS.projectSwitch,
    CHANNELS.projectClearRecent,
    CHANNELS.projectRemoveRecent,
  ]) {
    it(`${ch} rejects the output window`, () => {
      expect(() => call(ch, output, 'new')).toThrow(/not available to this window/);
    });
  }

  it('lists the recent projects with a missing one marked', async () => {
    expect(await call(CHANNELS.projectRecent, editor)).toEqual([
      { path: a, name: 'proj-a', exists: true },
      { path: missing, name: 'proj-gone', exists: false },
    ]);
  });

  it('refuses a bad choice / switch before anything happens', async () => {
    expect(() => call(CHANNELS.projectChoose, editor, 'delete')).toThrow(/invalid project choice/);
    await expect(call(CHANNELS.projectSwitch, editor, { kind: 'open', path: 3 })).rejects.toThrow(
      /invalid project switch/,
    );
    await expect(call(CHANNELS.projectSwitch, editor, { kind: 'open', path: '' })).rejects.toThrow(
      /invalid project switch/,
    );
    await expect(
      call(CHANNELS.projectSwitch, editor, { kind: 'open', path: '/x', importWork: true }),
    ).rejects.toThrow(/invalid project switch/); // importWork belongs to new only
    expect(() => call(CHANNELS.projectRemoveRecent, editor, 42)).toThrow(/invalid project folder/);
  });

  it('UI04: the in-app browser lists, creates, and confirms through main (editor only)', async () => {
    const parent = join(userData, 'browse');
    mkdirSync(parent);
    mkdirSync(join(parent, 'one'));
    expect(await call(CHANNELS.projectBrowseList, editor, parent, false)).toMatchObject({
      ok: true,
      listing: { entries: [{ name: 'one' }] },
    });
    expect(() => call(CHANNELS.projectBrowseList, editor, parent)).toThrow(
      /invalid folder listing/,
    );
    expect(() => call(CHANNELS.projectBrowseCreate, editor, parent, 3)).toThrow(
      /invalid folder name/,
    );
    expect(await call(CHANNELS.projectBrowseCreate, editor, parent, 'two')).toMatchObject({
      ok: true,
    });
    expect(existsSync(join(parent, 'two'))).toBe(true);
    // choose: the browser starts at the last project's parent (here userData, the recent folder's parent)
    expect(await call(CHANNELS.projectChoose, editor, 'open')).toMatchObject({ mode: 'picker' });
    // confirm records the answer; switch takes only that
    const r = (await call(CHANNELS.projectChooseConfirm, editor, 'new', join(parent, 'fresh'))) as {
      ok: boolean;
      path: string;
    };
    expect(r.ok).toBe(true);
    expect(
      await call(CHANNELS.projectChooseConfirm, editor, 'new', join(parent, 'one', 'x', 'y')),
    ).toMatchObject({ ok: false });
    await expect(call(CHANNELS.projectChooseConfirm, editor, 'new', 7)).rejects.toThrow(
      /invalid project folder/,
    );
    expect(existsSync(join(parent, 'fresh'))).toBe(false); // confirm creates nothing
  });

  it('a relative folder is refused', async () => {
    await expect(
      call(CHANNELS.projectSwitch, editor, { kind: 'open', path: 'rel' }),
    ).rejects.toThrow(/absolute/);
  });

  it('removes one entry, then clears the list (the menu is told each time; last is kept)', async () => {
    const file = join(userData, 'projects.json');
    expect(await call(CHANNELS.projectRemoveRecent, editor, missing)).toEqual([
      { path: a, name: 'proj-a', exists: true },
    ]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await call(CHANNELS.projectClearRecent, editor)).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { last: string; recent: string[] };
    expect(saved.recent).toEqual([]);
    expect(saved.last).toBe(a);
  });

  it("RV01: a switch takes only a folder from this flow's dialog or the recent list", async () => {
    const { switchPathAllowed } = await import('./project-ipc');
    const chosen = { new: '/n', open: '/o' };
    expect(switchPathAllowed({ kind: 'new', path: '/n' }, chosen, [])).toBe(true);
    expect(switchPathAllowed({ kind: 'new', path: '/o' }, chosen, ['/n'])).toBe(false);
    expect(switchPathAllowed({ kind: 'open', path: '/o' }, chosen, [])).toBe(true);
    expect(switchPathAllowed({ kind: 'open', path: '/r' }, chosen, ['/r'])).toBe(true);
    expect(switchPathAllowed({ kind: 'open', path: '/x' }, chosen, ['/r'])).toBe(false);
    expect(switchPathAllowed({ kind: 'new', path: '/n' }, { new: null, open: null }, [])).toBe(
      false,
    );
  });

  it('RV01: project:switch refuses a folder the page made up (nothing is created)', async () => {
    const made = join(userData, 'made-up');
    await expect(call(CHANNELS.projectSwitch, editor, { kind: 'new', path: made })).rejects.toThrow(
      /not chosen/,
    );
    await expect(
      call(CHANNELS.projectSwitch, editor, { kind: 'open', path: made }),
    ).rejects.toThrow(/not chosen/);
    expect(existsSync(made)).toBe(false);
  });
});
