import './crash-guard-boot';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  MessageChannelMain,
  powerMonitor,
  screen,
  session,
  type BaseWindow,
} from 'electron';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordingsDir, setupCapture } from './capture-ipc';
import { createModuleGate, onModuleGateChange, setModuleGateConfig } from './module-gate';
import { registerModulesIpc } from './modules-ipc';
import { listProjectModules, setProjectModule } from './project-modules';
import { setupCompiler } from './compiler-ipc';
import {
  installDevScreenshot,
  installTimedShots,
  shotOptionsFrom,
  timedShotsFrom,
} from './dev-screenshot';
import { installMidiPermission } from './midi-permission';
import { buildMenuTemplate } from './menu';
import { CHANNELS } from '../shared/channels';
import { ROLE_TITLE, type AppRole } from '../shared/app-windows';
import type { PlacementSettings } from '../shared/output-placement';
import { guardedOn, registerSenderRole } from './ipc-guard';
import { rendererDevUrl } from './renderer-dev-url';
import {
  createPortLinker,
  createReloadGuard,
  linkDownNotified,
  mayNavigateSelf,
  outputWindowMenuAction,
  quitsWithoutEditor,
  showOutputWindow,
} from './app-windows';
import { createOutputPlacer, type OutputPlacer } from './output-placement';
import {
  loadPlacementSettings,
  registerPlacementIpc,
  savePlacementSettings,
} from './placement-ipc';
import { createMeasureWriter } from './measure-writer';
import { installMonitorWindows } from './monitor-windows';
import { isSmokeMode, runSmoke } from './smoke';
import { createOutputSmokeWait, prepareSmokeProject } from './smoke-output';
import { registerLastGoodIpc } from './last-good-ipc';
import { registerSessionValuesIpc } from './session-values-ipc';
import { registerSketchIpc } from './sketch-files-ipc';
import { apiEndpointEnabled, createNavigationTracker } from 'app-mcp-bridge/host';
import { openProjectAtStart, projectRoot, sampleDir, setQuitForSwitch } from './project';
import { projectPath } from './project-root';
import { checkSampleProjectDir } from './project-new';
import { registerUiLayoutIpc } from './ui-layout-ipc';
import { answerEditorAsk, askEditor, createEditorAsker, editorAskerGone } from './editor-ask';
import { createQuitGate, installQuitHold } from './quit-hold';
import { asksUnsaved, createLeaveAsk, createSystemEnd, guardClose } from './leave-ask';
import { EXPORT_GATHER_TIMEOUT_MS } from '../shared/api/methods-export';
import { createExportHost, registerExportIpc } from './export/export-host';
import { registerSceneIpc } from './scene-ipc';
import { registerAudioIpc, registerAudioScheme } from './audio-ipc';
import { registerTimelineIpc } from './timeline-ipc';
import { createRemoteLayoutHost } from './remote-layout-file';
import { pushRemoteLayout, registerRemoteLayoutIpc } from './remote-layout-ipc';
import midiTargetsJson from '../renderer/src/midi/targets.config.json';
import { pushMidiTargets, registerMidiTargetsIpc } from './midi-targets-ipc';
import { registerProjectFilesIpc } from './project-files-ipc';
import { createWriteGate } from './write-gate';
import { registerChromeIpc, watchMaximized } from './chrome-ipc';
import {
  readRecentProjects,
  registerProjectIpc,
  removeMissingRecent,
  updateProjects,
} from './project-ipc';
import { createRecentRefresh } from './project-recent';
import { clearRecentProjects } from './projects-file';
import type { RecentProject } from '../shared/project-switch';
import { loadPlaySettings, registerPlaySettingsIpc } from './play-settings-ipc';
import { installSpikeOneEngine, isSpikeOneEngine } from './spike-one-engine';
import {
  installScripts,
  readProjectModules,
  registerScriptScheme,
  trustAllFromEnv,
  watchdogMsFromEnv,
  type ScriptSafety,
} from './scripts-ipc';
import { scriptOpenHost } from './script-open-host';
import { createScriptGate, readTrustStore } from './script-safety';
import { smokeScript } from './script-transform';
import { createProjectTypes, refreshProjectTypes, smokeTypes } from './script-types';
import {
  activeModules,
  createBuiltinModuleRegistry,
  IPHONE_MODULE,
  REMOTE_MODULE,
} from '@render-riff/scene';
import { RENDER_RIFF_API_IDENTITY } from './api/app-identity';
import { setupExternalApi, type ExternalApi } from './api/setup';
import {
  backgroundSwitches,
  isBackgroundMode,
  isOffscreen,
  outputFrameOptions,
  windowOptionsFor,
  editorFrameOptions,
} from './window-options';

/** SB04: the generated `.d.ts` bundle (dev / e2e: `apps/desktop/resources`; packaged: a resource). */
function scriptTypesSourceDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'script-types')
    : join(import.meta.dirname, '..', '..', 'resources', 'script-types');
}
/** The modules that are on before the output window says (the always-on ones). */
const defaultActiveModules = (): string[] =>
  activeModules(createBuiltinModuleRegistry()).map((m) => m.name);

let placer: OutputPlacer | null = null;
// SB02 (decision 0022 E): the project scripts scheme must be registered before ready
registerScriptScheme();
// CA2 (decision 0037): the project's audio/ files are served to the output window over rr-audio:
registerAudioScheme();
// PJ01: every project-file IPC below is rooted at projectRoot() (main/project.ts)
const projectOpened = openProjectAtStart();
// RQ1: one gate for every IPC that saves project files and for the Project panel's Rename / Delete
// (SV1: it looks whether a name is on disk when a save comes right after that name was renamed)
const writeGate = createWriteGate((path) =>
  existsSync(projectPath(projectRoot(), ...path.split('/'))),
);
const sketchIpc = registerSketchIpc(writeGate);
registerPlacementIpc(
  () => placer,
  // OUT2: Start output / Play Standalone / a placement show re-create a closed output window
  () => {
    showOutputWindowNow();
    return placer!.state();
  },
  () => !!live('output'),
);
registerLastGoodIpc(projectRoot); // RV01: one last-good file per project
registerSessionValuesIpc();
const uiLayoutIpc = registerUiLayoutIpc(projectRoot);
// MD1: what main asks the editor page itself (the external API's bridge can be off)
const editorAsker = createEditorAsker((ask) => {
  const w = live('editor');
  if (!w || w.webContents.isDestroyed() || w.webContents.isCrashed()) return false;
  w.webContents.send(CHANNELS.editorAsk, ask);
  return true;
});
guardedOn(ipcMain, CHANNELS.editorAnswer, (role, answer) => {
  if (role === 'editor') answerEditorAsk(editorAsker, answer);
});
const LAYOUT_FLUSH_TIMEOUT_MS = 1000;
// MS1: unsaved shader text is asked about before a quit, a reload and a close of the editor. The
// question comes first: every job that holds a quit is installed on `quitGate`, not on the app
const leaveAsk = createLeaveAsk({
  asker: editorAsker,
  timeoutMs: LAYOUT_FLUSH_TIMEOUT_MS,
  show: () => {
    const w = live('editor');
    if (!w || isBackgroundMode(process.env)) return; // nothing may come to the front
    if (w.isMinimized()) w.restore();
    w.show();
  },
});
const unsavedAsked = asksUnsaved(process.env, app.isPackaged);
const systemEnd = createSystemEnd(); // a shutdown / logout is never blocked by a question
const quitGate = createQuitGate(
  app,
  (asking) => leaveAsk('quit', asking),
  () => !unsavedAsked || systemEnd.ends(),
);
setQuitForSwitch(quitGate.quitNow); // the switch asked already
// MD1: a layout change inside the save's debounce is written before the app quits; an editor that
// is closed is not waited for, one that hangs for a second at most
installQuitHold(
  quitGate,
  () =>
    askEditor(editorAsker, 'layout.flush', LAYOUT_FLUSH_TIMEOUT_MS)
      .catch(() => undefined)
      .then(() => uiLayoutIpc.settled()),
  { timeoutMs: LAYOUT_FLUSH_TIMEOUT_MS },
);
const sceneIpc = registerSceneIpc(projectRoot, writeGate);
// SV1: the scene's last edit is written before the app quits, the save's debounce included; what the
// page sends while it closes is waited for once more
const SCENE_QUIT_WAIT_MS = 5000;
installQuitHold(
  quitGate,
  () =>
    askEditor(editorAsker, 'scene.flush', LAYOUT_FLUSH_TIMEOUT_MS)
      .catch(() => undefined)
      .then(() => sceneIpc.settled()),
  { timeoutMs: SCENE_QUIT_WAIT_MS },
);
installQuitHold(app, () => sceneIpc.settled(), {
  event: 'will-quit',
  when: () => sceneIpc.saving(),
  timeoutMs: SCENE_QUIT_WAIT_MS,
});
const timelineIpc = registerTimelineIpc(projectRoot, writeGate); // TL07
// F5-4: remote.json (iPhone layout); consumers (F5-3b / F5-7) read `.get()` and subscribe via onChange
// F5-3b: the output window reads it over IPC and gets every change
const remoteLayout = createRemoteLayoutHost({
  root: projectRoot,
  defaultSlots: midiTargetsJson.slots,
  onChange: (s) => pushRemoteLayout(live('output'), s),
});
registerRemoteLayoutIpc(() => remoteLayout.get());
app.on('will-quit', () => remoteLayout.dispose());
// VM1: which param each MIDI slot drives in this project; the editor changes it, both windows follow
registerMidiTargetsIpc({
  root: projectRoot,
  defaults: midiTargetsJson.slots,
  windows: () => [live('editor'), live('output')],
});
const audioIpc = registerAudioIpc(projectRoot); // CA2
registerPlaySettingsIpc(() => live('output')); // CA4: the output gets the A/V offset changes
// PJ02: File > New / Open / Open Recent and the first-start picker (the menu is rebuilt when the recent list changes)
registerProjectIpc(() => recentChanged());
// F6-8: the web player export (File > Export Web Player..., API export.check / export.run)
const exportHost = createExportHost(projectRoot, {
  scriptsDenied: async () => (await scriptSafety?.denied()) ?? false,
});
registerExportIpc(exportHost, projectRoot, () =>
  askEditor(editorAsker, 'export.shadersNow', EXPORT_GATHER_TIMEOUT_MS),
);
// PB02: the Project panel's file operations (New Folder / Shader, Rename, Delete to the trash, ...)
// PB04: Rename / Delete refuse the scene the editor has open (also in main, not only the renderer)
registerProjectFilesIpc(
  recordingsDir,
  (fn) => sceneIpc.sceneGuard(fn),
  (targets) => pushMidiTargets([live('editor'), live('output')], targets),
  writeGate,
);
// UI04: the editor's designed title bar (caption buttons, in-window menu) on Windows / Linux
registerChromeIpc();

// Background launch (agents/tests): no activation, no Dock icon, no focus steal.
if (isBackgroundMode(process.env) && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
  app.dock?.hide();
}
// Background mode keeps the window off-screen; these keep it rendering at full rate there.
for (const sw of backgroundSwitches(process.env)) app.commandLine.appendSwitch(sw);

let capture: ReturnType<typeof setupCapture> | null = null;
/** Decision 0042 §5: which modules are off (the project's settings.modules). */
const moduleGate = createModuleGate();
/** SB05: the project scripts' trust prompt, watchdog and crash-loop breaker (after ready). */
let scriptSafety: ScriptSafety | null = null;
/** AI01 (decision 0021): the external API (null until ready; its endpoint is off unless enabled). */
let externalApi: ExternalApi | null = null;

/**
 * The two app windows (T411, decision 0011 #2): `output` = render host / GPU / Engine / capture /
 * MIDI (the frames people see), `editor` = code + HUD, protocol messages only. Same renderer page,
 * `?role=<role>`. Both follow the window rules (architecture.md "Window ordering"): background mode
 * = hidden, off-screen, shown inactive; foreground = the editor shows normally and the output is
 * shown inactive next to it (projector placement: T412).
 */
const wins: Record<AppRole, BrowserWindow | null> = { output: null, editor: null };
const live = (role: AppRole): BrowserWindow | null => {
  const w = wins[role];
  return w && !w.isDestroyed() ? w : null;
};
// One link = three channels: the protocol channel, the scene-view frame channel (SC08: the
// output posts transferred ImageBitmaps on it, the editor acks) and the Game view tab's frame
// channel (P404, the same stream of the game picture), all replaced on every link.
const linker = createPortLinker<Electron.MessagePortMain[]>({
  makeChannel: () => {
    const msg = new MessageChannelMain();
    const frames = new MessageChannelMain();
    const game = new MessageChannelMain();
    return {
      port1: [msg.port1, frames.port1, game.port1],
      port2: [msg.port2, frames.port2, game.port2],
    };
  },
  send: (role, ports) => {
    const w = live(role);
    if (!w) return false;
    w.webContents.postMessage(CHANNELS.enginePort, null, ports);
    return true;
  },
  close: (ports) => ports.forEach((p) => p.close()),
  down: (role) => {
    const w = live(linkDownNotified(role));
    if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.engineLinkDown);
  },
  log: (l) => console.log(l),
});
const OUTPUT_SIZE = { width: 1280, height: 800 };
const outputFrame = outputFrameOptions(process.env, process.platform);
const editorFrame = editorFrameOptions(process.env, process.platform);

function displayBounds() {
  return screen.getAllDisplays().map((d) => d.bounds);
}

function createAppWindow(role: AppRole, extraQuery: Record<string, string> = {}): BrowserWindow {
  const opts = windowOptionsFor(process.env, displayBounds());
  // The output window renders beside / behind the editor: never placed by the OS over it, never
  // throttled (its rAF drives the whole frame, decision 0011 #12; S401).
  const output = role === 'output';
  const win = new BrowserWindow({
    ...(output ? OUTPUT_SIZE : { width: 1280, height: 800 }),
    title: ROLE_TITLE[role],
    // The output window is a projection surface: frameless (no title bar / menu bar space) and
    // allowed to be as large as a display so setBounds(display.bounds) is not clamped (T412).
    ...(output ? outputFrame.options : editorFrame.options),
    ...opts.offscreen,
    show: output ? false : opts.show,
    backgroundColor: '#000000',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: output ? false : opts.backgroundThrottling,
    },
  });
  wins[role] = win;
  registerSenderRole(win.webContents, role); // IPC role checks use this, not the page URL
  // Never navigate away from the app page (a reload of itself is fine: see mayNavigateSelf).
  // R704: did-start-loading comes first, so a cancelled navigation brings the page back
  const nav = createNavigationTracker({
    gone: () => {
      linker.gone(role);
      if (!output) editorAskerGone(editorAsker);
      externalApi?.windowGone(role); // AI01: API calls get noEditor / noOutput until it is ready
    },
    restore: () => {
      linker.loaded(role); // the same live page: link it again (the pages replace their end)
      externalApi?.windowRestored(role);
    },
    isLoading: () => !win.isDestroyed() && win.webContents.isLoading(),
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (mayNavigateSelf(win.webContents.getURL(), url)) return;
    e.preventDefault();
    nav.blocked();
  });
  if (output || opts.showInactiveOnReady)
    win.once('ready-to-show', () => {
      // placement (output): off-screen in background mode, else beside the editor / on the chosen
      // display; shown inactive so it never takes focus from the editor
      // showInactive() orders the window front (macOS); in background mode it is off-screen.
      // P404: the output starts HIDDEN (it renders anyway: it owns the GPU and streams the
      // editor's Game / Scene view tabs); Play Standalone, Window > Output Window or a placement
      // choice shows it. "Start in Play Standalone" (play settings) shows it at once.
      if (output && placer) placer.place(loadPlaySettings().startStandalone);
      else win.showInactive();
      if (!opts.offscreen) return;
      const b = win.getBounds();
      console.log(
        `[window] ${role} background bounds ${JSON.stringify(b)} offscreen=${isOffscreen(b, displayBounds())}`,
      );
    });
  // A new link on every (re)load of either page; a crashed page is reloaded (A12: the other
  // window keeps running meanwhile; the output restores itself from last-good).
  win.webContents.on('did-finish-load', () => {
    nav.finished();
    linker.loaded(role);
  });
  // a reload (Cmd+R, crash reload) drops the page's old port: the other window must know at once
  win.webContents.on('did-start-loading', () => {
    nav.start();
    if (output) scriptSafety?.outputLoading(); // SB05: a new page: watched once it beats
  });
  // SB05: Chromium's hang monitor (input not handled): the scripts' watchdog decides
  if (output) win.webContents.on('unresponsive', () => scriptSafety?.outputUnresponsive());
  win.webContents.on('did-stop-loading', () => nav.stop());
  const mayReload = createReloadGuard();
  win.webContents.on('render-process-gone', (_e, details) => {
    linker.gone(role);
    if (!output) editorAskerGone(editorAsker);
    externalApi?.windowGone(role);
    console.log(`[windows] ${role} renderer gone (${details.reason})`);
    // SB05: the scripts' watchdog ended a hung output itself (and reloads it without scripts)
    if (output && scriptSafety?.outputGone(details.reason)) return;
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    if (mayReload()) win.webContents.reload();
    else console.log(`[windows] ${role}: crashed too often, not reloading`);
  });
  win.on('closed', () => {
    linker.gone(role);
    if (!output) editorAskerGone(editorAsker);
    externalApi?.windowGone(role);
    if (wins[role] === win) wins[role] = null;
  });
  const url = rendererDevUrl();
  // the editor page makes room for the system buttons of the merged title bar (U11)
  const titlebar = output ? 'none' : editorFrame.kind;
  // UI01: RENDER_RIFF_KIT_GALLERY=1 (unpackaged only) shows the kit gallery in the editor window
  // (the renderer honours `kit=1` in dev / e2e builds only, kit/gallery-flag.ts)
  const kit = !output && !app.isPackaged && process.env['RENDER_RIFF_KIT_GALLERY'] === '1';
  const query: Record<string, string> = {
    role,
    titlebar,
    ...(kit ? { kit: '1' } : {}),
    // CA4 (0037 §3.12): the output's audio uses the silent sink in background mode
    ...(output && isBackgroundMode(process.env) ? { bg: '1' } : {}),
    ...extraQuery,
  };
  if (url) void win.loadURL(`${url}?${new URLSearchParams(query).toString()}`);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'), { query });
  return win;
}

function newPlacer(initial: PlacementSettings): OutputPlacer {
  const background = isBackgroundMode(process.env);
  return createOutputPlacer({
    getWindow: () => live('output'),
    getEditorBounds: () => live('editor')?.getBounds() ?? null,
    screen,
    background,
    size: OUTPUT_SIZE,
    trafficLights: outputFrame.trafficLights,
    initial,
    onSettings: background ? undefined : savePlacementSettings,
    onChange: (st) => {
      // both pages: the editor's picker / button and the output page's drag strip (T423)
      for (const w of [live('editor'), live('output')])
        if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.placementChanged, st);
    },
    log: (l) => console.log(l),
  });
}

function createOutputWindow(): void {
  const again = placer !== null;
  placer ??= newPlacer(loadPlacementSettings(isBackgroundMode(process.env)));
  const win = createAppWindow('output');
  // SH1: a window created again has its place at once (the fullscreen toggle starts from it)
  if (again) placer.place(false);
  // SH1: after a close the editor's controls must not go on saying "On". A fresh placer keeps the
  // choice and drops the manual fullscreen; the old one must stop listening to display events or
  // both would place the next window
  win.on('closed', () => {
    if (!placer) return;
    const { settings } = placer.state();
    placer.dispose();
    placer = newPlacer(settings);
    placer.place(false); // no window: only tells the pages
  });
  audioIpc.watchFor(win); // CA4: the audio clock re-decodes a file whose mtime changed
  // TB3 (decision 0029 §3): no timeline files for the output: the editor mirrors its documents
  // the user dragged / resized the windowed output: remember it (T423; ignored in background mode)
  win.on('moved', () => placer?.noteBounds(win.getBounds()));
  win.on('resized', () => placer?.noteBounds(win.getBounds()));
  // Monitor windows (T421) are children of the output page (its renderer draws into them).
  installMonitorWindows(win, process.env, displayBounds);
  capture?.attachWindow(win);
  const shot = shotOptionsFrom(process.env, app.isPackaged);
  if (shot) installDevScreenshot(win, shot, quitGate.quitNow);
  const timed = timedShotsFrom(process.env, app.isPackaged);
  if (timed) installTimedShots(win, timed, quitGate.quitNow);
  // `npm run measure`: persist the renderer's result line and quit (inert unless the env is set).
  // Ignored in packaged builds (the environment must not be able to make the app write files).
  // The measured applies run on the output side (engine service), so its console carries the line.
  const measureOut = app.isPackaged ? undefined : process.env['RENDER_RIFF_MEASURE_OUT'];
  if (measureOut) {
    const onLine = createMeasureWriter(measureOut, quitGate.quitNow);
    win.webContents.on('console-message', (e) => onLine(e.message));
  }
}

function createEditorWindow(): void {
  const win = createAppWindow('editor');
  guardClose(win, {
    ask: () => leaveAsk('close'),
    passes: () => !unsavedAsked || quitGate.passed() || systemEnd.ends(),
  });
  win.on('query-session-end', systemEnd.note); // Windows: it closes the windows without a quit
  watchMaximized(win);
  // the editor shows the sketch files (external-change pushes) and the capture status
  sketchIpc.watchFor(win);
  timelineIpc.watchFor(win); // TL07 / TB2: the editor owns the timeline documents
  audioIpc.watchFor(win); // CA2: the editor lists the project's audio/
  capture?.addStatusWindow(win);
  // the output goes beside the editor: place it again once the editor has its real bounds
  win.once('ready-to-show', () => placer?.place(false));
  // children: none (monitor windows belong to the output page)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // SPIKE SV01 (dev-only, unpackaged + RENDER_RIFF_SPIKE_ONEENGINE=1): one output child window
  if (isSpikeOneEngine(process.env, app.isPackaged))
    installSpikeOneEngine(win, process.env, () => live('output'));
}

/** OUT2: show the output window; a closed one is created again first (it links once loaded). */
function showOutputWindowNow(): void {
  showOutputWindow({
    live: () => !!live('output'),
    create: createOutputWindow,
    // after the placer's own ready-to-show placement: the user asked to see it
    whenReady: (cb) => void live('output')?.once('ready-to-show', cb),
    show: () => void placer?.show(),
  });
}

/**
 * PK1 (smoke mode only): a temp copy of the sample project with built-in scripts, served by the
 * real loader (no trust prompt: the scripts are the app's own), and the output window opened on it
 * with `smoke=script`: its renderer imports them over rr-script: and prints the line main waits for.
 */
async function smokeOutputScript(): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'rr-output-smoke-'));
  let win: BrowserWindow | null = null;
  try {
    const project = join(dir, 'project');
    await prepareSmokeProject(sampleDir(), project);
    installScripts(
      () => project,
      () => live('output'),
      (l) => console.log(l),
    );
    const wait = createOutputSmokeWait();
    win = createAppWindow('output', { smoke: 'script' });
    win.webContents.on('console-message', (e) => wait.feed(e.message));
    win.webContents.on('did-fail-load', (_e, code, desc) =>
      wait.fail(`load failed ${code} ${desc}`),
    );
    win.webContents.on('render-process-gone', (_e, d) => wait.fail(`renderer gone (${d.reason})`));
    return await wait.result;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** SH1: outside macOS the app ends when the editor is closed and no window is shown any more. */
function quitIfNothingShown(): void {
  // once the event is over: the closed window is gone from the list then
  setImmediate(() => {
    const anyShown = BrowserWindow.getAllWindows().some(
      (w) => !w.isDestroyed() && (w.isVisible() || w.isMinimized()),
    );
    if (quitsWithoutEditor(process.platform, { editorOpen: !!live('editor'), anyShown }))
      app.quit();
  });
}

function createWindows(): void {
  if (!live('output')) createOutputWindow();
  if (!live('editor')) createEditorWindow();
}

/**
 * RV01: the recent list as last probed (async, bounded: main/project-recent.ts). The menu is
 * built from it synchronously; a hung network mount in the list cannot freeze main.
 */
let recentCache: RecentProject[] = [];

/** RV01: the recent list changed: probe it again, rebuild the menu, push it to the editor. */
const refreshRecent = createRecentRefresh(
  () => readRecentProjects(),
  (list) => {
    recentCache = list;
    installMenu();
    const w = live('editor');
    if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.projectRecentChanged, list);
  },
  (e) => console.log(`[project] recent list: ${String(e)}`),
);
function recentChanged(): void {
  void refreshRecent();
}

/** View > Reload / Force Reload of the focused window; the editor asks about unsaved text first. */
async function reloadWindow(win: BaseWindow | undefined, ignoreCache: boolean): Promise<void> {
  if (!(win instanceof BrowserWindow)) return;
  if (win === live('editor') && unsavedAsked && !(await leaveAsk('reload'))) return;
  if (win.isDestroyed()) return;
  if (ignoreCache) win.webContents.reloadIgnoringCache();
  else win.webContents.reload();
}

/** (Re)build the application menu; File > Open Recent reads projects.json each time. */
function installMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate(
        process.platform === 'darwin',
        () => {
          // the editor turns the menu item into a protocol message (like the key)
          live('editor')?.webContents.send(CHANNELS.menuStage3Toggle);
        },
        undefined,
        // U07: Window > Panels: the editor window shows the panel (command `panel.show`)
        (id) => live('editor')?.webContents.send(CHANNELS.menuShowPanel, id),
        // P404: Window > Output Window shows / hides the output window (main owns it);
        // OUT1: a closed one is created again (it links to the editor once loaded)
        () => {
          const out = live('output');
          const action = outputWindowMenuAction(out ? { visible: out.isVisible() } : null);
          if (action === 'create' || action === 'show') showOutputWindowNow();
          else placer?.hide();
        },
        {
          recent: recentCache,
          // the editor flushes the scene and stops Play, then switches (renderer/src/projects/)
          onCommand: (req) => live('editor')?.webContents.send(CHANNELS.menuProject, req),
          onRemoveMissing: () => void removeMissingRecent().then(() => recentChanged()),
          onClearRecent: () => void updateProjects(clearRecentProjects).then(() => recentChanged()),
          onRunScripts: () => void scriptSafety?.resume(),
        },
        moduleGate.inactive,
        (win, ignoreCache) => void reloadWindow(win, ignoreCache),
      ),
    ),
  );
}

void app.whenReady().then(async () => {
  const compiler = setupCompiler();
  if (isSmokeMode(process.env)) {
    // Packaged-app smoke: compiles through the real utility and the checks below, then quit. Its
    // one window is the output window of the PK1 check (background mode: off-screen, no focus).
    // 45 s: the PK1 check alone may take OUTPUT_SCRIPT_TIMEOUT_MS (20 s)
    const timer = setTimeout(() => {
      console.log('[smoke] ok=false timeout');
      app.exit(1);
    }, 45_000);
    void runSmoke({
      compile: compiler.compile,
      loadDefaultSketch: () => sketchIpc.load('default'),
      wasmEntry: compiler.wasmEntry,
      isPackaged: app.isPackaged,
      log: (l) => console.log(l),
      // RV01: the sample project a first New Project copies is in the build
      checkSampleProject: () => checkSampleProjectDir(sampleDir()),
      // R702: the packaged app must not open the endpoint unless asked
      apiEndpoint: apiEndpointEnabled(
        RENDER_RIFF_API_IDENTITY,
        process.env,
        process.argv,
        app.isPackaged,
      ),
      // SB02: the project scripts loader's main side works in this build (lexer bundled)
      checkScript: smokeScript,
      // SB04: the shipped type definitions can be written into a project
      checkTypes: () => smokeTypes(scriptTypesSourceDir(), defaultActiveModules()),
      // PK1: the output window imports a project script over rr-script: (privileged scheme in
      // this build's fuses / asar)
      checkOutputScript: smokeOutputScript,
    })
      .catch((e: unknown) => {
        console.log(`[smoke] ok=false error=${String(e)}`);
        return 1;
      })
      .then((code) => {
        clearTimeout(timer);
        app.exit(code);
      });
    return;
  }
  installMenu();
  // MS1: neither the end of the system session nor a signal (Ctrl+C in the terminal, a script that
  // stops the app) waits for an answer; a second signal ends the process at once
  powerMonitor.on('shutdown', () => {
    systemEnd.note();
    if (quitGate.pending()) quitGate.quitNow();
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, quitGate.quitNow);
  recentChanged(); // RV01: the menu's Open Recent fills in once the folders are probed
  installMidiPermission(session.defaultSession, rendererDevUrl());
  capture = setupCapture(quitGate);
  // decision 0042: the project's modules decide the iPhone utility, the panels and Window > Panels
  onModuleGateChange(moduleGate, (inactive) => {
    capture?.setEnabled(!inactive.includes(IPHONE_MODULE));
    // F5-7: the remote plugin's flag in the utility (off with the iPhone plugin it depends on)
    capture?.setRemoteEnabled(!inactive.includes(REMOTE_MODULE));
    installMenu();
  });
  const modulesRead = readProjectModules(projectRoot(), (l) => console.log(l))
    .catch(() => undefined)
    .then((raw) => setModuleGateConfig(moduleGate, raw));
  registerModulesIpc(moduleGate, modulesRead, () => live('editor'), projectRoot);
  // SB04: the project's type definitions (`.render-riff/types`, tsconfig.json): written on open,
  // when the enabled modules change (`scripts:begin`) and by `project.writeTypes`
  const projectTypes = createProjectTypes({
    root: projectRoot,
    sourceDir: scriptTypesSourceDir,
    defaultActive: defaultActiveModules,
    log: (l) => console.log(l),
  });
  void refreshProjectTypes(projectTypes).catch((e: unknown) =>
    console.log(`[scripts] could not write the type definitions: ${String(e)}`),
  );
  // AI01: before the windows, so their `api:ready` is heard
  externalApi = setupExternalApi({
    live,
    projectRoot,
    writeTypes: () => refreshProjectTypes(projectTypes),
    listAudio: () => audioIpc.list(),
    runExport: exportHost.run,
    modules: {
      list: () => listProjectModules(projectRoot()),
      // after main's first read of the modules (it must not overwrite this write's gate update)
      set: (name, enabled) =>
        modulesRead.then(() => setProjectModule(projectRoot(), moduleGate, name, enabled)),
    },
    log: (l) => console.log(l),
  });
  // SB02: the project's scripts/** served to the output window over rr-script:
  // SB05: behind the trust prompt (answers in userData), the watchdog and the crash-loop breaker
  const trust = await readTrustStore(join(app.getPath('userData'), 'script-trust.json'));
  const watchdogMs = watchdogMsFromEnv(process.env, app.isPackaged);
  scriptSafety = installScripts(
    projectRoot,
    () => live('output'),
    (l) => console.log(l),
    projectTypes,
    {
      trust,
      gate: createScriptGate(),
      editor: () => live('editor'),
      trustAll: trustAllFromEnv(process.env, app.isPackaged),
      ...(watchdogMs !== undefined ? { watchdogMs } : {}),
    },
    scriptOpenHost(),
    // decision 0042 §5: every read of settings.modules updates main's module gate
    (raw) => setModuleGateConfig(moduleGate, raw),
  ).safety;
  await projectOpened; // M2c: a migration of the project's files is done before a window reads them
  // SH1: every window counts (a monitor window too); set here, so the smoke mode has none of it
  app.on('browser-window-created', (_e, win) => {
    win.on('closed', quitIfNothingShown);
    win.on('hide', quitIfNothingShown);
  });
  createWindows();
  // macOS: clicking the Dock icon brings back a closed editor / output window
  app.on('activate', () => createWindows());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
