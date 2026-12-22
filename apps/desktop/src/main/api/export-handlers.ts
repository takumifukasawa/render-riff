/**
 * Main's handlers of `export.check` / `export.run` (F6-8): ask the editor window what only the
 * windows know (internal `export.gather`), then run the export (main/export/write.ts) on the
 * project folder. `dir` follows the folder rules of the writer (0021 D: the same as the menu's).
 * Plain Node, no Electron.
 */
import { EXPORT_GATHER_TIMEOUT_MS, EXPORT_INTERNAL } from '../../shared/api/methods-export';
import { createApiError } from '../../shared/api/protocol';
import {
  isExportWindowInfo,
  type ExportReport,
  type ExportWindowInfo,
} from '../../shared/export/report';
import { registerMainApiHandler, type ApiRouter } from './router';

export type ExportHandlerDeps = {
  /** The report; with `dir` the folder is written when nothing stops it. */
  run: (info: ExportWindowInfo, dir: string | null) => Promise<ExportReport>;
};

export function registerExportHandlers(r: ApiRouter, deps: ExportHandlerDeps): void {
  // open: the editor opens the Stage 3 view itself and waits for its compiles (F6-11); only
  // `export.run` does (`export.check` changes nothing in the app and reports "will open")
  const gather = async (open: boolean): Promise<ExportWindowInfo> => {
    const info = await r.callWindow(
      'editor',
      EXPORT_INTERNAL.gather,
      { open },
      EXPORT_GATHER_TIMEOUT_MS,
    );
    if (!isExportWindowInfo(info))
      throw createApiError('internal', 'the editor answered no usable export information');
    return info;
  };
  const run = async (dir: string | null): Promise<ExportReport> => {
    try {
      const info = await gather(dir !== null);
      return await deps.run(info, dir);
    } catch (e) {
      if (e instanceof Error && 'apiError' in e) throw e;
      throw createApiError('internal', e instanceof Error ? e.message : String(e));
    } finally {
      if (dir !== null)
        await r
          .callWindow('editor', EXPORT_INTERNAL.release, {}, EXPORT_GATHER_TIMEOUT_MS)
          .catch(() => undefined);
    }
  };
  registerMainApiHandler(r, 'export.check', () => run(null));
  registerMainApiHandler(r, 'export.run', (params) => {
    const dir = (params as { dir?: unknown } | null)?.dir;
    if (typeof dir !== 'string' || dir === '')
      throw createApiError('invalid', 'dir must be an absolute folder path', { path: ['dir'] });
    return run(dir);
  });
}
