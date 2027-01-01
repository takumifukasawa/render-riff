/**
 * `npm run dev:web`: main's side of the browser version, run by the dev server. The project-file
 * IPC modules of `src/main` are registered as `main/index.ts` does (their `electron` is
 * electron-node.ts), and each call of a page over the dev socket goes to the same handler.
 * A preload channel that is not registered here must be in `UNSUPPORTED` (host.test.ts).
 */
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ipcMain, type BrowserWindow as ElectronWindow } from 'electron';
import midiTargetsJson from '../renderer/src/midi/targets.config.json';
import { registerAudioIpc } from '../main/audio-ipc';
import { registerChromeIpc } from '../main/chrome-ipc';
import { setupCompiler } from '../main/compiler-ipc';
import { guardedHandle, registerSenderRole } from '../main/ipc-guard';
import { registerLastGoodIpc } from '../main/last-good-ipc';
import { buildMenuTemplate, EXPORT_WEB_ITEM_ID, OUTPUT_WINDOW_ITEM_ID } from '../main/menu';
import { PROJECT_NEW_ITEM_ID, PROJECT_OPEN_ITEM_ID, PROJECT_RECENT_ITEM_ID } from '../main/menu';
import { pushMidiTargets, registerMidiTargetsIpc } from '../main/midi-targets-ipc';
import { createModuleGate, onModuleGateChange, setModuleGateConfig } from '../main/module-gate';
import { registerModulesIpc } from '../main/modules-ipc';
import { registerPlaySettingsIpc } from '../main/play-settings-ipc';
import { openProjectAtStart, projectRoot } from '../main/project';
import { registerProjectFilesIpc } from '../main/project-files-ipc';
import { registerProjectIpc } from '../main/project-ipc';
import { projectPath } from '../main/project-root';
import { createRemoteLayoutHost } from '../main/remote-layout-file';
import { pushRemoteLayout, registerRemoteLayoutIpc } from '../main/remote-layout-ipc';
import { registerSceneIpc } from '../main/scene-ipc';
import { beginWithoutScripts, createScriptServer, listScriptFiles } from '../main/script-scheme';
import { cleanModulesInfo, readProjectModules } from '../main/scripts-ipc';
import { registerSessionValuesIpc } from '../main/session-values-ipc';
import { registerSketchIpc } from '../main/sketch-files-ipc';
import { registerTimelineIpc } from '../main/timeline-ipc';
import { registerUiLayoutIpc } from '../main/ui-layout-ipc';
import { createWriteGate } from '../main/write-gate';
import { APP_ROLES, type AppRole } from '../shared/app-windows';
import { CHANNELS } from '../shared/channels';
import { DEFAULT_PLACEMENT, type PlacementState } from '../shared/output-placement';
import type { ScriptsMainStatus } from '../shared/script-tools';
import { decodeIpc, encodeIpc } from './codec';
import { app, ipcHandler, Menu, schemeHandler, type MenuItem } from './electron-node';
import {
  WEB_EVENTS,
  type WebHello,
  type WebInvoke,
  type WebPush,
  type WebReply,
  type WebSend,
} from './protocol';

/** Preload calls the browser version has no main side for: what the editor is told. */
export const UNSUPPORTED: Readonly<Record<string, string>> = {
  [CHANNELS.captureConnect]: 'iPhone capture',
  [CHANNELS.captureDisconnect]: 'iPhone capture',
  [CHANNELS.captureConfigure]: 'iPhone capture',
  [CHANNELS.captureRecordStart]: 'Recording',
  [CHANNELS.captureRecordStop]: 'Recording',
  [CHANNELS.capturePlay]: 'Recording playback',
  [CHANNELS.capturePlayStop]: 'Recording playback',
  [CHANNELS.capturePlayPause]: 'Recording playback',
  [CHANNELS.capturePlayLoop]: 'Recording playback',
  [CHANNELS.capturePlaySeek]: 'Recording playback',
  [CHANNELS.placementSet]: 'Output window placement',
  [CHANNELS.placementToggleFullscreen]: 'Output window placement',
  [CHANNELS.outputShow]: 'The output window',
  [CHANNELS.outputHide]: 'The output window',
  [CHANNELS.exportChoose]: 'Export Web Player',
  [CHANNELS.exportChooseConfirm]: 'Export Web Player',
  [CHANNELS.exportRun]: 'Export Web Player',
  [CHANNELS.scriptsOpen]: 'Open in editor',
};

/** A connected page (Vite's client object: one per socket, compared by identity). */
export type WebClient = { send(event: string, data: unknown): void };
type Sender = EventEmitter & {
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
};
/** What the IPC modules use of a BrowserWindow. It outlives page reloads, as the real one does. */
type WebWindow = EventEmitter & { webContents: Sender; isDestroyed(): boolean };

/** The handlers check the sender's page URL; the dev socket checked the page's origin already. */
const PAGE_URL = 'http://web-dev.invalid/';
const DISABLED_ITEMS: ReadonlySet<string> = new Set([
  PROJECT_NEW_ITEM_ID,
  PROJECT_OPEN_ITEM_ID,
  PROJECT_RECENT_ITEM_ID,
  EXPORT_WEB_ITEM_ID,
  OUTPUT_WINDOW_ITEM_ID,
]);

export type WebHost = {
  hello(client: WebClient, m: WebHello): void;
  invoke(client: WebClient, m: WebInvoke): Promise<void>;
  send(client: WebClient, m: WebSend): void;
  /** One of the app's own URLs (`rr-audio://project/...`). */
  scheme(url: string): Promise<Response>;
  dispose(): void;
};

export function createWebHost(): WebHost {
  process.env['ELECTRON_RENDERER_URL'] = PAGE_URL;
  const clients: Record<AppRole, WebClient | null> = { editor: null, output: null };
  const makeWindow = (role: AppRole): WebWindow => {
    const webContents: Sender = Object.assign(new EventEmitter(), {
      send: (channel: string, ...args: unknown[]) => {
        const push: WebPush = { channel, args: encodeIpc(args) };
        clients[role]?.send(WEB_EVENTS.push, push);
      },
      isDestroyed: () => false,
    });
    registerSenderRole(webContents, role);
    return Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false });
  };
  const wins = { editor: makeWindow('editor'), output: makeWindow('output') };
  const win = (role: AppRole) => wins[role] as unknown as ElectronWindow;
  const roleOf = (c: WebClient) => APP_ROLES.find((r) => clients[r] === c) ?? null;

  const ready = registerMain(win, () => clients.editor?.send(WEB_EVENTS.reload, {}));

  const event = (role: AppRole) => ({
    sender: wins[role].webContents,
    senderFrame: { url: PAGE_URL },
  });
  return {
    hello(client, { role }) {
      const before = clients[role];
      clients[role] = client;
      if (before && before !== client) before.send(WEB_EVENTS.replaced, {});
    },
    async invoke(client, { id, channel, args }) {
      const reply = (r: WebReply) => client.send(WEB_EVENTS.reply, r);
      try {
        const role = roleOf(client);
        if (!role) throw new Error('this page was replaced by another tab');
        const handler = ipcHandler(channel);
        if (!handler)
          throw new Error(
            `${UNSUPPORTED[channel] ?? channel} is not available in the browser version`,
          );
        await ready; // the project is opened (and migrated) before a page reads it
        const value = await handler(event(role), ...(decodeIpc(args) as unknown[]));
        reply({ id, value: encodeIpc(value) });
      } catch (e) {
        reply({ id, error: String(e) });
      }
    },
    send(client, { channel, args }) {
      const role = roleOf(client);
      if (role) ipcMain.emit(channel, event(role), ...(decodeIpc(args) as unknown[]));
    },
    async scheme(url) {
      const handler = schemeHandler(new URL(url).protocol.slice(0, -1));
      return handler ? handler(new Request(url)) : new Response('unknown scheme', { status: 404 });
    },
    dispose: () => void app.emit('will-quit'),
  };
}

/** The registrations of `main/index.ts` that do not need the app's windows. */
function registerMain(win: (role: AppRole) => ElectronWindow, reload: () => void): Promise<void> {
  const log = (l: string) => console.log(l);
  const opened = openProjectAtStart();
  const both = () => [win('editor'), win('output')];
  const writeGate = createWriteGate((path) =>
    existsSync(projectPath(projectRoot(), ...path.split('/'))),
  );
  setupCompiler();
  registerSketchIpc(writeGate).watchFor(win('editor'));
  registerLastGoodIpc(projectRoot);
  registerSessionValuesIpc();
  registerUiLayoutIpc(projectRoot);
  const sceneIpc = registerSceneIpc(projectRoot, writeGate);
  registerTimelineIpc(projectRoot, writeGate).watchFor(win('editor'));
  const remoteLayout = createRemoteLayoutHost({
    root: projectRoot,
    defaultSlots: midiTargetsJson.slots,
    onChange: (s) => pushRemoteLayout(win('output'), s),
  });
  registerRemoteLayoutIpc(() => remoteLayout.get());
  app.on('will-quit', () => remoteLayout.dispose());
  registerMidiTargetsIpc({ root: projectRoot, defaults: midiTargetsJson.slots, windows: both });
  const audio = registerAudioIpc(projectRoot);
  for (const w of both()) audio.watchFor(w);
  registerPlaySettingsIpc(() => win('output'));
  registerProjectIpc(() => {});
  registerProjectFilesIpc(
    () => join(app.getPath('userData'), 'recordings'),
    (fn) => sceneIpc.sceneGuard(fn),
    (targets) => pushMidiTargets(both(), targets),
    writeGate,
  );
  registerChromeIpc();
  registerOutputState();
  // no capture here: no devices and no recordings to list
  guardedHandle(ipcMain, CHANNELS.captureList, () => []);
  guardedHandle(ipcMain, CHANNELS.captureRecordings, () => []);

  const gate = createModuleGate();
  const installMenu = () => {
    const menu = Menu.buildFromTemplate(
      buildMenuTemplate(
        false,
        () => win('editor').webContents.send(CHANNELS.menuStage3Toggle),
        undefined,
        (id) => win('editor').webContents.send(CHANNELS.menuShowPanel, id),
        undefined,
        {
          recent: [],
          onCommand: (req) => win('editor').webContents.send(CHANNELS.menuProject, req),
          onRemoveMissing: () => {},
          onClearRecent: () => {},
        },
        gate.inactive,
        reload,
      ) as Parameters<typeof Menu.buildFromTemplate>[0],
    );
    const disable = (items: MenuItem[]): void => {
      for (const i of items) {
        if (i.id !== undefined && DISABLED_ITEMS.has(i.id)) i.enabled = false;
        if (i.submenu) disable(i.submenu.items);
      }
    };
    disable(menu.items);
    Menu.setApplicationMenu(menu);
  };
  onModuleGateChange(gate, installMenu);
  installMenu();
  const modulesRead = readProjectModules(projectRoot(), log)
    .catch(() => undefined)
    .then((raw) => setModuleGateConfig(gate, raw));
  registerModulesIpc(gate, modulesRead, () => win('editor'), projectRoot);
  registerScriptsOff((raw) => setModuleGateConfig(gate, raw));
  return opened;
}

/** The output page is a frame of the editor's page: no window to place. */
function registerOutputState(): void {
  const state: PlacementState = {
    displays: [],
    settings: DEFAULT_PLACEMENT,
    target: 'offscreen',
    displayIndex: null,
    fellBack: false,
    background: true,
    visible: false,
    manual: 'auto',
    fullscreen: false,
  };
  guardedHandle(ipcMain, CHANNELS.placementGet, () => state);
}

/** Project scripts are not run here yet (they are served over `rr-script:` in the app). */
function registerScriptsOff(onModuleConfig: (raw: unknown) => void): void {
  const server = createScriptServer(projectRoot);
  const hasScripts = async () => (await listScriptFiles(projectRoot())).length > 0;
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsBegin,
    async (_e, modules: unknown) => {
      const b = beginWithoutScripts(
        server,
        cleanModulesInfo(modules),
        'Project scripts do not run in the browser version (npm run dev:web). Use npm run dev.',
      );
      return (await hasScripts()) ? b : { ...b, diagnostics: [] };
    },
    ['output'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsModuleConfig,
    async () => {
      const raw = await readProjectModules(projectRoot(), (l) => console.log(l));
      onModuleConfig(raw);
      return raw;
    },
    ['output'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsStatus,
    async (): Promise<ScriptsMainStatus> => ({
      hasScripts: await hasScripts(),
      trust: 'denied',
      gate: { stopped: false, reason: null, until: null },
    }),
    ['editor'],
  );
  guardedHandle(ipcMain, CHANNELS.scriptsTrustPending, () => null);
  guardedHandle(ipcMain, CHANNELS.scriptsTrustAnswer, () => undefined, ['editor']);
}
