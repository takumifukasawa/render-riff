#!/usr/bin/env node
// e2e related selection (CS02 / TS04; docs/decisions/0025-e2e-related-selection.md, 0027-e2e-scope-areas-and-unmapped-default.md).
// `harness check --since` hands the changed files to apps/desktop/e2e/run-check.sh, which asks this
// script which spec files to run. The answer is the union of
//   (a) the changed spec files themselves (and a spec whose screenshot baselines changed),
//   (b) the specs of every area in apps/desktop/e2e/areas.json whose `paths` a changed file matches,
//       plus the specs that import a changed file BY VALUE (e2e helpers, scripts/vsync.mjs, app
//       constants; `import type` does not count),
//   (c) for app code no area covers (0027): the core set of its composition point
//       (`compositionPoints` -> `coreSets`) and the areas of the production files that import it by
//       value one level up (neighbourhood; 2 until 2026-12-20, TS07); nothing matched -> smoke only and a warning naming
//       the file. A file whose top-level statements are only types / literal constants widens nothing
//       (`typeOnlyExcept` lists the files this does not apply to, e.g. shared/channels.ts),
//   (d) `coreSetTriggers`: a changed file matching one adds that core set (renderer *.tsx / *.css -> look),
//   (e) the areas the task declares (`areas` in the HARNESS_TASK_SCOPE file; union, never drops),
//   (f) the smoke set (always).
// A file in `all` (e2e fixture / config / build / lock files, build-flags) selects EVERY spec. A deleted
// file selects every spec too, but the harness does that before calling us.
// `harness check --full` and run-check.sh without arguments do not call this: they run every spec.
// Timing (T) tests (TS10; tagged `@perf` / `@timing`, apps/desktop/e2e/perf.ts): `perf` in the result
// says whether a task check keeps them: the task scope says perf (`test_scope.perf: true`), or a
// changed file is in an area marked `"perf": true` or matches `perfPaths` (per-frame code no area
// covers, the timing helpers). Otherwise run-check.sh drops them; --full / perf-check.sh run them.
//
// CLI: node scripts/e2e-select.mjs [--root <repo>] <changed file>...   (paths relative to the repo)
//   stdout line 1: `ALL | SUBSET` and `perf | noperf`; line 2: the summary line; then one
//   `e2e/<name>.spec.ts` per line.
// CLI: node scripts/e2e-select.mjs --perf-only [--root <repo>] <changed file>...
//   stdout line 1: perf | noperf; line 2: why (run-check.sh with E2E_CHANGED_SPECS_ONLY).
//   stderr: warnings (smoke-only files, unknown declared areas). run-check.sh reads stdout only.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const E2E = 'apps/desktop/e2e/';
const TEST_FILE = /(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__snapshots__\//;
const SOURCE = /\.(ts|tsx|mts|mjs|js)$/;
/** How many importer levels the neighbourhood of an unmapped file follows (0027). */
export const NEIGHBOURHOOD_DEPTH = 1;

/** Glob -> RegExp over a repo-relative path: `**` spans folders, `*` / `?` do not, `{a,b}` alternates. */
export function globToRegExp(glob) {
  let re = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i += 1;
      if (glob[i + 1] === '/') {
        i += 1;
        re += '(?:.*/)?';
      } else {
        re += '.*';
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      depth += 1;
      re += '(?:';
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      re += ')';
    } else if (c === ',' && depth > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const matcher = (globs) => {
  const res = (globs ?? []).map(globToRegExp);
  return (f) => res.some((r) => r.test(f));
};

/** The map file (apps/desktop/e2e/areas.json). */
export function loadAreas(file) {
  const m = JSON.parse(readFileSync(file, 'utf8'));
  return {
    smoke: m.smoke ?? [],
    all: m.all ?? [],
    allExcept: m.allExcept ?? [],
    neutral: m.neutral ?? [],
    appCode: m.appCode ?? [],
    areas: m.areas ?? [],
    coreSets: m.coreSets ?? {},
    compositionPoints: m.compositionPoints ?? [],
    coreSetTriggers: m.coreSetTriggers ?? [],
    typeOnlyExcept: m.typeOnlyExcept ?? [],
    perfPaths: m.perfPaths ?? [],
  };
}

// ---- imports -----------------------------------------------------------------------------------

const IMPORT =
  /(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

/**
 * Module specifiers of a source text with whether each is type-only (`import type`, `export type`,
 * or `{ type A, type B }` with every name a type). Dynamic and side-effect imports are by value.
 */
export function parseImports(src) {
  const out = [];
  for (const m of src.matchAll(IMPORT)) {
    const spec = m[3] ?? m[4] ?? m[5];
    const clause = (m[2] ?? '').trim();
    const typeOnly = !!m[1] || /^\{\s*(type\s+[^,}]+,?\s*)+\}$/.test(clause);
    out.push({ spec, typeOnly });
  }
  return out;
}

const EXTS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.tsx', '.d.ts'];

const resolveFile = (root, base) => {
  for (const ext of EXTS) {
    const p = base + ext;
    const abs = join(root, p);
    if (existsSync(abs) && statSync(abs).isFile()) return p;
  }
  if (base.endsWith('.js')) return resolveFile(root, base.slice(0, -3));
  return null;
};

const pkgCache = new Map();
const packageJson = (root, name) => {
  const key = `${root}\0${name}`;
  if (!pkgCache.has(key)) {
    let j;
    try {
      j = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
    } catch {
      j = null;
    }
    pkgCache.set(key, j);
  }
  return pkgCache.get(key);
};

/** A module specifier seen in `fromRel` -> a repo path, or null (node_modules, unknown aliases). */
export function resolveImport(root, fromRel, spec) {
  if (spec.startsWith('.')) return resolveFile(root, posix.join(posix.dirname(fromRel), spec));
  if (spec === '@shared') return resolveFile(root, 'apps/desktop/src/shared/index');
  if (spec.startsWith('@shared/'))
    return resolveFile(root, `apps/desktop/src/shared/${spec.slice(8)}`);
  const m = /^@render-riff\/([a-z0-9-]+)(\/.*)?$/.exec(spec);
  if (!m) return null;
  const sub = m[2] ? `.${m[2]}` : '.';
  const pj = packageJson(root, m[1]);
  const exp = pj?.exports?.[sub];
  const target = typeof exp === 'string' ? exp : sub === '.' ? pj?.main : null;
  if (target) {
    const p = resolveFile(root, posix.join('packages', m[1], target));
    if (p) return p;
  }
  const rest = m[2] ? m[2].slice(1) : 'src/index';
  return (
    resolveFile(root, `packages/${m[1]}/${rest}`) ??
    resolveFile(root, `packages/${m[1]}/src/${rest}`)
  );
}

/**
 * Repo path -> the spec files (names) that import it BY VALUE, directly or through e2e helpers.
 * Only e2e files are followed (helpers import helpers); an import that leaves the folder (app source,
 * packages, scripts) is a leaf. `import type` edges are skipped (0027: the specs that import the
 * test-hook types would otherwise be selected on every hook change).
 */
export function e2eImporters(root) {
  const dir = join(root, E2E);
  const files = readdirSync(dir).filter((f) => /\.(ts|tsx|mts|mjs)$/.test(f));
  const deps = new Map(); // e2e file (repo path) -> imported repo paths (by value)
  for (const f of files) {
    const rel = E2E + f;
    const out = new Set();
    for (const { spec, typeOnly } of parseImports(readFileSync(join(dir, f), 'utf8'))) {
      if (typeOnly) continue;
      const p = resolveImport(root, rel, spec);
      if (p) out.add(p);
    }
    deps.set(rel, out);
  }
  const reach = (start) => {
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      for (const d of deps.get(cur) ?? []) {
        if (seen.has(d)) continue;
        seen.add(d);
        if (deps.has(d)) stack.push(d);
      }
    }
    return seen;
  };
  const importers = {};
  for (const f of files.filter((x) => x.endsWith('.spec.ts'))) {
    for (const p of reach(E2E + f)) (importers[p] ??= []).push(f);
  }
  for (const k of Object.keys(importers)) importers[k].sort();
  return importers;
}

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'out-e2e',
  'target',
  'frame-format-swift',
  'examples',
]);

/** Production source files (not tests) under apps/desktop/src and packages/*. */
export function productionFiles(root) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (SOURCE.test(e.name) && !TEST_FILE.test(p)) out.push(p);
    }
  };
  walk('apps/desktop/src');
  walk('packages');
  return out;
}

/**
 * The reverse value-import graph of the production files: a function repo path -> the production
 * files that import it by value (one level). The neighbourhood walk in selectE2eSpecs goes up from here.
 */
export function valueImporterGraph(root, files = productionFiles(root)) {
  const rev = new Map();
  for (const f of files) {
    let src;
    try {
      src = readFileSync(join(root, f), 'utf8');
    } catch {
      continue;
    }
    for (const { spec, typeOnly } of parseImports(src)) {
      if (typeOnly) continue;
      const to = resolveImport(root, f, spec);
      if (!to || to === f) continue;
      if (!rev.has(to)) rev.set(to, new Set());
      rev.get(to).add(f);
    }
  }
  return (f) => [...(rev.get(f) ?? [])].sort();
}

// ---- type-only / constant-only files (TypeScript compiler API) ----------------------------------

// The repo's TypeScript (root first, then the one next to this script).
const loadTs = (root) => {
  for (const base of [join(root, 'package.json'), fileURLToPath(import.meta.url)]) {
    try {
      return createRequire(base)('typescript');
    } catch {
      // next
    }
  }
  return null;
};

/**
 * Returns `isTypeOrConstOnly(rel)`: true when every top-level statement of the file is a type /
 * interface, `import type` / `export type`, or a `const` whose initializer is a literal (string,
 * number, boolean, null, arrays / objects of those, through `as` / `satisfies`). Such a file changes
 * no behaviour e2e can see on its own. Without the TypeScript package every file is "not" (safe side).
 */
export function typeOnlyChecker(root) {
  const ts = loadTs(root);
  if (!ts) return () => false;
  const cache = new Map();
  const k = ts.SyntaxKind;
  const literal = (n) => {
    if (!n) return false;
    switch (n.kind) {
      case k.StringLiteral:
      case k.NumericLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
        return true;
      case k.PrefixUnaryExpression:
        return literal(n.operand);
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.ParenthesizedExpression:
        return literal(n.expression);
      case k.ArrayLiteralExpression:
        return n.elements.every(literal);
      case k.ObjectLiteralExpression:
        return n.properties.every((p) => p.kind === k.PropertyAssignment && literal(p.initializer));
      default:
        return false;
    }
  };
  const statementOk = (st) => {
    switch (st.kind) {
      case k.InterfaceDeclaration:
      case k.TypeAliasDeclaration:
        return true;
      case k.ImportDeclaration: {
        const c = st.importClause;
        if (!c) return false; // side-effect import
        if (c.isTypeOnly) return true;
        const nb = c.namedBindings;
        return (
          !c.name && !!nb && nb.kind === k.NamedImports && nb.elements.every((e) => e.isTypeOnly)
        );
      }
      case k.ExportDeclaration:
        return (
          st.isTypeOnly ||
          (!!st.exportClause &&
            st.exportClause.kind === k.NamedExports &&
            st.exportClause.elements.every((e) => e.isTypeOnly))
        );
      case k.VariableStatement:
        return (
          (st.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
          st.declarationList.declarations.every((d) => literal(d.initializer))
        );
      default:
        return false;
    }
  };
  return (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    let r = false;
    if (rel.endsWith('.d.ts')) r = true;
    else if (/\.(ts|tsx|mts)$/.test(rel)) {
      try {
        const sf = ts.createSourceFile(
          rel,
          readFileSync(join(root, rel), 'utf8'),
          ts.ScriptTarget.Latest,
          true,
        );
        r = sf.statements.every(statementOk);
      } catch {
        r = false;
      }
    }
    cache.set(rel, r);
    return r;
  };
}

// ---- declared scope (harness 2.6: HARNESS_TASK_SCOPE = path of .harness/state/task-scope.json) ----

/** The area names a task declared (`areas`, or `test_scope.areas`), or [] when there is none. */
export function readScopeAreas(file) {
  if (!file) return [];
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const a = j.areas ?? j.test_scope?.areas ?? [];
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether the task declared a timing scope (`test_scope.perf: true`, or `perf: true`). */
export function readScopePerf(file) {
  if (!file) return false;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j.test_scope?.perf === true || j.perf === true;
  } catch {
    return false;
  }
}

/**
 * Whether a task check keeps the timing (T) tests (TS10). Pure: `changed` repo-relative paths,
 * `map` as loadAreas gives it, `scopePerf` from readScopePerf. Returns { perf, perfReasons }.
 */
export function perfScope({ changed, map, scopePerf = false }) {
  const isPerfPath = matcher(map.perfPaths);
  const perfAreas = (map.areas ?? [])
    .filter((a) => a.perf === true)
    .map((a) => ({ name: a.name, match: matcher(a.paths) }));
  const areaNames = new Set();
  const files = [];
  for (const f of changed) {
    if (!f || TEST_FILE.test(f)) continue; // a test or spec change alone never turns T on
    if (isPerfPath(f)) files.push(f);
    for (const a of perfAreas) if (a.match(f)) areaNames.add(a.name);
  }
  const perfReasons = [];
  if (scopePerf) perfReasons.push('test_scope.perf: true');
  if (areaNames.size) perfReasons.push(`perf のエリア: ${[...areaNames].join(', ')}`);
  if (files.length) perfReasons.push(`perfPaths: ${files.join(', ')}`);
  return { perf: perfReasons.length > 0, perfReasons };
}

// ---- selection ---------------------------------------------------------------------------------

export const smokeOnlyWarning = (f) =>
  `smoke only: ${f}. add it to an area in areas.json or to test_scope.areas`;

/**
 * Pure selection. `changed`: repo-relative paths. `specs`: the spec file names that exist.
 * `importers`: from e2eImporters (value imports). `valueImportersOf(f)`: the production files that
 * import f by value (valueImporterGraph). `isTypeOnly(f)`: typeOnlyChecker. `scopeAreas`: declared
 * area names. `depth`: importer levels of the neighbourhood (replays compare depths). Returns
 * { all, specs (sorted names), reasons, warnings }.
 */
export function selectE2eSpecs({
  changed,
  specs,
  map,
  importers = {},
  valueImportersOf = () => [],
  isTypeOnly = () => false,
  scopeAreas = [],
  scopePerf = false,
  depth = NEIGHBOURHOOD_DEPTH,
}) {
  const timing = perfScope({ changed, map, scopePerf });
  const exists = new Set(specs);
  const isAllGlob = matcher(map.all);
  const isAllExcept = matcher(map.allExcept);
  // `allExcept` carves files out of `all` (e.g. the F1 demo seed under sketches/**): they go through the areas.
  const isAll = (f) => isAllGlob(f) && !isAllExcept(f);
  const isNeutral = matcher(map.neutral);
  const isApp = matcher(map.appCode);
  const typeRuleOff = matcher(map.typeOnlyExcept);
  const areas = (map.areas ?? []).map((a) => ({ ...a, match: matcher(a.paths) }));
  const areasOf = (f) => areas.filter((a) => a.match(f));
  const points = (map.compositionPoints ?? []).map((p) => ({ ...p, match: matcher(p.paths) }));
  const triggers = (map.coreSetTriggers ?? []).map((p) => ({ ...p, match: matcher(p.paths) }));
  const coreSets = map.coreSets ?? {};
  const picked = new Set();
  const own = [];
  const areaHits = new Set();
  const importHits = [];
  const coreHits = new Set();
  const nearHits = new Set();
  const typeOnlyFiles = [];
  const smokeOnly = [];
  const warnings = [];
  const allBecause = [];
  const addSet = (name) => {
    coreHits.add(name);
    for (const s of coreSets[name] ?? []) picked.add(s);
  };

  for (const f of changed) {
    if (!f) continue;
    if (isAll(f)) {
      allBecause.push(`e2e の fixture・設定・ビルド: ${f}`);
      continue;
    }
    const specImporters = importers[f] ?? [];
    for (const s of specImporters) {
      picked.add(s);
      importHits.push(f);
    }
    if (f.startsWith(E2E)) {
      const rest = f.slice(E2E.length);
      const spec = rest.endsWith('.spec.ts')
        ? rest
        : /^([^/]+\.spec\.ts)-snapshots\//.exec(rest)?.[1];
      if (spec && exists.has(spec)) {
        picked.add(spec);
        own.push(spec);
      }
      continue; // other e2e files: only through their importers
    }
    if (TEST_FILE.test(f) || isNeutral(f)) continue;
    for (const t of triggers) if (t.match(f)) addSet(t.set);
    const hits = areasOf(f);
    for (const a of hits) {
      areaHits.add(a.name);
      for (const s of a.specs) picked.add(s);
    }
    if (hits.length > 0 || !isApp(f)) continue;
    // Unmapped app code (0027).
    if (!typeRuleOff(f) && isTypeOnly(f)) {
      typeOnlyFiles.push(f);
      continue;
    }
    const point = points.find((p) => p.match(f));
    if (point) addSet(point.set);
    let near = 0;
    const seen = new Set([f]);
    let frontier = [f];
    for (let d = 0; d < depth; d += 1) {
      const next = [];
      for (const x of frontier) {
        for (const imp of valueImportersOf(x)) {
          if (seen.has(imp) || TEST_FILE.test(imp)) continue;
          seen.add(imp);
          next.push(imp);
          for (const a of areasOf(imp)) {
            near += 1;
            nearHits.add(a.name);
            for (const s of a.specs) picked.add(s);
          }
        }
      }
      frontier = next;
    }
    if (!point && near === 0 && specImporters.length === 0) {
      smokeOnly.push(f);
      warnings.push(smokeOnlyWarning(f));
    }
  }

  if (allBecause.length > 0) {
    return { all: true, specs: [...specs].sort(), reasons: allBecause, warnings, ...timing };
  }
  const declared = [];
  for (const name of scopeAreas) {
    const a = areas.find((x) => x.name === name);
    if (!a) {
      warnings.push(
        `test_scope.areas: unknown area "${name}" (ignored). area names: apps/desktop/e2e/areas.json`,
      );
      continue;
    }
    declared.push(name);
    for (const s of a.specs) picked.add(s);
  }
  for (const s of map.smoke) picked.add(s);
  const reasons = [];
  if (own.length) reasons.push(`変わった spec: ${[...new Set(own)].join(', ')}`);
  if (areaHits.size) reasons.push(`エリア: ${[...areaHits].join(', ')}`);
  if (coreHits.size) reasons.push(`core set: ${[...coreHits].join(', ')}`);
  if (nearHits.size) reasons.push(`import の近傍: ${[...nearHits].join(', ')}`);
  if (declared.length) reasons.push(`宣言したエリア: ${declared.join(', ')}`);
  if (importHits.length)
    reasons.push(`spec が import するファイル: ${[...new Set(importHits)].join(', ')}`);
  if (typeOnlyFiles.length) reasons.push(`型・定数だけ（広げない）: ${typeOnlyFiles.join(', ')}`);
  if (smokeOnly.length) reasons.push(`smoke だけ: ${smokeOnly.join(', ')}`);
  reasons.push(`smoke ${map.smoke.length} 本`);
  return {
    all: false,
    specs: [...picked].filter((s) => exists.has(s)).sort(),
    reasons,
    warnings,
    ...timing,
  };
}

/** The line run-check.sh prints. */
export function formatSelection(result, total) {
  const shown = result.reasons.slice(0, 3).join('; ');
  const more = result.reasons.length > 3 ? ` ほか ${result.reasons.length - 3} 件` : '';
  if (result.all) return `e2e: 全 ${total} 本を回す（理由: ${shown}${more}）`;
  return `e2e: 選んだ spec ${result.specs.length} 本（理由: ${shown}${more}）/ 全 ${total} 本`;
}

/** Selection over the real repo (the CLI, and tests / replays that want the real graph). */
export function selectForRepo(root, changed, { scopeAreas = [], scopePerf = false, depth } = {}) {
  const map = loadAreas(join(root, E2E, 'areas.json'));
  const specs = readdirSync(join(root, E2E)).filter((f) => f.endsWith('.spec.ts'));
  // The production graph is read only when a changed file needs it (unmapped app code).
  let graph = null;
  const valueImportersOf = (f) => {
    graph ??= valueImporterGraph(root);
    return graph(f);
  };
  const result = selectE2eSpecs({
    changed,
    specs,
    map,
    importers: e2eImporters(root),
    valueImportersOf,
    isTypeOnly: typeOnlyChecker(root),
    scopeAreas,
    scopePerf,
    ...(depth === undefined ? {} : { depth }),
  });
  return { result, total: specs.length };
}

function main(argv) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const changed = [];
  let perfOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--perf-only') perfOnly = true;
    else if (argv[i] === '--root') {
      root = resolve(argv[i + 1]);
      i += 1;
    } else changed.push(argv[i].replace(/^\.\//, ''));
  }
  const scopePerf = readScopePerf(process.env.HARNESS_TASK_SCOPE);
  if (perfOnly) {
    const map = loadAreas(join(root, E2E, 'areas.json'));
    const t = perfScope({ changed, map, scopePerf });
    process.stdout.write(`${t.perf ? 'perf' : 'noperf'}\n${t.perfReasons.join('; ')}\n`);
    return;
  }
  const scopeAreas = readScopeAreas(process.env.HARNESS_TASK_SCOPE);
  const { result, total } = selectForRepo(root, changed, { scopeAreas, scopePerf });
  const lines = [
    `${result.all ? 'ALL' : 'SUBSET'} ${result.perf ? 'perf' : 'noperf'}`,
    formatSelection(result, total),
  ];
  if (!result.all) for (const s of result.specs) lines.push(`e2e/${s}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  for (const w of result.warnings) process.stderr.write(`e2e-select: ${w}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
