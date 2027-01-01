/**
 * SB02 (decision 0022 E): the project scripts loader, the parts main, the preload and the output
 * window share. Main serves the project's `scripts/**` over the privileged `rr-script:` scheme
 * (types stripped, specifiers rewritten); the output window `import()`s them. Plain data +
 * functions (docs/architecture.md "Project scripts loader").
 *
 * URLs:
 *   rr-script://g<gen>/scripts/<path>.ts   a project script of generation `gen` (the host: relative
 *                                          imports inherit it, so a new generation re-evaluates the
 *                                          whole script graph)
 *   rr-script://api/<module>.js            a shim re-exporting the output window's API object
 *                                          (`globalThis.__rrScriptApi[<module>]`), one instance
 *                                          for the page's life
 */

export const SCRIPT_SCHEME = 'rr-script';

/**
 * The output window's API object global: `{ [module name]: { [export]: value } }`. Not a
 * `window.__renderRiff…` name: those are test hooks (build-flags.ts) and this one ships.
 */
export const SCRIPT_API_GLOBAL = '__rrScriptApi';

/** The project folder the scripts live in (relative to the project root). */
export const SCRIPTS_DIR = 'scripts';

/**
 * RB01: a path "Open in editor" can open: a `.ts` script under `scripts/` (not the folder itself,
 * which folder-level diagnostics name, nor a file that is not loaded).
 */
export function isOpenableScript(file: string): boolean {
  return file.startsWith(`${SCRIPTS_DIR}/`) && file.endsWith('.ts') && !file.endsWith('.d.ts');
}

/** `rr-script://g<gen>/<path>` (`path` is project-relative: `scripts/a/b.ts`). */
export function scriptUrl(gen: number, path: string): string {
  return `${SCRIPT_SCHEME}://g${gen}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** The shim URL a `render-riff` / `render-riff/x` / `@someone/foo` specifier is rewritten to. */
export function apiModuleUrl(name: string): string {
  return `${SCRIPT_SCHEME}://api/${encodeURIComponent(name)}.js`;
}

/**
 * One specifier rewrite of a served file: on 1-based `line`, the specifier that began at 1-based
 * `col` (source columns) went from `oldLen` to `newLen` characters. Only columns AFTER it on that
 * line moved; lines never move (`stripTypeScriptTypes` keeps positions).
 */
export type ScriptEdit = { line: number; col: number; oldLen: number; newLen: number };

/** A served file's edits, by project-relative path (`scripts/a.ts`). */
export type ScriptEdits = Record<string, readonly ScriptEdit[]>;

/** A reported (served) column on `line` back to the source column. */
export function sourceColumn(edits: readonly ScriptEdit[], line: number, col: number): number {
  let shift = 0;
  const onLine = edits.filter((e) => e.line === line).sort((a, b) => a.col - b.col);
  for (const e of onLine) {
    const start = e.col + shift; // where the edit begins in the served text
    if (col < start) break;
    if (col < start + e.newLen) return e.col; // inside the rewritten specifier
    shift += e.newLen - e.oldLen;
  }
  return col - shift;
}

/** A place in a project script (1-based line / col; null = unknown). */
export type ScriptPlace = { file: string; line: number | null; col: number | null };

/** Also as the browser dev version serves them: `http://127.0.0.1:5190/rr-script//g3/scripts/...`. */
const FRAME_RE = new RegExp(
  `(?:https?://[^\\s/]+/)?${SCRIPT_SCHEME}:?//g(\\d+)/(scripts/[^\\s:)]+):(\\d+):(\\d+)`,
  'g',
);

const decodePath = (p: string): string => {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
};

/**
 * The stack's frames in project scripts, mapped back to source positions: `rr-script://g3/
 * scripts/a.ts:12:9` -> `{file: 'scripts/a.ts', line: 12, col: <col minus the edits before it>}`.
 * `editsOf(gen)` = the edits of that generation (null = unknown: columns as reported).
 */
export function scriptFrames(
  stack: string,
  editsOf: (gen: number) => ScriptEdits | null,
): (ScriptPlace & { line: number; col: number })[] {
  const out: (ScriptPlace & { line: number; col: number })[] = [];
  for (const m of stack.matchAll(FRAME_RE)) {
    const file = decodePath(m[2]!);
    const line = Number(m[3]);
    const edits = editsOf(Number(m[1]))?.[file] ?? [];
    out.push({ file, line, col: sourceColumn(edits, line, Number(m[4])) });
  }
  return out;
}

/** The stack with every project-script frame written as `scripts/a.ts:L:C` (source columns). */
export function mapScriptStack(
  stack: string,
  editsOf: (gen: number) => ScriptEdits | null,
): string {
  return stack.replace(FRAME_RE, (_all, gen: string, path: string, line: string, col: string) => {
    const file = decodePath(path);
    const edits = editsOf(Number(gen))?.[file] ?? [];
    return `${file}:${line}:${sourceColumn(edits, Number(line), Number(col))}`;
  });
}

/** A load problem of a project script (Console + `diagnostics.get` stage `Script`). */
export type ScriptDiagnostic = ScriptPlace & { message: string };

/**
 * What a load error module attaches to the error it throws (`rrScript`): main found the problem
 * (strip / syntax / import) while serving the file, so the place is exact.
 */
export function scriptDiagnosticOf(e: unknown): ScriptDiagnostic | null {
  const d = (e as { rrScript?: unknown } | null)?.rrScript as Partial<ScriptDiagnostic> | undefined;
  if (!d || typeof d.file !== 'string' || typeof d.message !== 'string') return null;
  return {
    file: d.file,
    line: typeof d.line === 'number' ? d.line : null,
    col: typeof d.col === 'number' ? d.col : null,
    message: d.message,
  };
}

/**
 * The modules a script may import (`scripts:begin`): the active ones with their export names
 * (the output window's API object: what the shims re-export), and the registered but inactive
 * ones (a clear "disabled" diagnostic instead of "unknown").
 */
export type ScriptModulesInfo = {
  active: Record<string, readonly string[]>;
  inactive: readonly string[];
};

/** `scripts:begin`'s answer: a new generation, its files and what main found serving them. */
export type ScriptsBegin = {
  gen: number;
  /** Project-relative `scripts/**\/*.ts` (no `.d.ts`), sorted. */
  files: string[];
  edits: ScriptEdits;
  /** Strip / syntax / import problems (the files answer with a module that throws them). */
  diagnostics: ScriptDiagnostic[];
  /** SB04: info lines for the editor's Console (e.g. the `.gitignore` hint), each sent once. */
  notes?: string[];
};

/** Valid JS identifier (an export name a shim can re-export with `export const { a } = m`). */
export function isExportName(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED.has(name);
}

const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static implements interface package private ' +
    'protected public await'
  ).split(' '),
);
