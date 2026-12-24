import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

/** UI04: the editor's window chrome IPC acts on the sender's own window and refuses the output window. */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const fakeWin = {
  maximized: false,
  minimize: vi.fn(),
  maximize: vi.fn(function (this: { maximized: boolean }) {
    this.maximized = true;
  }),
  unmaximize: vi.fn(function (this: { maximized: boolean }) {
    this.maximized = false;
  }),
  close: vi.fn(),
  isMaximized() {
    return this.maximized;
  },
};
const menuItem = { label: 'File', type: 'submenu', enabled: true, visible: true, click: vi.fn() };
const runItem = {
  label: 'New Project...',
  type: 'normal',
  enabled: true,
  visible: true,
  accelerator: 'CmdOrCtrl+Shift+N',
  click: vi.fn(),
};

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  BrowserWindow: { fromWebContents: (wc: unknown) => (wc === editor ? fakeWin : null) },
  Menu: {
    getApplicationMenu: () => ({
      items: [{ ...menuItem, submenu: { items: [runItem] } }],
    }),
  },
}));

const PAGE = 'http://localhost:5173/?role=editor';
const editor = {};
const output = {};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  const { registerChromeIpc } = await import('./chrome-ipc');
  registerChromeIpc();
});

describe('chrome IPC (UI04)', () => {
  it('minimise / toggle maximise / close act on the sender window', async () => {
    await call(CHANNELS.chromeMinimize, editor);
    expect(fakeWin.minimize).toHaveBeenCalledTimes(1);
    expect(await call(CHANNELS.chromeIsMaximized, editor)).toBe(false);
    await call(CHANNELS.chromeToggleMaximize, editor);
    expect(await call(CHANNELS.chromeIsMaximized, editor)).toBe(true);
    await call(CHANNELS.chromeToggleMaximize, editor);
    expect(fakeWin.unmaximize).toHaveBeenCalledTimes(1);
    await call(CHANNELS.chromeClose, editor);
    expect(fakeWin.close).toHaveBeenCalledTimes(1);
  });

  it('the output window is refused on every channel', () => {
    for (const ch of [
      CHANNELS.chromeMinimize,
      CHANNELS.chromeToggleMaximize,
      CHANNELS.chromeClose,
      CHANNELS.chromeIsMaximized,
      CHANNELS.chromeMenuModel,
      CHANNELS.chromeMenuRun,
    ])
      expect(() => call(ch, output, [0, 0])).toThrow(/not available to this window/);
  });

  it('serves the application menu as data and runs an item by path (never a made-up one)', async () => {
    expect(await call(CHANNELS.chromeMenuModel, editor)).toEqual([
      {
        label: 'File',
        entries: [
          {
            kind: 'item',
            label: 'New Project...',
            enabled: true,
            shortcut: expect.stringMatching(/^(Ctrl|Cmd)\+Shift\+N$/),
          },
        ],
      },
    ]);
    expect(await call(CHANNELS.chromeMenuRun, editor, [0, 0])).toBe(true);
    expect(runItem.click).toHaveBeenCalledTimes(1);
    expect(await call(CHANNELS.chromeMenuRun, editor, [0, 5])).toBe(false);
    expect(await call(CHANNELS.chromeMenuRun, editor, 'x')).toBe(false);
    expect(runItem.click).toHaveBeenCalledTimes(1);
  });
});
