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

/** `open`: open the Stage 3 view when closed and wait for its compiles (call `releasePageExportView` after). */
export const gatherPageExportInfo = (open = true): Promise<ExportWindowInfo> =>
  gatherExportInfo({
    acquire: open ? exportView.acquire : undefined,
    sceneName: () => getEditorScene()?.loaded.name ?? null,
    flush: async () => {
      const scene = await flushEditorScene();
      return (await flushEditorTimelines()) && scene;
    },
    shaders: () => getEngineClient().request('export.shaders', {}),
    settings: () => getEngineClient().request('export.settings', {}),
  });

export const releasePageExportView = (): Promise<void> => exportView.release();

export const pageExportDeps = (): ExportCommandDeps => ({
  pickFolder: (start, places, confirm) =>
    requestFolder(pageProjectDialogs, { kind: 'export', start, places, confirm }),
  gather: () => gatherPageExportInfo(true),
  release: releasePageExportView,
  api: () => window.api?.exportWeb,
  log: (level, message) => appendConsoleLog(getConsoleLog(), { level, source: 'file', message }),
});
