/**
 * `npm run dev:web`: main's side of the browser version, run by the dev server. The project-file
 * IPC modules of `src/main` are registered as `main/index.ts` does (their `electron` is
 * electron-node.ts), and each call of a page over the dev socket goes to the same handler.
 * A preload channel that is not registered here must be in `UNSUPPORTED` (host.test.ts).
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeModules,
  createBuiltinModuleRegistry,
  IPHONE_MODULE,
  REMOTE_MODULE,
} from '@render-riff/scene';
import { listProjectModules, setProjectModule } from '../main/project-modules';
import { setupWebExternalApi } from './external-api';
import { ipcMain, type BrowserWindow as ElectronWindow } from 'electron';
import midiTargetsJson from '../renderer/src/midi/targets.config.json';
import { registerAudioIpc } from '../main/audio-ipc';
import { recordingsDir, setupCapture } from '../main/capture-ipc';
import { registerChromeIpc } from '../main/chrome-ipc';
import { setupCompiler } from '../main/compiler-ipc';
import { answerEditorAsk, askEditor, createEditorAsker, editorAskerGone } from '../main/editor-ask';
import { createExportHost, registerExportIpc } from '../main/export/export-host';
import { guardedHandle, guardedOn, registerSenderRole } from '../main/ipc-guard';
import { registerLastGoodIpc } from '../main/last-good-ipc';
import { buildMenuTemplate, PROJECT_NEW_ITEM_ID } from '../main/menu';
import { pushMidiTargets, registerMidiTargetsIpc } from '../main/midi-targets-ipc';
import { createModuleGate, onModuleGateChange, setModuleGateConfig } from '../main/module-gate';
import { registerModulesIpc } from '../main/modules-ipc';
import { registerPlaySettingsIpc } from '../main/play-settings-ipc';
import { openProjectAtStart, projectRoot } from '../main/project';
import { registerProjectFilesIpc } from '../main/project-files-ipc';
import {
  readRecentProjects,
  registerProjectIpc,
  removeMissingRecent,
  updateProjects,
} from '../main/project-ipc';
import { createRecentRefresh } from '../main/project-recent';
import { clearRecentProjects } from '../main/projects-file';
import { projectPath } from '../main/project-root';
import { createRemoteLayoutHost } from '../main/remote-layout-file';
import { pushRemoteLayout, registerRemoteLayoutIpc } from '../main/remote-layout-ipc';
import { registerSceneIpc } from '../main/scene-ipc';
import { createScriptGate, readTrustStore } from '../main/script-safety';
import { scriptOpenHost } from '../main/script-open-host';
import { installScripts, readProjectModules, trustAllFromEnv } from '../main/scripts-ipc';
import { registerSessionValuesIpc } from '../main/session-values-ipc';
import { registerSketchIpc } from '../main/sketch-files-ipc';
import { registerTimelineIpc } from '../main/timeline-ipc';
import { registerUiLayoutIpc } from '../main/ui-layout-ipc';
import { createWriteGate } from '../main/write-gate';
import { APP_ROLES, type AppRole } from '../shared/app-windows';
import { CHANNELS } from '../shared/channels';
import { DEFAULT_PLACEMENT, type PlacementState } from '../shared/output-placement';
import { EXPORT_GATHER_TIMEOUT_MS } from '../shared/api/methods-export';
import type { RecentProject } from '../shared/project-switch';
import { decodeIpc, encodeIpc } from './codec';
import { app, ipcHandler, Menu, schemeHandler, type MenuItem } from './electron-node';
import { encodePortMessage } from './port-stream';
import {
  UPLOAD_PATH,
  WEB_EVENTS,
  type WebHello,
  type WebInvoke,
  type WebOutput,
  type WebPortMessage,
  type WebPush,
  type WebReply,
  type WebSend,
} from './protocol';
import type { NodePort } from './utilities';

/** Preload calls the browser version has no main side for: what the editor is told. */
export const UNSUPPORTED: Readonly<Record<string, string>> = {
  [CHANNELS.placementSet]: 'Output window placement',
  [CHANNELS.placementToggleFullscreen]: 'Output window placement',
};

/** A connected page (Vite's client object: one per socket, compared by identity). */
export type WebClient = { send(event: string, data: unknown): void };
type Sender = EventEmitter & {
  send(channel: string, ...args: unknown[]): void;
  postMessage(channel: string, message: unknown, ports: NodePort[]): void;
  isDestroyed(): boolean;
  /** True until a page is connected. */
  isLoading(): boolean;
  isDevToolsOpened(): boolean;
  capturePage(): Promise<never>;
};
/** What the IPC modules use of a BrowserWindow. It outlives page reloads, as the real one does. */
type WebWindow = EventEmitter & { webContents: Sender; isDestroyed(): boolean };

/** The handlers check the sender's page URL; the dev socket checked the page's origin already. */
const PAGE_URL = 'http://web-dev.invalid/';
const NEW_PROJECT = 'New Project';
const DISABLED_ITEMS: ReadonlySet<string> = new Set([
  PROJECT_NEW_ITEM_ID, // its folder would be real, the edits after it only in a copy
]);

export type WebHost = {
  hello(client: WebClient, m: WebHello): void;
  /** The page's socket closed. */
  bye(client: WebClient): void;
  invoke(client: WebClient, m: WebInvoke): Promise<void>;
  send(client: WebClient, m: WebSend): void;
  /** A page's message for a port it was handed. */
  portMessage(client: WebClient, m: WebPortMessage): void;
  /** The messages of a port: `write` gets the bytes, `end` when it closed. Null: no such port. */
  openPort(id: string, write: (b: Uint8Array) => void, end: () => void): (() => void) | null;
  /** The output's popup opened or closed. */
  output(client: WebClient, m: WebOutput): void;
  /** One of the app's own URLs (`rr-audio://project/...`). */
  scheme(url: string): Promise<Response>;
  /** The app would start again in another project (File > Open): called instead. */
  onRelaunch(cb: () => void): void;
  dispose(): Promise<void>;
};

export function createWebHost(): WebHost {
  process.env['ELECTRON_RENDERER_URL'] = PAGE_URL;
  const clients: Record<AppRole, WebClient | null> = { editor: null, output: null };
  const ports = new Map<string, { role: AppRole; port: NodePort }>();
  const makeWindow = (role: AppRole): WebWindow => {
    const webContents: Sender = Object.assign(new EventEmitter(), {
      send: (channel: string, ...args: unknown[]) => {
        const push: WebPush = { channel, args: encodeIpc(args) };
        clients[role]?.send(WEB_EVENTS.push, push);
      },
      postMessage: (channel: string, _message: unknown, [port]: NodePort[]) => {
        const id = randomUUID();
        ports.set(id, { role, port: port! });
        port!.on('close', () => ports.delete(id));
        const push: WebPush = { channel, args: [], port: id };
        clients[role]?.send(WEB_EVENTS.push, push);
      },
      isDestroyed: () => false,
      isLoading: () => clients[role] === null,
      isDevToolsOpened: () => false,
      capturePage: () =>
        Promise.reject(
          new Error('a picture of the editor window is not available in the browser version'),
        ),
    });
    registerSenderRole(webContents, role);
    return Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false });
  };
  const wins = { editor: makeWindow('editor'), output: makeWindow('output') };
  const win = (role: AppRole) => wins[role] as unknown as ElectronWindow;
  const roleOf = (c: WebClient) => APP_ROLES.find((r) => clients[r] === c) ?? null;

  const outputState = { open: false };
  const toEditor = (event: string, data: unknown) => clients.editor?.send(event, data);
  const ready = registerMain(win, toEditor, outputState);

  const event = (role: AppRole) => ({
    sender: wins[role].webContents,
    senderFrame: { url: PAGE_URL },
  });
  return {
    hello(client, { role }) {
      const before = clients[role];
      wins[role].webContents.emit('did-start-loading');
      clients[role] = client;
      if (before && before !== client) before.send(WEB_EVENTS.replaced, {});
      wins[role].webContents.emit('did-finish-load');
    },
    bye(client) {
      const role = roleOf(client);
      if (!role) return;
      clients[role] = null;
      wins[role].webContents.emit('did-start-loading');
    },
    async invoke(client, { id, channel, args }) {
      const reply = (r: WebReply) => client.send(WEB_EVENTS.reply, r);
      try {
        const role = roleOf(client);
        if (!role) throw new Error('this page was replaced by another tab');
        await ready; // the project is opened (and migrated), every channel is registered
        const handler = ipcHandler(channel);
        if (!handler)
          throw new Error(
            `${UNSUPPORTED[channel] ?? channel} is not available in the browser version`,
          );
        const given = decodeIpc(args) as unknown[];
        if (IMPORTS.has(channel)) given[0] = uploadedFiles(given[0]);
        if (channel === CHANNELS.projectChoose && given[0] === 'new')
          throw new Error(`${NEW_PROJECT} is not available in the browser version`);
        const value = await handler(event(role), ...given);
        reply({ id, value: encodeIpc(value) });
      } catch (e) {
        reply({ id, error: String(e) });
      }
    },
    send(client, { channel, args }) {
      const role = roleOf(client);
      if (role) ipcMain.emit(channel, event(role), ...(decodeIpc(args) as unknown[]));
    },
    portMessage(client, { port, message }) {
      const p = ports.get(port);
      if (p && clients[p.role] === client) p.port.postMessage(decodeIpc(message));
    },
    openPort(id, write, end) {
      const port = ports.get(id)?.port;
      if (!port) return null;
      port.on('message', (e: { data: Record<string, unknown> }) =>
        write(encodePortMessage(e.data)),
      );
      port.on('close', end);
      port.start();
      return () => port.close();
    },
    output(client, { open }) {
      if (clients.editor === client) outputState.open = open;
    },
    async scheme(url) {
      const handler = schemeHandler(new URL(url).protocol.slice(0, -1));
      return handler ? handler(new Request(url)) : new Response('unknown scheme', { status: 404 });
    },
    onRelaunch: (cb) => void app.once('relaunch', cb),
    async dispose() {
      await new Promise<void>((done) => {
        quits.quit = done; // after a running recording was closed (2 s at most)
        app.emit('before-quit', { preventDefault: () => {} });
      });
      app.emit('will-quit');
    },
  };
}

/** What closes a recording before the end (`installQuitFinalizer`). */
const quits = {
  on: (event: string, cb: (e: { preventDefault(): void }) => void) => void app.on(event, cb),
  quit: () => {},
};

const IMPORTS: ReadonlySet<string> = new Set([CHANNELS.audioImport, CHANNELS.texturesImport]);
/** The files of dropped files' upload paths. A page names no other file of this computer. */
function uploadedFiles(paths: unknown): unknown {
  if (!Array.isArray(paths)) return paths;
  return paths.map((p: unknown) => {
    const file = typeof p === 'string' && p.startsWith(UPLOAD_PATH) ? uploadFile(p) : null;
    if (file === null) throw new Error('only dropped files can be imported');
    return file;
  });
}
const UPLOAD_ID = /^[0-9a-f-]{36}$/;
/** `/__rr-upload/<uuid>/<name>` -> the file in the run's temp folder; null when malformed. */
export function uploadFile(path: string): string | null {
  const [id, encoded, ...more] = path.slice(UPLOAD_PATH.length).split('/');
  if (!id || !UPLOAD_ID.test(id) || !encoded || more.length > 0) return null;
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  if (name === '.' || name === '..' || /[/\\\0]/.test(name)) return null;
  return join(app.getPath('userData'), 'uploads', id, name);
}

/** The registrations of `main/index.ts` that do not need the app's windows. */
async function registerMain(
  win: (role: AppRole) => ElectronWindow,
  toEditor: (event: string, data: unknown) => void,
  output: { open: boolean },
): Promise<void> {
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
  registerProjectIpc(() => recentChanged());
  registerProjectFilesIpc(
    recordingsDir,
    (fn) => sceneIpc.sceneGuard(fn),
    (targets) => pushMidiTargets(both(), targets),
    writeGate,
  );
  registerChromeIpc();
  app.on('clipboard', (text: string) => toEditor(WEB_EVENTS.clipboard, { text }));
  const showOutput = (open: boolean) => {
    output.open = open; // the editor's page says so if the popup did not open
    toEditor(WEB_EVENTS.output, { open } satisfies WebOutput);
  };
  registerOutputState(output, showOutput);
  const asker = createEditorAsker((ask) => {
    win('editor').webContents.send(CHANNELS.editorAsk, ask);
    return true;
  });
  guardedOn(ipcMain, CHANNELS.editorAnswer, (role, answer) => {
    if (role === 'editor') answerEditorAsk(asker, answer);
  });
  let scripts: ReturnType<typeof installScripts>['safety'] = null;
  const exportHost = createExportHost(projectRoot, {
    scriptsDenied: async () => (await scripts?.denied()) ?? false,
  });
  registerExportIpc(exportHost, projectRoot, () =>
    askEditor(asker, 'export.shadersNow', EXPORT_GATHER_TIMEOUT_MS),
  );
  const capture = setupCapture(quits);
  capture.attachWindow(win('output'));
  capture.addStatusWindow(win('editor'));

  let recent: RecentProject[] = [];
  const gate = createModuleGate();
  const installMenu = () => {
    const menu = Menu.buildFromTemplate(
      buildMenuTemplate(
        false,
        () => win('editor').webContents.send(CHANNELS.menuStage3Toggle),
        undefined,
        (id) => win('editor').webContents.send(CHANNELS.menuShowPanel, id),
        () => showOutput(!output.open),
        {
          recent,
          onCommand: (req) => win('editor').webContents.send(CHANNELS.menuProject, req),
          onRemoveMissing: () => void removeMissingRecent().then(() => recentChanged()),
          onClearRecent: () => void updateProjects(clearRecentProjects).then(() => recentChanged()),
          onRunScripts: () => void scripts?.resume(),
        },
        gate.inactive,
        () => toEditor(WEB_EVENTS.reload, {}),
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
  const refreshRecent = createRecentRefresh(
    () => readRecentProjects(),
    (list) => {
      recent = list;
      installMenu();
      win('editor').webContents.send(CHANNELS.projectRecentChanged, list);
    },
    (e) => log(`[project] recent list: ${String(e)}`),
  );
  const recentChanged = () => void refreshRecent();
  onModuleGateChange(gate, (inactive) => {
    capture.setEnabled(!inactive.includes(IPHONE_MODULE));
    capture.setRemoteEnabled(!inactive.includes(REMOTE_MODULE));
    installMenu();
  });
  installMenu();
  recentChanged();
  const modulesRead = readProjectModules(projectRoot(), log)
    .catch(() => undefined)
    .then((raw) => setModuleGateConfig(gate, raw));
  registerModulesIpc(gate, modulesRead, () => win('editor'), projectRoot);
  // before the first await: a page's `api:ready` is heard only after this
  const api = setupWebExternalApi({
    live: (role) => (win(role).webContents.isLoading() ? null : win(role)),
    projectRoot,
    defaultActive: () => activeModules(createBuiltinModuleRegistry()).map((m) => m.name),
    listAudio: () => audio.list(),
    runExport: exportHost.run,
    modules: {
      list: () => listProjectModules(projectRoot()),
      set: (name, enabled) =>
        modulesRead.then(() => setProjectModule(projectRoot(), gate, name, enabled)),
    },
    log,
  });
  for (const role of APP_ROLES)
    win(role).webContents.on('did-start-loading', () => {
      api.windowGone(role);
      if (role === 'editor') editorAskerGone(asker);
    });
  const trust = await readTrustStore(join(app.getPath('userData'), 'script-trust.json'));
  const installed = installScripts(
    projectRoot,
    () => win('output'),
    log,
    undefined,
    {
      trust,
      gate: createScriptGate(),
      editor: () => win('editor'),
      trustAll: trustAllFromEnv(process.env, false),
      // the output shares the editor's process: a hung one cannot be ended alone, and a hidden
      // tab's slow timers would look like a hang
      watchdogMs: NEVER_MS,
    },
    scriptOpenHost(),
    (raw) => setModuleGateConfig(gate, raw),
  );
  scripts = installed.safety;
  app.on('will-quit', installed.dispose);
  await opened;
}
/** The longest timer Node has (24 days). */
const NEVER_MS = 2 ** 31 - 1;

/** The output page is a frame of the editor's page; its window is a popup (output-window.ts). */
function registerOutputState(output: { open: boolean }, show: (open: boolean) => void): void {
  const state = (): PlacementState => ({
    displays: [],
    settings: DEFAULT_PLACEMENT,
    target: 'offscreen',
    displayIndex: null,
    fellBack: false,
    background: true,
    visible: output.open,
    manual: 'auto',
    fullscreen: false,
  });
  guardedHandle(ipcMain, CHANNELS.placementGet, state);
  for (const [channel, open] of [
    [CHANNELS.outputShow, true],
    [CHANNELS.outputHide, false],
  ] as const)
    guardedHandle(
      ipcMain,
      channel,
      () => {
        show(open);
        return state();
      },
      ['editor'],
    );
}
