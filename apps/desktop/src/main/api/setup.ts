/**
 * The external API in the running app (F7, decision 0021 A / F / G): opens the local endpoint when
 * enabled (enable.ts), writes this instance's discovery file, routes calls to the windows over IPC
 * (`api:call` / `api:reply` / `api:ready`) and cleans up on quit. index.ts tells it when a window
 * reloads / crashes / closes (`windowGone`).
 *
 * Main-side methods of later modules register on `router` (`registerMainApiHandler`); window-side
 * ones in the window's registry (renderer/src/api/).
 */
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { app, ipcMain, type BrowserWindow } from 'electron';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import type { AudioSnapshot } from '../../shared/audio-files';
import type { ProjectWriteTypesResult } from '../../shared/api/methods-project';
import { API_VERSION, isApiReply } from '../../shared/api/protocol';
import { CHANNELS } from '../../shared/channels';
import { guardedOn } from '../ipc-guard';
import { registerCaptureHandlers } from './capture-handlers';
import { registerCommandsHandlers } from './commands-handlers';
import { registerExportHandlers, type ExportHandlerDeps } from './export-handlers';
import { registerModulesHandlers, type ModulesHandlerDeps } from './modules-handlers';
import { registerProjectHandlers } from './project-handlers';
import { createApiCallLog, registerDocumentHandlers, withApiCallLog } from './document-handlers';
import { helloResult, registerCoreHandlers, type CoreHandlerDeps } from './core-handlers';
import {
  apiSocketPath,
  createApiToken,
  discoveryDir,
  findWorktreeRoot,
  pruneDeadSockets,
  pruneStaleApiInstances,
  removeApiInstance,
  writeApiInstance,
} from './discovery';
import { apiEndpointEnabled, apiMode } from './enable';
import {
  removeSocketFileSync,
  startApiEndpoint,
  stopApiEndpoint,
  type ApiEndpoint,
} from './endpoint';
import { apiMethodPolicyFromEnv, createApiRouter, routeApiCall, type ApiRouter } from './router';
import {
  callWindowBridge,
  createWindowBridge,
  goneWindowBridge,
  readyWindowBridge,
  replyWindowBridge,
} from './window-bridge';

export type ExternalApi = {
  readonly router: ApiRouter;
  /** A window began reloading / crashed / closed: its calls fail with noEditor / noOutput. */
  windowGone(role: AppRole): void;
  /** R704: a navigation that made the window "gone" was cancelled: it is the same live page. */
  windowRestored(role: AppRole): void;
};

export type ExternalApiDeps = {
  live: (role: AppRole) => BrowserWindow | null;
  projectRoot: () => string;
  /** SB04: rewrite the project's type definitions (`project.writeTypes`). */
  writeTypes: () => Promise<ProjectWriteTypesResult>;
  /** CA2: the project's `audio/` files (`project.listAudio`). */
  listAudio: () => Promise<AudioSnapshot>;
  /** F6-8: the web player export (`export.check`: `dir` null; `export.run`). */
  runExport: ExportHandlerDeps['run'];
  /** F5-6: `modules.list` / `modules.set` (the Inspector's Modules switches' functions). */
  modules: ModulesHandlerDeps;
  log: (line: string) => void;
};

/**
 * AI04: a PNG of the editor window (`capturePage` works on the off-screen background-mode window;
 * it never shows or focuses it), scaled when a size is asked.
 */
async function captureEditorPage(
  w: BrowserWindow | null,
  size: { width?: number; height?: number },
): Promise<Uint8Array | null> {
  if (!w || w.isDestroyed() || w.webContents.isDestroyed()) return null;
  let img = await w.webContents.capturePage();
  if (size.width !== undefined || size.height !== undefined)
    img = img.resize({ ...size, quality: 'good' });
  return img.toPNG();
}

/** Set up the API if enabled (null = off: nothing listens, no discovery file). */
export function setupExternalApi(deps: ExternalApiDeps): ExternalApi | null {
  if (!apiEndpointEnabled(process.env, process.argv, app.isPackaged)) return null;
  const bridge = createWindowBridge({
    send: (role, call) => {
      const w = deps.live(role);
      if (!w || w.webContents.isDestroyed()) return false;
      w.webContents.send(CHANNELS.apiCall, call);
      return true;
    },
  });
  const router = createApiRouter({
    methods: API_METHODS,
    policy: apiMethodPolicyFromEnv(process.env), // F5-8: method effects refused (0021 G)
    callWindow: (role, method, params, timeoutMs) =>
      callWindowBridge(bridge, role, method, params, timeoutMs),
  });
  const core: CoreHandlerDeps = {
    appVersion: app.getVersion(),
    mode: apiMode(app.isPackaged),
    projectRoot: deps.projectRoot,
  };
  registerCoreHandlers(router, core);
  registerCommandsHandlers(router);
  registerDocumentHandlers(router);
  registerProjectHandlers(router, { writeTypes: deps.writeTypes, listAudio: deps.listAudio });
  registerExportHandlers(router, { run: deps.runExport });
  registerModulesHandlers(router, deps.modules);
  registerCaptureHandlers(router, {
    capturePage: (size) => captureEditorPage(deps.live('editor'), size),
  });
  guardedOn(ipcMain, CHANNELS.apiReply, (role, reply) => {
    if (isApiReply(reply)) replyWindowBridge(bridge, role, reply);
  });
  guardedOn(ipcMain, CHANNELS.apiReady, (role) => readyWindowBridge(bridge, role));

  const token = createApiToken();
  const path = apiSocketPath(process.pid);
  const dir = discoveryDir();
  let endpoint: ApiEndpoint | null = null;
  let file: string | null = null;
  let quitting = false;

  // housekeeping first (0021 F): files / sockets of crashed instances; best effort, never fatal.
  // Then listen: a path that cannot be prepared rejects here (endpoint off, the app goes on).
  void (async () => {
    try {
      const gone = await pruneStaleApiInstances(dir, { self: process.pid });
      const socks = pruneDeadSockets([dirname(path), tmpdir(), '/tmp'], { self: process.pid });
      if (gone.length + socks.length > 0)
        deps.log(`[api] removed ${gone.length} stale instance(s), ${socks.length} stale socket(s)`);
    } catch (e) {
      deps.log(`[api] stale instance cleanup failed: ${String(e)}`);
    }
    return startApiEndpoint({
      path,
      token,
      hello: () => helloResult(router, core),
      dispatch: withApiCallLog(router, (method, params) => routeApiCall(router, method, params)),
      log: deps.log,
      audit: createApiCallLog(router),
    });
  })().then(
    (ep) => {
      if (quitting) {
        void stopApiEndpoint(ep);
        return;
      }
      endpoint = ep;
      file = writeApiInstance(dir, {
        kind: 'render-riff-instance',
        version: 1,
        pid: process.pid,
        socket: path,
        token,
        projectRoot: deps.projectRoot(),
        worktreeRoot: app.isPackaged ? null : findWorktreeRoot(app.getAppPath()),
        appVersion: core.appVersion,
        apiVersion: API_VERSION,
        mode: core.mode,
        startedAt: Date.now(),
      });
      // never the token: only where the instance is described
      deps.log(`[api] listening (discovery ${file})`);
    },
    (e: unknown) => deps.log(`[api] endpoint failed to start: ${String(e)}`),
  );

  const cleanupSync = () => {
    if (file) removeApiInstance(file);
    file = null;
    removeSocketFileSync(path);
  };
  app.on('will-quit', () => {
    quitting = true;
    if (file) removeApiInstance(file);
    file = null;
    if (endpoint) void stopApiEndpoint(endpoint);
    endpoint = null;
  });
  process.on('exit', cleanupSync);

  return {
    router,
    windowGone: (role) => goneWindowBridge(bridge, role),
    windowRestored: (role) => readyWindowBridge(bridge, role),
  };
}
