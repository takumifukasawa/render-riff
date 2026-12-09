#!/usr/bin/env node
// e2e related selection (CS02, docs/decisions/0025-e2e-related-selection.md).
// `harness check --since` hands the changed files to apps/desktop/e2e/run-check.sh, which asks this
// script which spec files to run. The answer is the union of
//   (a) the changed spec files themselves (and a spec whose screenshot baselines changed),
//   (b) the specs of every area in apps/desktop/e2e/areas.json whose `paths` a changed file matches,
//       plus the specs that import a changed file (e2e helpers, scripts/vsync.mjs, ...),
//   (c) the smoke set (always).
// Safe side: a file in `all` (e2e fixture / config / build / lock files) or app code that no area
// covers (`appCode` and not a test) selects EVERY spec. Tests and docs alone select smoke + (a).
// `harness check --full` and run-check.sh without arguments do not call this: they run every spec.
//
// CLI: node scripts/e2e-select.mjs [--root <repo>] <changed file>...   (paths relative to the repo)
//   stdout line 1: ALL | SUBSET; line 2: the summary line; then one `e2e/<name>.spec.ts` per line.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const E2E = 'apps/desktop/e2e/';
const TEST_FILE = /(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__snapshots__\//;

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
  };
}

const IMPORT = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const EXTS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.tsx'];

const resolveImport = (root, fromRel, spec) => {
  const base = posix.join(posix.dirname(fromRel), spec);
  for (const ext of EXTS) {
    const p = base + ext;
    const abs = join(root, p);
    if (existsSync(abs) && statSync(abs).isFile()) return p;
  }
  return null;
};

/**
 * Repo path -> the spec files (names) that import it, directly or through e2e helpers.
 * Only relative imports of files in apps/desktop/e2e are followed (helpers import helpers); an
 * import that leaves the folder (app source, packages, scripts) is a leaf.
 */
export function e2eImporters(root) {
  const dir = join(root, E2E);
  const files = readdirSync(dir).filter((f) => /\.(ts|tsx|mts|mjs)$/.test(f));
  const deps = new Map(); // e2e file (repo path) -> imported repo paths
  for (const f of files) {
    const rel = E2E + f;
    const src = readFileSync(join(dir, f), 'utf8');
    const out = new Set();
    for (const m of src.matchAll(IMPORT)) {
      const p = resolveImport(root, rel, m[1]);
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

/**
 * Pure selection. `changed`: repo-relative paths. `specs`: the spec file names that exist.
 * `importers`: from e2eImporters. Returns { all, specs (sorted names), reasons }.
 */
export function selectE2eSpecs({ changed, specs, map, importers = {} }) {
  const exists = new Set(specs);
  const isAllGlob = matcher(map.all);
  const isAllExcept = matcher(map.allExcept);
  // `allExcept` carves files out of `all` (e.g. the F1 demo seed under sketches/**): they go through the areas.
  const isAll = (f) => isAllGlob(f) && !isAllExcept(f);
  const isNeutral = matcher(map.neutral);
  const isApp = matcher(map.appCode);
  const areas = (map.areas ?? []).map((a) => ({ ...a, match: matcher(a.paths) }));
  const picked = new Set();
  const own = [];
  const areaHits = new Set();
  const importHits = [];
  const allBecause = [];

  for (const f of changed) {
    if (!f) continue;
    if (isAll(f)) {
      allBecause.push(`e2e の fixture・設定・ビルド: ${f}`);
      continue;
    }
    for (const s of importers[f] ?? []) {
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
    let hit = false;
    for (const a of areas) {
      if (!a.match(f)) continue;
      hit = true;
      areaHits.add(a.name);
      for (const s of a.specs) picked.add(s);
    }
    if (!hit && isApp(f)) {
      allBecause.push(`対応表に無いアプリのコード: ${f}`);
    }
  }

  if (allBecause.length > 0) {
    return { all: true, specs: [...specs].sort(), reasons: allBecause };
  }
  for (const s of map.smoke) picked.add(s);
  const reasons = [];
  if (own.length) reasons.push(`変わった spec: ${[...new Set(own)].join(', ')}`);
  if (areaHits.size) reasons.push(`エリア: ${[...areaHits].join(', ')}`);
  if (importHits.length)
    reasons.push(`spec が import するファイル: ${[...new Set(importHits)].join(', ')}`);
  reasons.push(`smoke ${map.smoke.length} 本`);
  return { all: false, specs: [...picked].filter((s) => exists.has(s)).sort(), reasons };
}

/** The line run-check.sh prints. */
export function formatSelection(result, total) {
  const shown = result.reasons.slice(0, 3).join('; ');
  const more = result.reasons.length > 3 ? ` ほか ${result.reasons.length - 3} 件` : '';
  if (result.all) return `e2e: 全 ${total} 本を回す（理由: ${shown}${more}）`;
  return `e2e: 選んだ spec ${result.specs.length} 本（理由: ${shown}${more}）/ 全 ${total} 本`;
}

function main(argv) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const changed = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') {
      root = resolve(argv[i + 1]);
      i += 1;
    } else changed.push(argv[i].replace(/^\.\//, ''));
  }
  const map = loadAreas(join(root, E2E, 'areas.json'));
  const specs = readdirSync(join(root, E2E)).filter((f) => f.endsWith('.spec.ts'));
  const result = selectE2eSpecs({ changed, specs, map, importers: e2eImporters(root) });
  const lines = [result.all ? 'ALL' : 'SUBSET', formatSelection(result, specs.length)];
  if (!result.all) for (const s of result.specs) lines.push(`e2e/${s}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
