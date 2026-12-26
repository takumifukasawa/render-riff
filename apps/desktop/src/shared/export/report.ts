/**
 * F6-8 (plan f6-export): what the windows tell main for an export, and the report main answers
 * (`export.check` / `export.run`, the File menu). Plain data; shaped for the external API.
 *
 * The windows' part (`ExportWindowInfo`): the open scene's name (the editor), the shader table
 * and its problems (`export.shaders`, F6-3) and the output's settings (`export.settings`: the
 * render resolution, every fixed function's default path and body, the built-in effect files).
 * Main reads everything else from the project folder.
 */
import type { ExportProblem } from './manifest';
import type { ExportShaders } from './shader-table';

/** The output's answer to the engine request `export.settings`. */
export type ExportSettings = {
  /** `render.resolution` now (a preset name). */
  resolution: string;
  /**
   * The Stage 3 view is open in the output. Its effect and field shaders are compiled when it
   * opens (plan f6-export, F6-0 (3)) and the player always draws it, so an export without it
   * would lack them.
   */
  stage3: boolean;
  /** Compiles the output sent that have not answered yet (the table is incomplete meanwhile). */
  compiling: number;
  /** The fixed functions: id, default path (`<sketch>/<file>`) and default body ('' = none). */
  functions: { id: string; path: string; defaultText: string }[];
  /** F6-12: GPU limits the scene needs (`exportLimitsOf`); absent = none beyond the defaults. */
  limits?: Record<string, number>;
  /** The effect files the app ships (`vfx/<id>.vfx.json` and the shipped text). */
  effects: { id: string; path: string; text: string }[];
};

export type ExportWindowInfo = { scene: string; shaders: ExportShaders; settings: ExportSettings };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isList = (v: unknown, keys: readonly string[]): boolean =>
  Array.isArray(v) && v.every((x) => isObj(x) && keys.every((k) => typeof x[k] === 'string'));

/** Shape check of a shader table a window sent. */
export const isExportShaders = (v: unknown): v is ExportShaders =>
  isObj(v) &&
  isObj(v['table']) &&
  Object.values(v['table']).every((e) => isObj(e) && typeof e['text'] === 'string') &&
  Array.isArray(v['problems']) &&
  v['problems'].every((p) => isObj(p) && typeof p['message'] === 'string');

/** Shape check of what a window sent (main never trusts the page's payload). */
export function isExportWindowInfo(v: unknown): v is ExportWindowInfo {
  if (!isObj(v) || typeof v['scene'] !== 'string') return false;
  if (!isExportShaders(v['shaders'])) return false;
  const st = v['settings'];
  return (
    isObj(st) &&
    typeof st['resolution'] === 'string' &&
    typeof st['stage3'] === 'boolean' &&
    typeof st['compiling'] === 'number' &&
    (st['limits'] === undefined ||
      (isObj(st['limits']) && Object.values(st['limits']).every((n) => typeof n === 'number'))) &&
    isList(st['functions'], ['id', 'path', 'defaultText']) &&
    isList(st['effects'], ['id', 'path', 'text'])
  );
}

/** One line of the report with where it is about. */
export type ExportReportLine = { element: string; message: string };

export type ExportReport = {
  /** Nothing stops the export (warnings do not). After `export.run`: the folder was written. */
  ok: boolean;
  profile: string;
  scene: string;
  /** What stops the export. */
  problems: {
    /** The scene / a timeline file cannot be read or is not valid. */
    scene: string[];
    /** Files the scene references that the project lacks, or that cannot be read. */
    missing: ExportProblem[];
    /** Files and values that must not leave the project (secrets, absolute paths). */
    refused: ExportProblem[];
    /** A failed compile, or a function whose file differs from what the output runs. */
    shaders: ExportReportLine[];
    /** Scripts that cannot run in a browser as they are (`<file>:<line>`). */
    scripts: ExportReportLine[];
    /** The player's build is not in the app, or its files collide with the project's. */
    player: string[];
    /** Why the folder cannot be written (`export.run` only; null = fine or not asked). */
    folder: string | null;
  };
  /** What the target lacks for the scene (`sceneFit`): exported anyway. */
  fit: { element: string; degrade: string; message: string }[];
  /** Sizes, formats and what becomes public: exported anyway. */
  warnings: string[];
  notes: string[];
  size: {
    files: number;
    bytes: number;
    playerBytes: number;
    audioBytes: number;
    /** M4X: the images of the materials. */
    textureBytes: number;
    dataBytes: number;
  };
  /** `export.run` only: where the folder is and how many files it holds (null = not written). */
  written: { dir: string; files: number } | null;
};

/** The command / menu answer: the report, or cancelled (no folder was chosen). */
export type ExportRunAnswer = { status: 'done'; report: ExportReport } | { status: 'cancelled' };

/** The report as Console lines (first line = the outcome). */
export function exportReportLines(
  r: ExportReport,
): { level: 'info' | 'warn' | 'error'; message: string }[] {
  const out: { level: 'info' | 'warn' | 'error'; message: string }[] = [];
  const p = r.problems;
  const stops: string[] = [
    ...p.scene,
    ...p.missing.map((m) => `${m.element}: ${m.path}: ${m.message}`),
    ...p.refused.map((m) => `${m.element}: ${m.path}: ${m.message}`),
    ...p.shaders.map((m) => `${m.element}: ${m.message}`),
    ...p.scripts.map((m) => `${m.element}: ${m.message}`),
    ...p.player,
    ...(p.folder === null ? [] : [p.folder]),
  ];
  const mb = (r.size.bytes / (1024 * 1024)).toFixed(1);
  if (r.written)
    out.push({
      level: 'info',
      message: `Exported scene "${r.scene}" for the web player: ${r.written.files} files, ${mb} MB -> ${r.written.dir}. Serve the folder over http(s).`,
    });
  else if (stops.length > 0)
    out.push({
      level: 'error',
      message: `Web player export of scene "${r.scene}" stopped: ${stops.length} problem(s).`,
    });
  else
    out.push({
      level: 'info',
      message: `Web player export check of scene "${r.scene}": can be exported (${r.size.files} files, ${mb} MB).`,
    });
  for (const s of stops) out.push({ level: 'error', message: `Export: ${s}` });
  for (const f of r.fit) out.push({ level: 'warn', message: `Export: ${f.message}` });
  for (const w of r.warnings) out.push({ level: 'warn', message: `Export: ${w}` });
  return out;
}
