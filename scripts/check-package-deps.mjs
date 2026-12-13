#!/usr/bin/env node
// Dependency direction of packages/* (docs/architecture.md "Dependency direction"):
//  1. packages never import apps/* (no relative path out of the package, no @render-riff/desktop|ios);
//  2. a package imports only what its package.json declares (dependencies / peerDependencies;
//     devDependencies only from tests, examples and tools), plus `vitest` in tests;
//  3. packages marked `"renderRiff": { "env": "browser" }` use no `node:` builtins outside
//     tests / examples / tools (they must run in a browser);
//  4. packages listed in RUNTIME_ALLOWLIST depend at runtime only on the packages listed there
//     (the package graph, decision 0030 §2 / §4 C7).
//  5. (X1-7) apps/desktop `dependencies` lists no @render-riff/* package (they are bundled: devDependencies).
// Usage: node scripts/check-package-deps.mjs [repoRoot]   (exit 1 with a fix hint per violation)
import console from 'node:console';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SRC_EXT = /\.(m?[jt]sx?|cjs)$/;
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.build',
  'out',
  'Sources',
  'Tests',
  'fixtures',
]);
const APP_PKGS = new Set(['@render-riff/desktop', '@render-riff/ios']);
const NODE_BUILTINS = new Set(builtinModules);
// Packages whose runtime dependencies (dependencies + peerDependencies) are limited to a list.
// The package graph (decision 0030 §2, check C7); a package not listed here is limited only by
// rules 1-3.
export const RUNTIME_ALLOWLIST = {
  // decision 0030 §2: the backend-free feature catalogue reads only neutral data packages
  '@render-riff/features': ['@render-riff/params', '@render-riff/scene'],
  // decision 0014 / 0030 §2: the scene core and the params store depend on nothing
  '@render-riff/scene': [],
  '@render-riff/params': [],
  // decision 0011 #22 (amended by 0030 §2): no Electron / capture / React / vfx; the host <-> pass
  // contract plus the neutral catalogue (declarations, defaults, slot bodies)
  '@render-riff/render-graph': ['@render-riff/gpu-pass', '@render-riff/features'],
  // decision 0030 §2: the renderer packages may read the catalogue
  '@render-riff/vfx': ['@render-riff/gpu-pass', '@render-riff/params', '@render-riff/features'],
  '@render-riff/field': ['@render-riff/gpu-pass', '@render-riff/params', '@render-riff/features'],
  // decision 0028 §15: pure timeline data / evaluation over the scene types
  '@render-riff/timeline': ['@render-riff/scene'],
};

// import ... from 'x' | export ... from 'x' | import 'x' | import('x') | require('x')
const SPEC_RE =
  /(?:^|[^.\w$])(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|[^.\w$])import\s*['"]([^'"]+)['"]|(?:^|[^.\w$])(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (SRC_EXT.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const pkgName = (spec) =>
  spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** Every violation under `root/packages` as a message with the fix (empty = ok). */
export function packageDepViolations(root) {
  const pkgsDir = join(root, 'packages');
  const violations = [];
  for (const name of readdirSync(pkgsDir).sort()) {
    const dir = join(pkgsDir, name);
    let pj;
    try {
      pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    } catch {
      continue; // not a JS package (e.g. frame-format-swift)
    }
    const runtime = new Set([
      ...Object.keys(pj.dependencies ?? {}),
      ...Object.keys(pj.peerDependencies ?? {}),
    ]);
    const dev = new Set(Object.keys(pj.devDependencies ?? {}));
    const browser = pj.renderRiff?.env === 'browser';
    const allow = RUNTIME_ALLOWLIST[pj.name];
    if (allow)
      for (const d of runtime)
        if (!allow.includes(d))
          violations.push(
            `${relative(root, join(dir, 'package.json'))}: ${pj.name} may depend only on ${allow.join(', ') || 'nothing'} at runtime (package graph, decision 0030 §2 / C7; scripts/check-package-deps.mjs RUNTIME_ALLOWLIST, docs/architecture.md); got ${d}. Move neutral data it needs into @render-riff/features (or the package it may read), or inject it through an interface the package declares.`,
          );
    for (const d of [...runtime, ...dev])
      if (APP_PKGS.has(d))
        violations.push(
          `${relative(root, join(dir, 'package.json'))}: depends on app package ${d}`,
        );

    for (const file of walk(dir)) {
      const rel = relative(dir, file).split(sep).join('/');
      const isTest = /\.test\.[cm]?[jt]sx?$/.test(rel);
      const devOk =
        isTest || /^(examples|tools|scripts)\//.test(rel) || /(^|\/)vite\.config\./.test(rel);
      const src = stripComments(readFileSync(file, 'utf8'));
      for (const m of src.matchAll(SPEC_RE)) {
        const spec = m[1] ?? m[2] ?? m[3];
        if (!spec) continue;
        const at = `${relative(root, file)}: import '${spec}'`;
        if (spec.startsWith('.') || spec.startsWith('/')) {
          const target = resolve(dirname(file), spec);
          if (target !== dir && !target.startsWith(dir + sep))
            violations.push(
              `${at} leaves packages/${name}/ (${relative(root, target)}). Packages never import apps/* or another package by path: move the code into a package and depend on it by name.`,
            );
          continue;
        }
        if (spec.startsWith('node:') || NODE_BUILTINS.has(pkgName(spec))) {
          if (browser && !devOk)
            violations.push(
              `${at}: packages/${name} is "env": "browser" (package.json renderRiff) and must not use Node builtins outside tests / examples / tools.`,
            );
          continue;
        }
        if (spec.startsWith('virtual:') || spec.includes('?')) continue; // bundler queries
        const p = pkgName(spec);
        if (APP_PKGS.has(p)) {
          violations.push(
            `${at}: packages never import apps/* (docs/architecture.md, Dependency direction).`,
          );
          continue;
        }
        if (p === pj.name) continue;
        if (runtime.has(p)) continue;
        if (isTest && p === 'vitest') continue;
        if (devOk && dev.has(p)) continue;
        violations.push(
          dev.has(p)
            ? `${at}: ${p} is only a devDependency of packages/${name}; library code may import dependencies / peerDependencies only.`
            : `${at}: ${p} is not declared in packages/${name}/package.json. Declare it (and keep the dependency direction: packages never depend on apps/*).`,
        );
      }
    }
  }

  return violations;
}

/**
 * X1-7: apps/desktop `dependencies` must not list `@render-riff/*` workspace packages. electron-vite
 * externalizes every runtime dependency for main, so such a package would be imported as raw TS
 * source with extensionless ESM paths and main crashes at launch (docs/learnings.md 2026-12-13).
 */
export function desktopRuntimeDepViolations(root) {
  let pj;
  try {
    pj = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
  } catch {
    return [];
  }
  return Object.keys(pj.dependencies ?? {})
    .filter((d) => d.startsWith('@render-riff/'))
    .map(
      (d) =>
        `apps/desktop/package.json: ${d} is listed under dependencies; move it to devDependencies (electron-vite externalizes runtime dependencies, so main would import its raw TS source and crash at launch; devDependencies are bundled).`,
    );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const repoRoot = resolve(process.argv[2] ?? '.');
  const violations = [...packageDepViolations(repoRoot), ...desktopRuntimeDepViolations(repoRoot)];
  if (violations.length > 0) {
    console.error(`package dependency direction: ${violations.length} violation(s)`);
    for (const v of violations) console.error(`  - ${v}`);
    console.error('See docs/architecture.md "Dependency direction" (packages -> never apps/*).');
    process.exit(1);
  }
  console.log('package dependency direction: ok');
}
