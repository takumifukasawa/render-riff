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

export type ImportEdge = { spec: string; type: boolean };

/** Every import edge of a source text, in order of appearance per kind. */
export function importEdgesOf(text: string): ImportEdge[] {
  const out: ImportEdge[] = [];
  const stat = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (let m = stat.exec(text); m; m = stat.exec(text)) out.push({ spec: m[4]!, type: !!m[2] });
  const bare = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (let m = bare.exec(text); m; m = bare.exec(text)) out.push({ spec: m[1]!, type: false });
  const dyn = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (let m = dyn.exec(text); m; m = dyn.exec(text)) out.push({ spec: m[1]!, type: false });
  return out;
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
