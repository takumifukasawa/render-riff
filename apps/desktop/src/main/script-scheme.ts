/**
 * SB02 (decision 0022 E): the `rr-script:` scheme main serves the project's scripts on. Plain data
 * + functions; Electron wiring (scheme registration, IPC, the watcher) is scripts-ipc.ts.
 *
 * A generation is a snapshot: `beginScripts` lists `<project>/scripts/**\/*.ts`, transforms every
 * file (script-transform.ts) and keeps the result; the handler then answers
 * `rr-script://g<gen>/scripts/...` from that snapshot, so one generation is one consistent graph
 * even while files are being saved. Only paths of the snapshot are served (they were listed under
 * `<project>/scripts`, symlinks skipped), anything else is 404 / 400.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import {
  isExportName,
  SCRIPT_API_GLOBAL,
  SCRIPTS_DIR,
  type ScriptModulesInfo,
  type ScriptsBegin,
} from '../shared/scripts';
import { lexerReady, transformScript, type TransformResult } from './script-transform';

/** Generations kept for serving (the current one and a few late requests of older ones). */
export const KEPT_GENERATIONS = 4;
/** At most this many script files are listed (a runaway folder must not stall main). */
export const MAX_SCRIPT_FILES = 2000;

export type ScriptRequest =
  | { kind: 'script'; gen: number; path: string }
  | { kind: 'api'; name: string }
  | { kind: 'bad'; why: string };

/** Parses a scheme URL; a script `path` is project-relative (`scripts/...`). */
export function parseScriptUrl(url: string): ScriptRequest {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'bad', why: 'url' };
  }
  let path: string;
  try {
    path = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  } catch {
    return { kind: 'bad', why: 'url' };
  }
  if (u.hostname === 'api') {
    if (!path.endsWith('.js')) return { kind: 'bad', why: 'api' };
    return { kind: 'api', name: path.slice(0, -3) };
  }
  const gen = /^g(\d+)$/.exec(u.hostname)?.[1];
  if (!gen) return { kind: 'bad', why: 'host' };
  if (!path.startsWith(`${SCRIPTS_DIR}/`) || path.split('/').includes('..'))
    return { kind: 'bad', why: 'path' };
  return { kind: 'script', gen: Number(gen), path };
}

/** The absolute file of project-relative `path` if it stays inside `<root>/scripts`, else null. */
export function scriptFile(root: string, path: string): string | null {
  const base = resolve(root, SCRIPTS_DIR);
  const file = resolve(root, path);
  const rel = relative(base, file);
  if (!rel || rel.startsWith('..') || rel.startsWith(sep) || resolve(base, rel) !== file)
    return null;
  return file;
}

const isScript = (name: string): boolean => name.endsWith('.ts') && !name.endsWith('.d.ts');

/** Project-relative `scripts/**\/*.ts` (no `.d.ts`, no dot folders, no symlinks), sorted. */
export async function listScriptFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_SCRIPT_FILES) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(join(dir, e.name), r);
      else if (e.isFile() && isScript(e.name)) out.push(r);
    }
  };
  await walk(join(root, SCRIPTS_DIR), SCRIPTS_DIR);
  return out.sort();
}

/** The shim module of app module `name`: its exports, read from the window's API object. */
export function apiShim(name: string, exports: readonly string[]): string {
  const names = exports.filter(isExportName);
  const key = JSON.stringify(name);
  return [
    `const m = globalThis.${SCRIPT_API_GLOBAL}?.[${key}];`,
    `if (!m) throw new Error(${JSON.stringify(`${name}: the scripting API is not installed in this window`)});`,
    names.length > 0 ? `export const { ${names.join(', ')} } = m;` : 'export {};',
    '',
  ].join('\n');
}

type Generation = { gen: number; files: Map<string, TransformResult> };

export type ScriptServer = {
  readonly root: () => string;
  readonly read: (file: string) => Promise<string>;
  nextGen: number;
  gens: Generation[];
  /** The modules of the last `beginScripts` (the shims answer with these). */
  modules: ScriptModulesInfo;
};

export function createScriptServer(
  root: () => string,
  read: (file: string) => Promise<string> = (f) => readFile(f, 'utf8'),
): ScriptServer {
  return { root, read, nextGen: 1, gens: [], modules: { active: {}, inactive: [] } };
}

/** A new generation: list, read and transform every script now; what main found goes back. */
export async function beginScripts(
  s: ScriptServer,
  modules: ScriptModulesInfo,
): Promise<ScriptsBegin> {
  await lexerReady;
  s.modules = modules;
  const gen = s.nextGen++;
  const root = s.root();
  const paths = await listScriptFiles(root);
  const sources = await Promise.all(
    paths.map(async (p) => {
      const file = scriptFile(root, p);
      try {
        return file ? await s.read(file) : null;
      } catch {
        return null; // gone between the listing and the read
      }
    }),
  );
  const listed = new Set(paths.filter((_, i) => sources[i] !== null));
  const files = new Map<string, TransformResult>();
  const begin: ScriptsBegin = { gen, files: [...listed], edits: {}, diagnostics: [] };
  for (const [i, p] of paths.entries()) {
    const src = sources[i];
    if (src === null || src === undefined) continue;
    const t = transformScript(p, src, { files: listed, modules });
    files.set(p, t);
    if (t.edits.length > 0) begin.edits[p] = t.edits;
    begin.diagnostics.push(...t.problems);
  }
  s.gens.push({ gen, files });
  if (s.gens.length > KEPT_GENERATIONS) s.gens.splice(0, s.gens.length - KEPT_GENERATIONS);
  return begin;
}

/**
 * SB05: a generation with no files (the scripts are not trusted / stopped): `message` says why,
 * as the one diagnostic (the Console and `diagnostics.get` stage `Script` show it).
 */
export function beginWithoutScripts(
  s: ScriptServer,
  modules: ScriptModulesInfo,
  message: string,
): ScriptsBegin {
  s.modules = modules;
  const gen = s.nextGen++;
  s.gens.push({ gen, files: new Map() });
  if (s.gens.length > KEPT_GENERATIONS) s.gens.splice(0, s.gens.length - KEPT_GENERATIONS);
  return {
    gen,
    files: [],
    edits: {},
    diagnostics: [{ file: SCRIPTS_DIR, line: null, col: null, message }],
  };
}

export type ScriptResponse = { status: number; body: string };

/** The answer to one scheme request (headers: `SCRIPT_HEADERS`). */
export function serveScript(s: ScriptServer, url: string): ScriptResponse {
  const r = parseScriptUrl(url);
  if (r.kind === 'bad') return { status: 400, body: `bad request (${r.why})` };
  if (r.kind === 'api') {
    const names = s.modules.active[r.name];
    return names
      ? { status: 200, body: apiShim(r.name, names) }
      : { status: 404, body: `unknown module ${r.name}` };
  }
  const g = s.gens.find((x) => x.gen === r.gen);
  if (!g) return { status: 404, body: `unknown script generation ${r.gen}` };
  const t = g.files.get(r.path);
  if (!t) return { status: 404, body: `no script ${r.path}` };
  return { status: 200, body: t.code };
}

export const SCRIPT_HEADERS = {
  'content-type': 'text/javascript; charset=utf-8',
  'access-control-allow-origin': '*',
  'cache-control': 'no-store',
} as const;
