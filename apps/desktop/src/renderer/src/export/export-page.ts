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
import type { ExportWindowInfo } from '../../../shared/export/report';

export const gatherPageExportInfo = (): Promise<ExportWindowInfo> =>
  gatherExportInfo({
    sceneName: () => getEditorScene()?.loaded.name ?? null,
    flush: async () => {
      const scene = await flushEditorScene();
      return (await flushEditorTimelines()) && scene;
    },
    shaders: () => getEngineClient().request('export.shaders', {}),
    settings: () => getEngineClient().request('export.settings', {}),
  });

export const pageExportDeps = (): ExportCommandDeps => ({
  pickFolder: (start, places, confirm) =>
    requestFolder(pageProjectDialogs, { kind: 'export', start, places, confirm }),
  gather: gatherPageExportInfo,
  api: () => window.api?.exportWeb,
  log: (level, message) => appendConsoleLog(getConsoleLog(), { level, source: 'file', message }),
});
