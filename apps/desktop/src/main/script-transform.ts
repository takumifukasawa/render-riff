/**
 * SB02 (decision 0022 E): what main does to a project script before serving it. Pure apart from
 * `stripTypeScriptTypes` / es-module-lexer; the scheme handler is script-scheme.ts.
 *
 * 1. `stripTypeScriptTypes(src, { mode: 'strip' })`: types become spaces, so lines and columns are
 *    kept; non-erasable syntax (`enum`, `namespace`, parameter properties) and syntax errors throw
 *    with a position in the stack (`:<line>`, the snippet, a caret line).
 * 2. es-module-lexer finds every specifier (static, `export ... from`, `import()`) by position (no
 *    regex: a `from '...'` inside a string or comment is not touched).
 * 3. Rewrite: an app module (`render-riff`, `render-riff/x`, an active plugin's name) -> its shim
 *    URL; `./a` / `./a.js` -> `./a.ts` (one module instance per file). Anything else is a problem
 *    at the specifier's line / col: a missing file (with the importing file), a path leaving
 *    `scripts/`, a disabled or unknown module, an npm package, a non-literal `import()`.
 *
 * Only the characters of a specifier change, so only columns AFTER it on the same line move: the
 * edits (`ScriptEdit`) let the output window map stack columns back.
 */
import { init, parse } from 'es-module-lexer';
import { stripTypeScriptTypes } from 'node:module';
import { posix } from 'node:path';
import {
  apiModuleUrl,
  SCRIPTS_DIR,
  type ScriptDiagnostic,
  type ScriptEdit,
  type ScriptModulesInfo,
} from '../shared/scripts';

/** es-module-lexer's WASM must be compiled once before `parse` (await before transforming). */
export const lexerReady: Promise<void> = init;

export type TransformContext = {
  /** Every project-relative script path of this generation (`scripts/a.ts`). */
  files: ReadonlySet<string>;
  modules: ScriptModulesInfo;
  /**
   * Rewrite target. `app` (default) = the in-app scheme (`./a.ts`, `rr-script://api/<m>.js`).
   * `export` (F6-5) = what a static server can serve: relative imports end in `.js`, app modules
   * become the player's shim `<up>/rr/api/<module>.js` (relative to the importing file, the
   * module name's `/` kept as folders; F6-7 builds the shim).
   */
  target?: 'app' | 'export';
};

/** The shim path of app module `name` as seen from project-relative `file` (export target). */
export function exportShimPath(file: string, name: string): string {
  const rel = posix.relative(posix.dirname(file), `rr/api/${name}.js`);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

export type TransformResult = {
  /** The served text (an error module when `problems` is not empty). */
  code: string;
  edits: ScriptEdit[];
  problems: ScriptDiagnostic[];
};

export const ERASABLE_ONLY =
  'project scripts use erasable TypeScript only: no enum, namespace or parameter properties';

/** 1-based line / col of `offset` in `text` (UTF-16 columns, as V8 reports them). */
export function positionOf(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let start = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) {
    line++;
    start = i + 1;
  }
  return { line, col: offset - start + 1 };
}

/**
 * Where `stripTypeScriptTypes` failed: its stack begins with `<file>:<line>`, then source lines
 * (the snippet may begin ABOVE the error line and go on below it) and a caret line (`   ^^^`)
 * whose offset is the column. Line / col null when the stack has no such block.
 */
export function stripErrorPosition(e: unknown): {
  line: number | null;
  col: number | null;
  message: string;
  code: string;
} {
  const err = e as { stack?: string; message?: string; code?: string } | null;
  const block = ((err?.stack ?? '').split('\n\n')[0] ?? '').split('\n');
  const lineNo = /:(\d+)$/.exec(block[0] ?? '')?.[1];
  const caret = block.slice(1).find((l) => /^\s*\^+\s*$/.test(l));
  const code = err?.code ?? 'Error';
  return {
    line: lineNo ? Number(lineNo) : null,
    col: lineNo && caret !== undefined ? caret.indexOf('^') + 1 : null,
    message: err?.message ?? String(e),
    code,
  };
}

/** The message a strip failure reports (the erasable-only rule spelled out when it is that). */
export function stripMessage(code: string, message: string): string {
  if (code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') return `${message} (${ERASABLE_ONLY})`;
  if (code === 'ERR_INVALID_TYPESCRIPT_SYNTAX') return `syntax error: ${message}`;
  return message;
}

/** A module whose evaluation throws a SyntaxError carrying `{file, line, col, message}` (`rrScript`). */
export function errorModule(d: ScriptDiagnostic): string {
  const where = `${d.file}${d.line !== null ? `:${d.line}` : ''}${d.col !== null ? `:${d.col}` : ''}`;
  return (
    `const d = ${JSON.stringify(d)};\n` +
    `throw Object.assign(new SyntaxError(${JSON.stringify(`${where} ${d.message}`)}), { rrScript: d });\n`
  );
}

const isRelative = (s: string): boolean => s.startsWith('./') || s.startsWith('../');

type Resolved = { to: string } | { problem: string };

/** What specifier `spec` of `file` becomes, or why it cannot be imported. */
export function resolveSpecifier(file: string, spec: string, ctx: TransformContext): Resolved {
  if (isRelative(spec)) {
    const ext = posix.extname(spec);
    const inProject = (s: string): string => posix.normalize(posix.join(posix.dirname(file), s));
    let withTs: string;
    if (ext === '') withTs = `${spec}.ts`;
    else if (ext === '.ts') withTs = spec;
    else if (ext === '.js') withTs = `${spec.slice(0, -3)}.ts`;
    // VS1: `./enemy.utils` is the script `enemy.utils.ts`
    else if (ctx.files.has(inProject(`${spec}.ts`))) withTs = `${spec}.ts`;
    else return { problem: `cannot import ${spec}: only .ts project scripts can be imported` };
    const target = inProject(withTs);
    if (!target.startsWith(`${SCRIPTS_DIR}/`))
      return { problem: `cannot import ${spec}: it leaves the project's ${SCRIPTS_DIR}/ folder` };
    if (!ctx.files.has(target)) return { problem: `cannot import ${spec}: no file ${target}` };
    if (ctx.target === 'export') return { to: `${withTs.slice(0, -3)}.js` };
    return { to: withTs };
  }
  if (Object.hasOwn(ctx.modules.active, spec))
    return { to: ctx.target === 'export' ? exportShimPath(file, spec) : apiModuleUrl(spec) };
  if (ctx.modules.inactive.includes(spec))
    return { problem: `cannot import ${spec}: the module is disabled` };
  if (spec === 'render-riff' || spec.startsWith('render-riff/') || spec.startsWith('@'))
    return { problem: `cannot import ${spec}: unknown module` };
  return {
    problem: `cannot import ${spec}: only relative imports (./a) and the app's modules (render-riff, render-riff/<name>) are supported, no npm packages`,
  };
}

/** Strip, find the specifiers, rewrite them. Await `lexerReady` once before the first call. */
export function transformScript(
  file: string,
  source: string,
  ctx: TransformContext,
): TransformResult {
  const fail = (problems: ScriptDiagnostic[]): TransformResult => ({
    code: errorModule(problems[0]!),
    edits: [],
    problems,
  });
  let code: string;
  try {
    code = stripTypeScriptTypes(source, { mode: 'strip' });
  } catch (e) {
    const p = stripErrorPosition(e);
    return fail([{ file, line: p.line, col: p.col, message: stripMessage(p.code, p.message) }]);
  }
  let imports: ReturnType<typeof parse>[0];
  try {
    imports = parse(code)[0];
  } catch (e) {
    const idx = (e as { idx?: unknown }).idx;
    const at = typeof idx === 'number' ? positionOf(code, idx) : { line: null, col: null };
    return fail([{ file, ...at, message: `syntax error: ${(e as Error).message}` }]);
  }
  const problems: ScriptDiagnostic[] = [];
  const edits: ScriptEdit[] = [];
  let out = '';
  let last = 0;
  for (const imp of imports) {
    if (imp.d === -2) continue; // import.meta
    const dynamic = imp.d > -1;
    // a dynamic import's s..e holds the whole argument (quotes included)
    const quoted = dynamic && imp.n !== undefined && /^['"`]/.test(code[imp.s] ?? '');
    const s = quoted ? imp.s + 1 : imp.s;
    const e = quoted ? imp.e - 1 : imp.e;
    const at = positionOf(code, s);
    if (imp.n === undefined) {
      problems.push({
        file,
        ...positionOf(code, imp.s),
        message:
          'import() needs a string literal (a relative path or an app module) so it can be served',
      });
      continue;
    }
    const r = resolveSpecifier(file, imp.n, ctx);
    if ('problem' in r) {
      problems.push({ file, ...at, message: r.problem });
      continue;
    }
    const before = code.slice(s, e);
    if (r.to === before) continue;
    out += code.slice(last, s) + r.to;
    last = e;
    edits.push({ line: at.line, col: at.col, oldLen: before.length, newLen: r.to.length });
  }
  if (problems.length > 0) return fail(problems);
  return { code: out + code.slice(last), edits, problems };
}

/** The script the packaged smoke transforms (`smokeScript`). */
const SMOKE_SCRIPT = [
  "import { defineComponent, prop, type Props } from 'render-riff';",
  "import { K } from './util';",
  'export const Spin = defineComponent({ id: "spin", props: { speed: prop.number() } });',
  'const n: number = K;',
  '',
].join('\n');

/**
 * SB02, `RENDER_RIFF_SMOKE`: one built-in script through strip + lexer + rewrite, the way main
 * serves a project script. Null = as expected, else the problem.
 */
export async function smokeScript(): Promise<string | null> {
  await lexerReady;
  const t = transformScript('scripts/spin.ts', SMOKE_SCRIPT, {
    files: new Set(['scripts/spin.ts', 'scripts/util.ts']),
    modules: { active: { 'render-riff': ['defineComponent', 'prop'] }, inactive: [] },
  });
  if (t.problems.length > 0) return t.problems[0]!.message;
  if (!t.code.includes("from 'rr-script://api/render-riff.js'") || !t.code.includes("'./util.ts'"))
    return 'specifiers not rewritten';
  if (t.code.includes(': number')) return 'types not stripped';
  return null;
}
