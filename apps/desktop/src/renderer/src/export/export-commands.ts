/**
 * EDITOR window: the web player export (F6-8, plan f6-export). The command `export.webPlayer`
 * (File > Export Web Player..., the palette) asks for the folder in the editor's own folder
 * browser (UI04: no OS dialog; main checks and records the folder), gathers what only the windows
 * know, shows main's report for that folder in a confirm step (F6-R2: problems, fit lines, warnings
 * before anything is written), and on Export gathers again and main writes the folder (asking for the
 * shader table once more right before: one that moved stops the export, MD1); the report goes to the Console (source `file`). The external API's `export.check` / `export.run` are
 * answered by main, which calls this window's internal `export.gather` for the same information.
 *
 * Gathering first flushes the scene and timeline autosave (the export reads the files), then asks
 * the output for its shader table and settings (engine requests `export.shaders`,
 * `export.settings`).
 */
import { createApiError } from '../../../shared/api/protocol';
import { EXPORT_MENU_COMMAND } from '../../../shared/project-switch';
import type {
  ExportReport,
  ExportSettings,
  ExportRunAnswer,
  ExportWindowInfo,
} from '../../../shared/export/report';
import { exportReportLines } from '../../../shared/export/report';
import type { ExportShaders } from '../../../shared/export/shader-table';
import type { FolderPlace } from '../../../shared/folder-browse';
import type { ExportWebApi } from '../../../shared/preload-api';
import { registerCommands, type CommandRegistry } from '../commands/registry';

export type ExportGatherDeps = {
  /** The open scene's name (null: no scene yet). */
  sceneName: () => string | null;
  /** Writes the scene and the timelines to disk; false = a write failed. */
  flush: () => Promise<boolean>;
  shaders: () => Promise<ExportShaders>;
  settings: () => Promise<ExportSettings>;
  /** Opens the Stage 3 view and waits for its compiles (F6-11); omitted = gather as it is. */
  acquire?: () => Promise<void>;
};

export async function gatherExportInfo(d: ExportGatherDeps): Promise<ExportWindowInfo> {
  const scene = d.sceneName();
  if (scene === null) throw new Error('no scene is open yet');
  if (!(await d.flush()))
    throw new Error('the scene or a timeline could not be saved; the export reads the files');
  await d.acquire?.();
  const [shaders, settings] = await Promise.all([d.shaders(), d.settings()]);
  return { scene, shaders, settings };
}

export type ExportCommandDeps = {
  /** The in-app folder browser: the confirmed folder, or null when cancelled. */
  pickFolder: (
    start: string,
    places: readonly FolderPlace[],
    confirm: ExportWebApi['confirmChoice'],
  ) => Promise<string | null>;
  /** Gathers; holds the Stage 3 view under `lease`, opening it when closed (F6-11), see `release`. */
  gather: (lease: string) => Promise<ExportWindowInfo>;
  /** Gives `lease` back (the view closes when this code opened it and no lease is left). */
  release: (lease: string) => Promise<void>;
  /** The output's shader table now (main asks right before it writes; MD1). */
  shadersNow: () => Promise<ExportShaders>;
  /** The confirm step: shows the check report; true = write (export-confirm.ts). */
  confirm: (report: ExportReport) => Promise<boolean>;
  api: () => ExportWebApi | undefined;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
};

let runs = 0;

/** One run of `export.webPlayer`; the answer is also the command's result (`commands.run`). */
export async function runExportCommand(d: ExportCommandDeps): Promise<ExportRunAnswer | null> {
  const api = d.api();
  if (!api) return null;
  const lease = `menu-${++runs}`;
  let held = false;
  let answer: ExportRunAnswer;
  try {
    const start = await api.choose();
    const dir =
      start.mode === 'hook'
        ? start.path
        : await d.pickFolder(start.start, start.places, (path) => api.confirmChoice(path));
    if (dir === null) return { status: 'cancelled' };
    held = true;
    const checked = await api.run(await d.gather(lease), { write: false });
    if (checked.status !== 'done') return checked;
    const go = await d.confirm(checked.report);
    if (!go) {
      if (checked.report.ok) return { status: 'cancelled' };
      answer = checked;
    } else {
      // gathered again: the project may have changed while the dialog was open
      const info = await d.gather(lease);
      const stop = api.onShadersNow(() => d.shadersNow());
      try {
        answer = await api.run(info);
      } finally {
        stop();
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    d.log('error', `Web player export failed: ${message}`);
    throw e;
  } finally {
    if (held) await d.release(lease).catch(() => undefined);
  }
  if (answer.status === 'done')
    for (const l of exportReportLines(answer.report)) d.log(l.level, l.message);
  return answer;
}

/** Registers `export.webPlayer` (the File menu runs it through `menu.onProject`). Returns stop. */
export function registerExportCommands(reg: CommandRegistry, d: ExportCommandDeps): () => void {
  let running: Promise<ExportRunAnswer | null> | null = null;
  return registerCommands(reg, [
    {
      id: EXPORT_MENU_COMMAND,
      title: 'Export Web Player...',
      // one at a time: a second click while the folder browser is open joins the first
      run: (_args, source) => {
        // the folder browser is the user's: the API names the folder itself (export.run {dir})
        if (source === 'api')
          throw createApiError(
            'disabled',
            'export.webPlayer asks for the folder in the editor window; from the API call export.run {dir} (export.check for the report only)',
          );
        return (running ??= runExportCommand(d).finally(() => {
          running = null;
        }));
      },
      effects: ['dialog'],
    },
  ]);
}
