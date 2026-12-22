/**
 * EDITOR window: the page's real parts behind the export command and `export.gather`
 * (export-commands.ts): the folder browser, the editor scene, its autosave, the engine client
 * and the Console.
 */
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEngineClient } from '../host/engine-client';
import { pageProjectDialogs, requestFolder } from '../projects/project-dialogs';
import { flushEditorScene, getEditorScene } from '../scene/scene-boot';
import { flushEditorTimelines } from '../timeline/docs-boot';
import { gatherExportInfo, type ExportCommandDeps } from './export-commands';
import { pageExportConfirm, requestExportConfirm } from './export-confirm';
import { createExportView } from './export-view';
import type { ExportWindowInfo } from '../../../shared/export/report';

const exportView = createExportView({
  settings: () => getEngineClient().request('export.settings', {}),
  tableSize: async () =>
    Object.keys((await getEngineClient().request('export.shaders', {})).table).length,
  setOpen: (open) => getEngineClient().send({ type: 'stage3.setOpen', open }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  log: (level, message) => appendConsoleLog(getConsoleLog(), { level, source: 'file', message }),
});

/**
 * `lease`: hold the Stage 3 view under it, opening it when closed and waiting for its compiles
 * (call `releasePageExportView(lease)` after); none = gather as it is.
 */
export const gatherPageExportInfo = (lease?: string): Promise<ExportWindowInfo> =>
  gatherExportInfo({
    acquire: lease === undefined ? undefined : () => exportView.acquire(lease),
    sceneName: () => getEditorScene()?.loaded.name ?? null,
    flush: async () => {
      const scene = await flushEditorScene();
      return (await flushEditorTimelines()) && scene;
    },
    shaders: () => getEngineClient().request('export.shaders', {}),
    settings: () => getEngineClient().request('export.settings', {}),
  });

export const releasePageExportView = (lease: string): Promise<void> => exportView.release(lease);

export const pageExportDeps = (): ExportCommandDeps => ({
  pickFolder: (start, places, confirm) =>
    requestFolder(pageProjectDialogs, { kind: 'export', start, places, confirm }),
  gather: (lease) => gatherPageExportInfo(lease),
  release: releasePageExportView,
  confirm: (report) => requestExportConfirm(pageExportConfirm, report),
  api: () => window.api?.exportWeb,
  log: (level, message) => appendConsoleLog(getConsoleLog(), { level, source: 'file', message }),
});
