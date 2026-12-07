// SPIKE SB01 (dev-only): serves the project's `scripts/**/*.ts` to the output window as ES modules
// over a privileged scheme (decision 0022 E). Active only when RENDER_RIFF_SPIKE_SCRIPTS=1 and the
// app is not packaged. Driven by e2e/spike-scripts.spike.ts; findings:
// docs/references/scripts-loading-spike.md. Not the loader (SB02): no watcher, no trust prompt.
//
// URLs:
//   rr-script://g<gen>/scripts/<path>.ts   a project script, types stripped, specifiers rewritten
//   rr-script://g<gen>/raw/<path>.ts       the same file WITHOUT stripping (spike only: shows how
//                                          Chromium reports a syntax error it parses itself)
//   rr-script://api/<name>.js              a shim re-exporting the window's API object
//                                          (`globalThis.__sb01Api[name]`), e.g. render-riff.js
import { protocol } from 'electron';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Env } from './window-options';

export const SB01_SCHEME = 'rr-script';

export function isSpikeScripts(env: Env, packaged: boolean): boolean {
  return !packaged && env['RENDER_RIFF_SPIKE_SCRIPTS'] === '1';
}

/** Must run before `app.whenReady()` (Electron refuses later registration). */
export function registerSpikeScriptsScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SB01_SCHEME,
      privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true },
    },
  ]);
}

/** Named exports of each API module the shim re-exports (SB02: generate from the API's source). */
export const SB01_API_EXPORTS: Record<string, readonly string[]> = {
  'render-riff': ['defineComponent', 'defineModule', 'prop', 'Entity', 'defaultProps'],
  'render-riff/math': ['clamp', 'lerp'],
};

export type ScriptRequest =
  | { kind: 'script'; gen: string; path: string; strip: boolean }
  | { kind: 'api'; name: string }
  | { kind: 'bad'; why: string };

/** Parses a scheme URL; `path` is relative to the project root (`scripts/...`). */
export function parseScriptUrl(url: string): ScriptRequest {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'bad', why: 'url' };
  }
  const path = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (u.hostname === 'api') {
    const name = path.replace(/\.js$/, '');
    return name in SB01_API_EXPORTS ? { kind: 'api', name } : { kind: 'bad', why: 'api' };
  }
  const gen = /^g(\d+)$/.exec(u.hostname)?.[1];
  if (!gen) return { kind: 'bad', why: 'host' };
  if (path.startsWith('scripts/')) return { kind: 'script', gen, path, strip: true };
  if (path.startsWith('raw/'))
    return { kind: 'script', gen, path: `scripts/${path.slice(4)}`, strip: false };
  return { kind: 'bad', why: 'path' };
}

/** The absolute file of `path` if it stays inside `<root>/scripts`, else null. */
export function scriptFile(root: string, path: string): string | null {
  const base = resolve(root, 'scripts');
  const file = resolve(root, path);
  const rel = relative(base, file);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return file;
}

/** The URL a bare `render-riff` / `render-riff/x` specifier is rewritten to. */
export function apiUrl(name: string): string {
  return `${SB01_SCHEME}://api/${name}.js`;
}

/**
 * Rewrites the module specifiers of `import ... from '<s>'`, `export ... from '<s>'`,
 * `import '<s>'` and `import('<s>')` (string literal only): `render-riff[/x]` -> the API shim URL,
 * `./a` / `../a` without an extension -> `./a.ts`. Anything else bare (npm) is an error. Only the
 * characters inside the quotes change, so line numbers are kept and only columns AFTER the
 * specifier on that same line move. SPIKE: a regex, so `from '...'` inside a string / comment is
 * rewritten too (SB02: use a lexer, see the findings doc).
 */
export function rewriteSpecifiers(code: string): { code: string; errors: string[] } {
  const errors: string[] = [];
  const re = /(\bfrom\s*|\bimport\s*|\bimport\s*\(\s*)(['"])([^'"\n]+)\2/g;
  const out = code.replace(re, (all, lead: string, q: string, spec: string) => {
    const next = rewriteOne(spec);
    if (next === null) {
      errors.push(spec);
      return all;
    }
    return `${lead}${q}${next}${q}`;
  });
  return { code: out, errors };
}

function rewriteOne(spec: string): string | null {
  if (spec === 'render-riff' || spec.startsWith('render-riff/'))
    return spec in SB01_API_EXPORTS ? apiUrl(spec) : null;
  if (spec.startsWith('./') || spec.startsWith('../'))
    return /\.[cm]?[jt]s$/.test(spec) ? spec : `${spec}.ts`;
  return null;
}

/** The shim module for API `name`: every listed export, read from the window's API object. */
export function apiShim(name: string): string {
  const names = SB01_API_EXPORTS[name] ?? [];
  return [
    `const m = globalThis.__sb01Api?.[${JSON.stringify(name)}];`,
    `if (!m) throw new Error(${JSON.stringify(`${name}: the scripting API is not installed in this window`)});`,
    `export const { ${names.join(', ')} } = m;`,
    '',
  ].join('\n');
}

/**
 * Where `stripTypeScriptTypes` failed: its error stack begins with `<file>:<line>`, the source
 * line and a caret line (`^^^`), so the column is the caret's offset (1-based here).
 */
export function stripErrorPosition(e: unknown): { line: number; col: number; message: string } {
  const err = e as { stack?: string; message?: string; code?: string };
  const stack = err.stack ?? '';
  // `:<line>`, then source lines (the snippet may begin above the error line), a caret line
  // (`   ^^^`) under the error line, and sometimes more source lines; a blank line ends the block
  const block = (stack.split('\n\n')[0] ?? '').split('\n');
  const line = Number(/:(\d+)$/.exec(block[0] ?? '')?.[1] ?? 0);
  const caret = block.slice(1).find((l) => /^\s*\^+\s*$/.test(l)) ?? '';
  const col = caret.indexOf('^') + 1;
  return { line, col, message: `${err.code ?? 'Error'}: ${err.message ?? String(e)}` };
}

/** A module whose evaluation throws a SyntaxError carrying the project file / line / col. */
export function errorModule(file: string, line: number, col: number, message: string): string {
  const detail = JSON.stringify({ file, line, col, message });
  return `const d = ${detail};\nthrow Object.assign(new SyntaxError(\`\${d.file}:\${d.line}:\${d.col} \${d.message}\`), { rrScript: d });\n`;
}

export type Transformed = {
  code: string;
  error: { line: number; col: number; message: string } | null;
};

/** Strip types (positions kept), then rewrite specifiers. */
export function transformScript(source: string, strip: boolean): Transformed {
  let code = source;
  if (strip) {
    try {
      code = stripTypeScriptTypes(source, { mode: 'strip' });
    } catch (e) {
      return { code: '', error: stripErrorPosition(e) };
    }
  }
  const r = rewriteSpecifiers(code);
  if (r.errors.length > 0)
    return {
      code: '',
      error: {
        line: 0,
        col: 0,
        message: `unsupported import: ${r.errors.join(', ')} (relative imports and 'render-riff' only)`,
      },
    };
  return { code: r.code, error: null };
}

const JS_HEADERS = {
  'content-type': 'text/javascript; charset=utf-8',
  'access-control-allow-origin': '*',
  'cache-control': 'no-store',
};

/** Installs the scheme handler (after ready). `root()` = the project folder. */
export function installSpikeScripts(root: () => string, log: (l: string) => void): void {
  const served: string[] = [];
  protocol.handle(SB01_SCHEME, async (req) => {
    const r = parseScriptUrl(req.url);
    served.push(req.url);
    if (r.kind === 'bad') return new Response(`bad request (${r.why})`, { status: 400 });
    if (r.kind === 'api') return new Response(apiShim(r.name), { headers: JS_HEADERS });
    const file = scriptFile(root(), r.path);
    if (!file) return new Response('outside scripts/', { status: 403 });
    let source: string;
    try {
      source = await readFile(file, 'utf8');
    } catch {
      return new Response('not found', { status: 404, headers: JS_HEADERS });
    }
    const t = transformScript(source, r.strip);
    if (t.error) {
      log(`[sb01] ${r.path}:${t.error.line}:${t.error.col} ${t.error.message}`);
      return new Response(errorModule(r.path, t.error.line, t.error.col, t.error.message), {
        headers: JS_HEADERS,
      });
    }
    return new Response(t.code, { headers: JS_HEADERS });
  });
  const api = {
    served: () => served.slice(),
    root,
    versions: () => ({ ...process.versions }),
    transform: (source: string) => transformScript(source, true),
    file: (path: string) => join(root(), path),
  };
  (globalThis as { __sb01Main?: typeof api }).__sb01Main = api;
  log(`[sb01] ${SB01_SCHEME}:// installed (root ${root()})`);
}
