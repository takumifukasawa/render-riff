/**
 * Main's handlers of `export.check` / `export.run` (F6-8): ask the editor window what only the
 * windows know (internal `export.gather`), then run the export (main/export/write.ts) on the
 * project folder. `dir` follows the folder rules of the writer (0021 D: the same as the menu's,
 * including the picker's real-path check, which the host runs for every folder).
 * Plain Node, no Electron.
 */
import { EXPORT_GATHER_TIMEOUT_MS, EXPORT_INTERNAL } from '../../shared/api/methods-export';
import { createApiError } from '../../shared/api/protocol';
import {
  isExportWindowInfo,
  type ExportReport,
  type ExportWindowInfo,
} from '../../shared/export/report';
import type { ExportShaders } from '../../shared/export/shader-table';
import type { ApiRouter } from './app-router';
import { registerMainApiHandler } from 'app-mcp-bridge/host';

export type ExportHandlerDeps = {
  /**
   * The report; with `dir` the folder is written when nothing stops it. `shadersNow` asks the
   * editor for the output's shader table again right before the write (F6-R2).
   */
  run: (
    info: ExportWindowInfo,
    dir: string | null,
    opts?: { shadersNow?: () => Promise<ExportShaders> },
  ) => Promise<ExportReport>;
};

export function registerExportHandlers(r: ApiRouter, deps: ExportHandlerDeps): void {
  // open: the editor opens the Stage 3 view itself and waits for its compiles (F6-11); only
  // `export.run` does (`export.check` changes nothing in the app and reports "will open")
  // each run holds the Stage 3 view under its own lease: a run that fails or never opened it
  // cannot close it under another run (F6-R2)
  let leases = 0;
  const gather = async (open: boolean, lease?: string): Promise<ExportWindowInfo> => {
    const info = await r.callWindow(
      'editor',
      EXPORT_INTERNAL.gather,
      lease === undefined ? { open } : { open, lease },
      EXPORT_GATHER_TIMEOUT_MS,
    );
    if (!isExportWindowInfo(info))
      throw createApiError('internal', 'the editor answered no usable export information');
    return info;
  };
  const run = async (dir: string | null): Promise<ExportReport> => {
    const lease = dir === null ? undefined : `api-${++leases}`;
    try {
      const info = await gather(dir !== null, lease);
      if (dir === null) return await deps.run(info, null);
      return await deps.run(info, dir, { shadersNow: async () => (await gather(false)).shaders });
    } catch (e) {
      if (e instanceof Error && 'apiError' in e) throw e;
      throw createApiError('internal', e instanceof Error ? e.message : String(e));
    } finally {
      if (lease !== undefined)
        await r
          .callWindow('editor', EXPORT_INTERNAL.release, { lease }, EXPORT_GATHER_TIMEOUT_MS)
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
