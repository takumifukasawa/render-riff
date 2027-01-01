/**
 * The external API in the running app (F7, decision 0021 A / F / G), render-riff's composition of
 * the package `app-mcp-bridge` (decision 0047): the router with main's handlers and the line to the windows over IPC
 * (`api:call` / `api:reply` / `api:ready`) always; the local endpoint and this instance's discovery
 * file only when enabled (`apiEndpointEnabled`), cleaned up on quit. index.ts tells it when a window reloads /
 * crashes / closes (`windowGone`).
 *
 * Main-side methods of later modules register on `router` (`registerMainApiHandler`); window-side
 * ones in the window's registry (renderer/src/api/).
 */
import { app, ipcMain, type BrowserWindow } from 'electron';
import {
  apiEndpointEnabled,
  apiMethodPolicyFromEnv,
  apiMode,
  callWindowBridge,
  closeOpenedEndpoint,
  closeOpenedEndpointSync,
  createApiRouter,
  createWindowBridge,
  findWorktreeRoot,
  goneWindowBridge,
  openApiEndpoint,
  readyWindowBridge,
  replyWindowBridge,
  routeApiCall,
  type MethodRefusalText,
} from 'app-mcp-bridge/host';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import type { AudioSnapshot } from '../../shared/audio-files';
import type { ProjectWriteTypesResult } from '../../shared/api/methods-project';
import {
  API_METHOD_EFFECTS,
  API_VERSION,
  isApiReply,
  type ApiErrorCode,
  type ApiMethodEffect,
} from '../../shared/api/protocol';
import { CHANNELS } from '../../shared/channels';
import { guardedOn } from '../ipc-guard';
import { RENDER_RIFF_API_IDENTITY } from './app-identity';
import type { ApiRouter } from './app-router';
import { registerCaptureHandlers } from './capture-handlers';
import { registerCommandsHandlers } from './commands-handlers';
import { helloResult, registerCoreHandlers, type CoreHandlerDeps } from './core-handlers';
import { createApiCallLog, registerDocumentHandlers, withApiCallLog } from './document-handlers';
import { registerExportHandlers, type ExportHandlerDeps } from './export-handlers';
import { registerModulesHandlers, type ModulesHandlerDeps } from './modules-handlers';
import { registerProjectHandlers } from './project-handlers';

export type ExternalApi = {
  readonly router: ApiRouter;
  /** A window began reloading / crashed / closed: its calls fail with noEditor / noOutput. */
  windowGone(role: AppRole): void;
  /** R704: a navigation that made the window "gone" was cancelled: it is the same live page. */
  windowRestored(role: AppRole): void;
  /** This instance's discovery file once the endpoint listens (null: no endpoint). */
  readonly discoveryFile: Promise<string | null>;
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

const refusalText: MethodRefusalText = (method, effect) =>
  `refused from the API by the method policy (decision 0021 G): ${method} has effect ${effect} (${RENDER_RIFF_API_IDENTITY.env.refuse})`;

/** The router with every handler of main and the line to the windows. Opens nothing. */
function createRouting(
  deps: ExternalApiDeps,
  core: CoreHandlerDeps,
): Omit<ExternalApi, 'discoveryFile'> {
  const bridge = createWindowBridge<AppRole>({
    gone: { editor: 'noEditor', output: 'noOutput' } satisfies Record<AppRole, ApiErrorCode>,
    send: (role, call) => {
      const w = deps.live(role);
      if (!w || w.webContents.isDestroyed()) return false;
      w.webContents.send(CHANNELS.apiCall, call);
      return true;
    },
  });
  const router: ApiRouter = createApiRouter<AppRole, ApiMethodEffect>({
    methods: API_METHODS,
    policy: apiMethodPolicyFromEnv(RENDER_RIFF_API_IDENTITY, process.env, API_METHOD_EFFECTS), // F5-8 (0021 G)
    refusalText,
    callWindow: (role, method, params, timeoutMs) =>
      callWindowBridge(bridge, role, method, params, timeoutMs),
  });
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
  return {
    router,
    windowGone: (role) => goneWindowBridge(bridge, role),
    windowRestored: (role) => readyWindowBridge(bridge, role),
  };
}

/** Let other processes in: the socket and this instance's discovery file, until the app quits. */
function openEndpoint(
  router: ApiRouter,
  deps: ExternalApiDeps,
  core: CoreHandlerDeps,
): Promise<string | null> {
  const opened = openApiEndpoint({
    identity: RENDER_RIFF_API_IDENTITY,
    hello: () => helloResult(router, core),
    dispatch: withApiCallLog(router, (method, params) => routeApiCall(router, method, params)),
    audit: createApiCallLog(router),
    describe: () => ({
      projectRoot: deps.projectRoot(),
      worktreeRoot: app.isPackaged ? null : findWorktreeRoot(app.getAppPath()),
      appVersion: core.appVersion,
      apiVersion: API_VERSION,
      mode: core.mode,
    }),
    log: deps.log,
  });
  const atExit = () => closeOpenedEndpointSync(opened);
  process.on('exit', atExit);
  app.on(
    'will-quit',
    () => void closeOpenedEndpoint(opened).then(() => process.off('exit', atExit)),
  );
  return opened.opened;
}

/**
 * Set up the API. The router always exists, so main can call its methods in-process
 * (`routeApiCall`); the endpoint opens only when enabled (`apiEndpointEnabled`). Off: nothing listens, no
 * discovery file.
 */
export function setupExternalApi(deps: ExternalApiDeps): ExternalApi {
  const core: CoreHandlerDeps = {
    appVersion: app.getVersion(),
    mode: apiMode(app.isPackaged),
    projectRoot: deps.projectRoot,
  };
  const api = createRouting(deps, core);
  const on = apiEndpointEnabled(
    RENDER_RIFF_API_IDENTITY,
    process.env,
    process.argv,
    app.isPackaged,
  );
  return {
    ...api,
    discoveryFile: on ? openEndpoint(api.router, deps, core) : Promise.resolve(null),
  };
}
