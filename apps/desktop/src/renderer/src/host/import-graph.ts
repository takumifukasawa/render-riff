// Static import graph walker shared by the structural tests (`window-split.test.ts`, T411;
// `x1-boundary.test.ts`, decision 0030 §4). Test-only: nothing in the app imports it. File access
// and path functions are injected (`GraphIo`) so this module needs no `node:` types (the renderer
// tsconfig has none) and the tests can run it over fixture files.
//
// Edges: `import ... from` / `export ... from` / side-effect `import '...'` / dynamic `import('...')`
// are value edges; `import type` / `export type` are type edges (erased at build time). An import
// whose specifiers are all inline `type` (`import { type A } from`) counts as a value edge.

export type GraphIo = {
  read(file: string): string;
  exists(file: string): boolean;
  /** Directory entries (names only) or [] when `dir` is not a directory. */
  list(dir: string): { name: string; dir: boolean }[];
  dirname(p: string): string;
  resolve(...p: string[]): string;
  join(...p: string[]): string;
  relative(from: string, to: string): string;
  isAbsolute(p: string): boolean;
};

/** `GraphIo` over Node's `fs` / `path` (passed in by the test: this module has no `node:` imports). */
export function createGraphIo(
  fs: {
    readFileSync(f: string, enc: 'utf8'): string;
    existsSync(f: string): boolean;
    readdirSync(d: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  },
  path: Pick<GraphIo, 'dirname' | 'resolve' | 'join' | 'relative' | 'isAbsolute'>,
): GraphIo {
  return {
    read: (f) => fs.readFileSync(f, 'utf8'),
    exists: (f) => fs.existsSync(f),
    list: (d) =>
      fs.existsSync(d)
        ? fs
            .readdirSync(d, { withFileTypes: true })
            .map((e) => ({ name: e.name, dir: e.isDirectory() }))
        : [],
    dirname: path.dirname,
    resolve: path.resolve,
    join: path.join,
    relative: path.relative,
    isAbsolute: path.isAbsolute,
  };
}

/** One imported / re-exported binding: `name` in the target module, `as` in this one (`*` = all). */
export type ImportName = { name: string; as: string };

/**
 * One edge. `names`: the bindings it takes from the target (`default`, `*` for a namespace import,
 * `export *`, a side-effect or a dynamic import). `reexport`: an `export ... from` edge.
 */
export type ImportEdge = { spec: string; type: boolean; names: ImportName[]; reexport: boolean };

const REGEX_PREV = '(,=:[!&|?{};+-*%~^';
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw']);

/**
 * `text` without `//` and `/* *\/` comments; string, template and regex literals are kept (a
 * `'WebGPU'` literal is what C5 counts; a `//` inside a string or regex is not a comment). A `/` is
 * a regex start after an operator / `(` / `,` / keyword (`return`, `typeof`, ...) and when it
 * closes on the same line; otherwise a division. `${}` nesting inside templates is not parsed.
 */
export function stripComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c && !(c !== '`' && text[j] === '\n'))
        j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && regexAllowed(out)) {
      const end = regexEnd(text, i);
      out += text.slice(i, end);
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function regexAllowed(before: string): boolean {
  const t = before.trimEnd();
  if (t === '') return true;
  if (REGEX_PREV.includes(t[t.length - 1]!)) return true;
  const w = /[A-Za-z_$][\w$]*$/.exec(t);
  return !!w && REGEX_WORDS.has(w[0]);
}

/** End index (exclusive, flags included) of the regex literal at `start`, or `start + 1`. */
function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let j = start + 1; j < text.length && text[j] !== '\n'; j++) {
    const ch = text[j];
    if (ch === '\\') j++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      let k = j + 1;
      while (k < text.length && /[a-z]/.test(text[k]!)) k++;
      return k;
    }
  }
  return start + 1; // no closing `/` on the line: a division
}

/** The bindings of an import / export clause (the part between `import [type]` and `from`). */
function namesOfClause(clause: string): ImportName[] {
  const out: ImportName[] = [];
  let rest = clause.trim();
  const braces = /\{([^}]*)\}/.exec(rest);
  if (braces) {
    for (const part of braces[1]!.split(',')) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
      if (m) out.push({ name: m[1]!, as: m[2] ?? m[1]! });
    }
    rest = rest.replace(braces[0], '');
  }
  const star = /\*(?:\s+as\s+([\w$]+))?/.exec(rest);
  if (star) {
    out.push({ name: '*', as: star[1] ?? '*' });
    rest = rest.replace(star[0], '');
  }
  const def = /^\s*([\w$]+)/.exec(rest);
  if (def) out.unshift({ name: 'default', as: def[1]! });
  return out;
}

const ALL: ImportName[] = [{ name: '*', as: '*' }];

/**
 * Every import edge of a source text (comments stripped first, so a comment inside a multi-line
 * specifier list cannot hide the edge), in order of appearance per kind.
 */
export function importEdgesOf(source: string): ImportEdge[] {
  const text = stripComments(source);
  const out: ImportEdge[] = [];
  const stat = /(?:^|\n|;)\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (let m = stat.exec(text); m; m = stat.exec(text))
    out.push({
      spec: m[4]!,
      type: !!m[2],
      names: namesOfClause(m[3]!),
      reexport: m[1] === 'export',
    });
  const bare = /(?:^|\n|;)\s*import\s*['"]([^'"]+)['"]/g;
  for (let m = bare.exec(text); m; m = bare.exec(text))
    out.push({ spec: m[1]!, type: false, names: ALL, reexport: false });
  // `import('x')` and a template literal without `${}` (Vite bundles both statically)
  const dyn = /\bimport\(\s*(?:['"]([^'"]+)['"]|`([^`$]+)`)\s*\)/g;
  for (let m = dyn.exec(text); m; m = dyn.exec(text))
    out.push({ spec: (m[1] ?? m[2])!, type: false, names: ALL, reexport: false });
  return out;
}

/**
 * The names a source text re-exports from its own imports without `from` (`import { A } from 'x';
 * export { A as B };`): exported name -> the import edge and the name in its target.
 */
export function localReexportsOf(source: string): Map<string, { edge: ImportEdge; name: string }> {
  const text = stripComments(source);
  const imported = new Map<string, { edge: ImportEdge; name: string }>();
  for (const e of importEdgesOf(text))
    if (!e.reexport) for (const n of e.names) imported.set(n.as, { edge: e, name: n.name });
  const out = new Map<string, { edge: ImportEdge; name: string }>();
  const re = /(?:^|\n|;)\s*export\s+(?:type\s+)?\{([^}]*)\}\s*(?!\s*from)(?=;|\n|$)/g;
  for (let m = re.exec(text); m; m = re.exec(text))
    for (const n of namesOfClause(`{${m[1]!}}`)) {
      const src = imported.get(n.name);
      if (src) out.set(n.as, src);
    }
  return out;
}

/** True when the text declares `name` itself (`export type name`, `export const name`, ...). */
export function declaresExport(source: string, name: string): boolean {
  const n = name.replace(/\$/g, '\\$');
  return new RegExp(
    `\\bexport\\s+(?:declare\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:type|interface|const|let|var|function\\*?|async\\s+function|class|enum|namespace)\\s+${n}\\b`,
  ).test(stripComments(source));
}

/** Value import specifiers of a source text (static, side-effect and dynamic imports). */
export function importsOf(text: string): string[] {
  return importEdgesOf(text)
    .filter((e) => !e.type)
    .map((e) => e.spec);
}

/** The local `.ts` / `.tsx` file a relative specifier names, or null (packages, `?raw`, assets). */
export function resolveLocal(io: GraphIo, from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  if (spec.endsWith('?raw')) return null;
  const base = io.resolve(io.dirname(from), spec);
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    io.join(base, 'index.ts'),
    io.join(base, 'index.tsx'),
  ])
    if (/\.(ts|tsx)$/.test(c) && io.exists(c)) return c;
  return null;
}

export type ImportGraph = {
  /** Every local file reached through value edges (absolute paths). */
  files: Set<string>;
  /** Every package specifier imported by a value edge from a reached file. */
  packages: Set<string>;
  /** `module <- importer <- ... <- entry`, paths relative to `root`. */
  chain(m: string, root: string): string;
};

/** Every module reachable from `entry` through value edges (local files by path, packages by name). */
export function walkImportGraph(
  io: GraphIo,
  entry: string,
  opts: { skipDynamic?: (spec: string) => boolean } = {},
): ImportGraph {
  const files = new Set<string>();
  const packages = new Set<string>();
  const via = new Map<string, string>();
  const todo = [entry];
  while (todo.length > 0) {
    const f = todo.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    for (const spec of importsOf(io.read(f))) {
      if (opts.skipDynamic?.(spec)) continue;
      const local = resolveLocal(io, f, spec);
      if (local) {
        if (!via.has(local)) via.set(local, f);
        todo.push(local);
      } else if (!spec.startsWith('.')) {
        packages.add(spec);
        if (!via.has(spec)) via.set(spec, f);
      }
    }
  }
  const chain = (m: string, root: string) => {
    const out = [m];
    let cur = m;
    while (via.has(cur) && out.length < 30) out.push((cur = via.get(cur)!));
    return out.map((x) => (io.isAbsolute(x) ? io.relative(root, x) : x)).join(' <- ');
  };
  return { files, packages, chain };
}

/** Every `.ts` / `.tsx` file under `dir`, test files (`*.test.ts(x)`) excluded. */
export function sourceFilesUnder(io: GraphIo, dir: string): string[] {
  const out: string[] = [];
  for (const e of io.list(dir)) {
    const p = io.join(dir, e.name);
    if (e.dir) out.push(...sourceFilesUnder(io, p));
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
