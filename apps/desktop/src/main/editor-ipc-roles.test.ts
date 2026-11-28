import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { defaultUiLayoutState } from '../shared/ui-layout';
import { registerSenderRole } from './ipc-guard';

/**
 * Channel-level role checks (V03): the editor-only channels are registered with `['editor']`, so the
 * output window cannot call them even through a raw ipcRenderer (the preload's `apiForRole` is
 * defence in depth only). Registers the real handlers against a fake `ipcMain`.
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const userData = mkdtempSync(join(tmpdir(), 'rr-ipc-roles-'));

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
}));

const PAGE = 'http://localhost:5173/?role=editor';
const editor = {};
const output = {};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = join(userData, 'sketches');
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  const { registerUiLayoutIpc } = await import('./ui-layout-ipc');
  const { registerSketchIpc } = await import('./sketch-files-ipc');
  registerUiLayoutIpc(() => null);
  registerSketchIpc();
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('editor-only channels (V03)', () => {
  for (const ch of [CHANNELS.uiLayoutLoad, CHANNELS.uiLayoutSave, CHANNELS.assetsListLuts]) {
    it(`${ch} rejects the output window`, () => {
      expect(() => call(ch, output, defaultUiLayoutState())).toThrow(
        /not available to this window/,
      );
    });
  }

  it('the editor window can load / save the layout and list the LUTs', async () => {
    expect(await call(CHANNELS.uiLayoutLoad, editor)).toEqual(defaultUiLayoutState());
    await call(CHANNELS.uiLayoutSave, editor, {
      ...defaultUiLayoutState(),
      junk: 'x'.repeat(1000),
    });
    // The normalised state is written, not the raw payload (finding: extra keys bypassed the cap).
    const text = readFileSync(join(userData, 'ui-layout.json'), 'utf8');
    expect(JSON.parse(text)).toEqual(defaultUiLayoutState());
    expect(await call(CHANNELS.assetsListLuts, editor)).toEqual([]);
  });

  it('an invalid layout save is rejected before the disk is touched', () => {
    expect(() => call(CHANNELS.uiLayoutSave, editor, { version: 2 })).toThrow(/invalid ui layout/);
  });
});
