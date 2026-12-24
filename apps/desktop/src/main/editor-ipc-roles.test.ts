import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultScene } from '@render-riff/scene';
import { CHANNELS } from '../shared/channels';
import { defaultUiLayoutState } from '../shared/ui-layout';
import { registerSenderRole } from './ipc-guard';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { createWriteGate } from './write-gate';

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
  BrowserWindow: { fromWebContents: () => null },
  Menu: { getApplicationMenu: () => null },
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
/** CA4: what main sends the output window when the Play settings change. */
const outputSent: [string, unknown][] = [];
const outputWin = {
  webContents: {
    isDestroyed: () => false,
    send: (ch: string, v: unknown) => outputSent.push([ch, v]),
  },
};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = join(userData, 'sketches');
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  const { registerUiLayoutIpc } = await import('./ui-layout-ipc');
  const { registerSketchIpc } = await import('./sketch-files-ipc');
  const { projectRoot } = await import('./project');
  const { registerSceneIpc } = await import('./scene-ipc');
  registerUiLayoutIpc(() => null);
  registerSketchIpc(createWriteGate());
  registerSceneIpc(projectRoot, createWriteGate());
  const { registerPlaySettingsIpc } = await import('./play-settings-ipc');
  registerPlaySettingsIpc(() => outputWin as never);
  const { registerChromeIpc } = await import('./chrome-ipc');
  registerChromeIpc();
  const { registerRemoteLayoutIpc } = await import('./remote-layout-ipc');
  registerRemoteLayoutIpc(() => remoteState);
});
/** F5-3b: what the remote layout host holds. */
const remoteState = {
  layout: { pages: [], presets: [] },
  source: 'default' as const,
  problems: [],
  rev: 1,
};
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('editor-only channels (V03)', () => {
  for (const ch of [
    CHANNELS.uiLayoutLoad,
    CHANNELS.uiLayoutSave,
    CHANNELS.projectListTree,
    CHANNELS.projectLookGet,
    CHANNELS.projectLookSet,
    CHANNELS.sceneLoad,
    CHANNELS.sceneSave,
    CHANNELS.sceneList,
    CHANNELS.sceneOpenName,
    CHANNELS.sceneRemember,
    CHANNELS.sceneCreate,
    CHANNELS.playSettingsSet,
    CHANNELS.chromeMinimize,
    CHANNELS.chromeToggleMaximize,
    CHANNELS.chromeClose,
    CHANNELS.chromeIsMaximized,
    CHANNELS.chromeMenuModel,
    CHANNELS.chromeMenuRun,
  ]) {
    it(`${ch} rejects the output window`, () => {
      expect(() => call(ch, output, defaultUiLayoutState())).toThrow(
        /not available to this window/,
      );
    });
  }

  it('the editor window can load / save the layout', async () => {
    expect(await call(CHANNELS.uiLayoutLoad, editor)).toEqual(defaultUiLayoutState());
    await call(CHANNELS.uiLayoutSave, editor, {
      ...defaultUiLayoutState(),
      junk: 'x'.repeat(1000),
    });
    // The normalised state is written, not the raw payload (finding: extra keys bypassed the cap).
    const text = readFileSync(join(userData, 'ui-layout.json'), 'utf8');
    expect(JSON.parse(text)).toEqual(defaultUiLayoutState());
  });

  it('CS03: a load right after a save (reload in the save) reads the saved layout', async () => {
    // pagehide flushes the save and the reloaded page loads at once: the load must not read the
    // file before the queued write lands (stage3-panel "stay expanded after a reload", flaky)
    const show = { ...defaultUiLayoutState(), active: 'show' as const };
    const saved = call(CHANNELS.uiLayoutSave, editor, show) as Promise<void>;
    const loaded = (await call(CHANNELS.uiLayoutLoad, editor)) as { active: string };
    await saved;
    expect(loaded.active).toBe('show');
    await call(CHANNELS.uiLayoutSave, editor, defaultUiLayoutState());
  });

  it('P404: the editor reads / writes the Play settings (persisted); a bad value is refused', async () => {
    expect(await call(CHANNELS.playSettingsGet, editor)).toEqual({
      startStandalone: false,
      avOffsetMs: 0,
    });
    expect(await call(CHANNELS.playSettingsSet, editor, { startStandalone: true })).toEqual({
      startStandalone: true,
      avOffsetMs: 0,
    });
    const text = readFileSync(join(userData, 'play-settings.json'), 'utf8');
    expect(JSON.parse(text)).toEqual({ startStandalone: true, avOffsetMs: 0 });
    expect(() => call(CHANNELS.playSettingsSet, editor, { startStandalone: 1 })).toThrow(
      /invalid play settings/,
    );
  });

  it('F5-3b: the output reads the remote layout and gets every change; the editor cannot read it', async () => {
    expect(await call(CHANNELS.remoteLayoutGet, output)).toEqual(remoteState);
    expect(() => call(CHANNELS.remoteLayoutGet, editor)).toThrow(/not available to this window/);
    const { pushRemoteLayout } = await import('./remote-layout-ipc');
    pushRemoteLayout(outputWin as never, { ...remoteState, rev: 2 });
    pushRemoteLayout(null, remoteState); // no output window: nothing
    expect(outputSent.at(-1)).toEqual([CHANNELS.remoteLayoutChanged, { ...remoteState, rev: 2 }]);
  });

  it('CA4: the output reads the Play settings (A/V offset) and gets every change; only the editor sets', async () => {
    expect(await call(CHANNELS.playSettingsSet, editor, { avOffsetMs: 60 })).toMatchObject({
      avOffsetMs: 60,
    });
    expect(outputSent.at(-1)).toEqual([
      CHANNELS.playSettingsChanged,
      expect.objectContaining({ avOffsetMs: 60 }),
    ]);
    expect(await call(CHANNELS.playSettingsGet, output)).toMatchObject({ avOffsetMs: 60 });
    expect(() => call(CHANNELS.playSettingsSet, editor, { avOffsetMs: 5000 })).toThrow(
      /invalid play settings/,
    );
    await call(CHANNELS.playSettingsSet, editor, { avOffsetMs: 0 });
  });

  it('an invalid layout save is rejected before the disk is touched', () => {
    expect(() => call(CHANNELS.uiLayoutSave, editor, { version: 2 })).toThrow(/invalid ui layout/);
  });

  it('SC01: the editor window loads (creates) and saves a scene; a bad scene or name is refused', async () => {
    expect(await call(CHANNELS.sceneLoad, editor, 'main')).toEqual({
      name: 'main',
      scene: defaultScene(), // SC02: particles / grid / capture source
      origin: 'created',
    });
    const scene = {
      version: 8,
      entities: [
        testEntity({
          id: 'a',
          name: 'Cube',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'empty',
          data: {},
          components: [],
        }),
      ],
    };
    await call(CHANNELS.sceneSave, editor, 'main', scene);
    const file = join(userData, 'sketches', 'scenes', 'main.scene.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      kind: 'render-riff.scene',
      version: 3,
      scene,
    });
    expect(() =>
      call(CHANNELS.sceneSave, editor, 'main', { version: 8, entities: [{ id: 'x' }] }),
    ).toThrow(/invalid scene/);
    expect(() => call(CHANNELS.sceneSave, editor, '../evil', scene)).toThrow(/invalid scene name/);
    await expect(call(CHANNELS.sceneLoad, editor, 'a/b')).rejects.toThrow(/invalid scene name/);
  });

  it('PB03: the editor lists / creates scenes and remembers the open one per project (userData)', async () => {
    await call(CHANNELS.sceneLoad, editor, 'main');
    expect(await call(CHANNELS.sceneOpenName, editor)).toEqual({ name: 'main' });
    await call(CHANNELS.sceneCreate, editor, 'second');
    await expect(call(CHANNELS.sceneCreate, editor, 'second')).rejects.toThrow(/already exists/);
    await expect(call(CHANNELS.sceneCreate, editor, '../x')).rejects.toThrow(/invalid scene name/);
    expect(await call(CHANNELS.sceneList, editor)).toEqual(['main', 'second']);
    await call(CHANNELS.sceneRemember, editor, 'second');
    expect(await call(CHANNELS.sceneOpenName, editor)).toEqual({ name: 'second' });
    expect(() => call(CHANNELS.sceneRemember, editor, 'a/b')).toThrow(/invalid scene name/);
    // kept in userData, never in the project folder
    expect(readdirSync(join(userData, 'sketches'))).toEqual(['scenes']);
    expect(readdirSync(join(userData, 'project-state'))).toHaveLength(1);
  });
});
