import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

/**
 * RV02: the session-values channels (P403) are output-only: the editor window is refused at the
 * channel even through a raw ipcRenderer (as the editor-only channels refuse the output, V03).
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
}));

const PAGE = 'http://localhost:5173/?role=output';
const editor = {};
const output = {};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  const { registerSessionValuesIpc } = await import('./session-values-ipc');
  registerSessionValuesIpc();
});

describe('session-values channels (P403): output only', () => {
  for (const ch of [CHANNELS.sessionValuesLoad, CHANNELS.sessionValuesSave]) {
    it(`${ch} rejects the editor window`, () => {
      expect(() => call(ch, editor, { 'bloom.intensity': 1 })).toThrow(
        /not available to this window/,
      );
    });
  }

  it('the output window saves and loads (validated, settings dropped)', () => {
    call(CHANNELS.sessionValuesSave, output, {
      'bloom.intensity': 2,
      'render.resolution': '720p',
    });
    expect(call(CHANNELS.sessionValuesLoad, output)).toEqual({ 'bloom.intensity': 2 });
  });
});
