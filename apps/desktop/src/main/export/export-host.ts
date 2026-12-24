/**
 * F6-8: the export in the running app. `createExportHost` binds the writer (write.ts) to the open
 * project, the app data folder, the player's build and the Node file system; `registerExportIpc`
 * answers the editor's File > Export Web Player... / command `export.webPlayer`.
 *
 * The folder is chosen in the editor's own folder browser, not an OS dialog (UI04, decision 0017;
 * scripts/check-native-controls.mjs allows none in main): `export:choose` says where the browser
 * starts, `export:choose-confirm` checks the picked folder (export-target.ts) and records it,
 * `export:run` writes into the recorded folder. A page never names a path to write to (RV01).
 * An e2e build may set `globalThis.__renderRiffExportDialog` (a folder, or null = cancel) instead
 * of driving the browser.
 *
 * The player's build ships inside the app (electron-builder `extraResources`: `player/`), built
 * before packaging (scripts/package-dir.sh): the packaged app has no Vite and no sources, so it
 * cannot build it at export time. Unpackaged, it is `apps/player/dist` (`npm run build -w
 * @render-riff/player`; `RENDER_RIFF_PLAYER_DIR` overrides it); a missing build is a problem line
 * of the report.
 */
import { dirname, join } from 'node:path';
import { app, ipcMain } from 'electron';
import { CHANNELS } from '../../shared/channels';
import {
  isExportShaders,
  isExportWindowInfo,
  type ExportReport,
  type ExportRunAnswer,
  type ExportWindowInfo,
} from '../../shared/export/report';
import type { ExportShaders } from '../../shared/export/shader-table';
import type { ChooseStart } from '../../shared/folder-browse';
import type { FunctionFiles } from '../../shared/function-files';
import { checkOpenTarget, defaultPlaces } from '../folder-browse';
import { guardedHandle } from '../ipc-guard';
import { readProjectFunctionFiles } from '../project-function-files';
import { mainSceneRegistry } from '../scene-registry';
import { lastScriptModulesInfo } from '../scripts-ipc';
import { checkExportTarget } from './export-target';
import { nodeExportFs } from './node-fs';
import { exportWebPlayer } from './write';

export const PLAYER_DIR_ENV = 'RENDER_RIFF_PLAYER_DIR';
export const PACKAGED_PLAYER_DIR = 'player';

/** Where the player's build is (see the header). */
export function playerBuildDir(opts: {
  packaged: boolean;
  appPath: string;
  resourcesPath: string;
  env: Record<string, string | undefined>;
}): string {
  if (opts.packaged) return join(opts.resourcesPath, PACKAGED_PLAYER_DIR);
  const o = opts.env[PLAYER_DIR_ENV];
  if (o !== undefined && o !== '') return o;
  return join(opts.appPath, '..', 'player', 'dist');
}

export type ExportRunOptions = {
  /** The output's shader table now (asked right before the write; ExportDeps.shadersNow). */
  shadersNow?: () => Promise<ExportShaders>;
  /** Report for `dir` without writing (the menu's confirm step). */
  dryRun?: boolean;
};

export type ExportHost = {
  run: (
    info: ExportWindowInfo,
    dir: string | null,
    opts?: ExportRunOptions,
  ) => Promise<ExportReport>;
};

/** What the host binds (defaults: the running app); tests inject. */
export type ExportHostDeps = {
  write: typeof exportWebPlayer;
  userDataDir: () => string;
  playerDir: () => string;
  functionFiles: (projectDir: string) => Promise<FunctionFiles>;
  /** MS1: whether the user declined the open project's scripts (scripts-ipc.ts `denied`). */
  scriptsDenied: () => Promise<boolean>;
};

const appHostDeps = (): ExportHostDeps => ({
  write: exportWebPlayer,
  userDataDir: () => app.getPath('userData'),
  playerDir: () =>
    playerBuildDir({
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      env: process.env,
    }),
  functionFiles: readProjectFunctionFiles,
  scriptsDenied: async () => false,
});

export function createExportHost(
  projectRoot: () => string,
  over: Partial<ExportHostDeps> = {},
): ExportHost {
  const h = { ...appHostDeps(), ...over };
  let chain: Promise<unknown> = Promise.resolve();
  return {
    // one export at a time (two writes into one folder must not interleave). The project and its
    // function files are taken now, with the information the windows just gathered; a project
    // switched while this run waited in the chain stops it (F6-R2).
    run: (info, dir, opts = {}) => {
      const projectDir = projectRoot();
      const functionFiles = h.functionFiles(projectDir);
      functionFiles.catch(() => {}); // read below; an early failure is not unhandled
      const run = async (): Promise<ExportReport> => {
        if (projectRoot() !== projectDir)
          throw new Error('the project was switched while the export waited; export again');
        const userDataDir = h.userDataDir();
        return h.write(
          {
            fs: nodeExportFs,
            projectDir,
            userDataDir,
            playerDir: h.playerDir(),
            registry: mainSceneRegistry,
            functionFiles: () => functionFiles,
            modules: lastScriptModulesInfo,
            scriptsDenied: h.scriptsDenied,
            // the picker's check for every folder, the API's too (real path, name, links)
            checkDir: (d) => checkExportTarget(d, { projectDir, userDataDir }),
            ...(opts.shadersNow ? { shadersNow: opts.shadersNow } : {}),
            ...(opts.dryRun ? { dryRun: true } : {}),
          },
          info,
          dir,
        );
      };
      const next = chain.then(run, run);
      chain = next.catch(() => {});
      return next;
    },
  };
}

/** e2e builds only (RENDER_RIFF_E2E, unpackaged): the folder a test answers with (null = cancel). */
export function exportDialogHook(opts: {
  packaged: boolean;
  env: Record<string, string | undefined>;
  hook: unknown;
}): { path: string | null } | null {
  if (opts.packaged || opts.env['RENDER_RIFF_E2E'] !== '1') return null;
  return typeof opts.hook === 'string' || opts.hook === null ? { path: opts.hook } : null;
}

/**
 * `askShaders` (MD1): the output's shader table now, from the editor page. A writing `export:run`
 * asks right before the write, like the API's `export.run`: a table that moved since the editor
 * gathered stops the export.
 */
export function registerExportIpc(
  host: ExportHost,
  projectRoot: () => string,
  askShaders: () => Promise<unknown>,
): void {
  const editor = ['editor'] as const;
  /** The folder this flow's browser confirmed (what `export:run` writes to; used once). */
  let chosen: string | null = null;
  let lastParent: string | null = null;
  const shadersNow = async (): Promise<ExportShaders> => {
    const t = await askShaders();
    if (!isExportShaders(t)) throw new Error('the editor answered no usable shader table');
    return t;
  };
  const ctx = () => ({ projectDir: projectRoot(), userDataDir: app.getPath('userData') });
  guardedHandle(
    ipcMain,
    CHANNELS.exportChoose,
    async (): Promise<ChooseStart> => {
      chosen = null;
      const hook = exportDialogHook({
        packaged: app.isPackaged,
        env: process.env,
        hook: (globalThis as { __renderRiffExportDialog?: unknown }).__renderRiffExportDialog,
      });
      if (hook) {
        if (hook.path !== null) {
          const r = await checkExportTarget(hook.path, ctx());
          if (!r.ok) throw new Error(r.reason);
          chosen = r.path;
        }
        return { mode: 'hook', path: chosen };
      }
      const places = await defaultPlaces();
      if (lastParent && (await checkOpenTarget(lastParent)).ok)
        return { mode: 'picker', start: lastParent, places };
      return { mode: 'picker', start: places[0]!.path, places };
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.exportChooseConfirm,
    async (_e, path: unknown) => {
      const r = await checkExportTarget(path, ctx());
      if (r.ok) {
        chosen = r.path;
        lastParent = dirname(r.path);
      }
      return r;
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.exportRun,
    async (_e, info: unknown, opts: unknown): Promise<ExportRunAnswer> => {
      if (!isExportWindowInfo(info)) throw new Error('invalid export information');
      // spec-4: `{write: false}` reports for the chosen folder and keeps it for the write
      const write = !(
        typeof opts === 'object' &&
        opts !== null &&
        'write' in opts &&
        opts.write === false
      );
      const dir = chosen;
      if (write) chosen = null;
      if (dir === null) return { status: 'cancelled' };
      const report = await host.run(info, dir, write ? { shadersNow } : { dryRun: true });
      return { status: 'done', report };
    },
    editor,
  );
}
