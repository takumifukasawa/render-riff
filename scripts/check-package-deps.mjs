#!/usr/bin/env node
// Dependency direction of packages/* (docs/architecture.md "Dependency direction"):
//  1. packages never import apps/* (no relative path out of the package, no @render-riff/desktop|ios|player);
//  2. a package imports only what its package.json declares (dependencies / peerDependencies;
//     devDependencies only from tests, examples and tools), plus `vitest` in tests;
//  3. packages marked `"renderRiff": { "env": "browser" }` use no `node:` builtins outside
//     tests / examples / tools (they must run in a browser);
//  4. packages listed in RUNTIME_ALLOWLIST depend at runtime only on the packages listed there
//     (the package graph, decision 0030 §2 / §4 C7).
//  5. (X1-7) apps/desktop `dependencies` (also optional / peer, RX1) lists no @render-riff/* package
//     (they are bundled: devDependencies).
//  6. (K1) standalone libraries (STANDALONE): only the listed workspaces use them (vernia-ui:
//     apps/ui-lab and, since DG5, apps/desktop; decisions 0038, 0041). vernia-ui now comes from npm, so the
//     rule "imports only react and its own files" applies only if it is a workspace again; its own
//     repository enforces that for the published package.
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
// F6-7: apps/player (the web player) is an app too: packages never depend on it
const APP_PKGS = new Set(['@render-riff/desktop', '@render-riff/ios', '@render-riff/player']);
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
  '@render-riff/timeline': ['@render-riff/scene', '@render-riff/doc-ops'],
  // G0a: generic JSON document ops and history shared by the timeline and the VFX effect files
  '@render-riff/doc-ops': [],
  // decision 0030 §2 / X1-6 (RX1): WebGPU types and the host <-> pass contract only; the timeline
  // clock fields are a structural copy, not an import of @render-riff/timeline
  '@render-riff/gpu-pass': [],
};

// K1 (decision 0038): libraries that will move to their own repository. `deps` = the only packages
// their library code may import (besides their own files); `consumers` = the only workspace
// directories that may import them.
export const STANDALONE = {
  'vernia-ui': { deps: ['react'], consumers: ['apps/ui-lab', 'apps/desktop'] },
};

// import ... from 'x' | export ... from 'x' | import 'x' | import('x') | import(`x`) | require('x')
// (run on comment-stripped text, so `import(/* @vite-ignore */ 'x')` matches too)
const SPEC_RE =
  /(?:^|[^.\w$])(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|[^.\w$])import\s*['"]([^'"]+)['"]|(?:^|[^.\w$])(?:import|require)\s*\(\s*(?:['"]([^'"]+)['"]|`([^`$]+)`)\s*\)/gm;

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

const REGEX_PREV = '(,=:[!&|?{};+-*%~^';
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw']);

/**
 * `src` without comments; string, template and regex literals are kept, so a `/*` or `//` inside
 * one hides nothing (same lexer as apps/desktop/src/renderer/src/host/import-graph.ts).
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== '`' && src[j] === '\n'))
        j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && regexAllowed(out)) {
      const end = regexEnd(src, i);
      out += src.slice(i, end);
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function regexAllowed(before) {
  const t = before.trimEnd();
  if (t === '') return true;
  if (REGEX_PREV.includes(t[t.length - 1])) return true;
  const w = /[A-Za-z_$][\w$]*$/.exec(t);
  return !!w && REGEX_WORDS.has(w[0]);
}

function regexEnd(src, start) {
  let inClass = false;
  for (let j = start + 1; j < src.length && src[j] !== '\n'; j++) {
    const ch = src[j];
    if (ch === '\\') j++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      let k = j + 1;
      while (k < src.length && /[a-z]/.test(src[k])) k++;
      return k;
    }
  }
  return start + 1;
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
    const browser = pj.renderRiff?.env === 'browser' || !!STANDALONE[pj.name];
    const standalone = STANDALONE[pj.name];
    const allow = RUNTIME_ALLOWLIST[pj.name] ?? standalone?.deps;
    if (allow && !standalone)
      for (const d of runtime)
        if (!allow.includes(d))
          violations.push(
            `${relative(root, join(dir, 'package.json'))}: ${pj.name} may depend only on ${allow.join(', ') || 'nothing'} at runtime (package graph, decision 0030 §2 / C7; scripts/check-package-deps.mjs RUNTIME_ALLOWLIST, docs/architecture.md); got ${d}. Move neutral data it needs into @render-riff/features (or the package it may read), or inject it through an interface the package declares.`,
          );
    if (standalone)
      for (const d of runtime)
        if (!standalone.deps.includes(d))
          violations.push(
            `${relative(root, join(dir, 'package.json'))}: ${pj.name} is a standalone library (decision 0038) and may depend only on ${standalone.deps.join(', ')} at runtime; got ${d}. Move the code it needs into packages/${name}/src, or let the caller pass it in (a prop or an argument).`,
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
        isTest || /^(examples|tools|scripts)\//.test(rel) || /(^|\/)vite(st)?\.config\./.test(rel);
      const src = stripComments(readFileSync(file, 'utf8'));
      for (const m of src.matchAll(SPEC_RE)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
        if (!spec) continue;
        const at = `${relative(root, file)}: import '${spec}'`;
        if (spec.startsWith('.') || spec.startsWith('/')) {
          const target = resolve(dirname(file), spec);
          if (target !== dir && !target.startsWith(dir + sep))
            violations.push(
              standalone
                ? `${at} leaves packages/${name}/ (${relative(root, target)}). ${pj.name} is a standalone library (decision 0038): it imports only its own files and ${standalone.deps.join(', ')}. Move the code into packages/${name}/src, or let the caller pass it in.`
                : `${at} leaves packages/${name}/ (${relative(root, target)}). Packages never import apps/* or another package by path: move the code into a package and depend on it by name.`,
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
        if (standalone && !isTest && !devOk && !standalone.deps.includes(p)) {
          violations.push(
            `${at}: ${pj.name} is a standalone library (decision 0038) and imports only ${standalone.deps.join(', ')} and its own files. Move the code into packages/${name}/src, or let the caller pass it in (a prop or an argument).`,
          );
          continue;
        }
        if (runtime.has(p)) continue;
        if (isTest && p === 'vitest') continue;
        if (devOk && dev.has(p)) continue;
        violations.push(
          dev.has(p)
            ? `${at}: ${p} is only a devDependency of packages/${name}; library code may import dependencies / peerDependencies only.`
            : allow && !allow.includes(p)
              ? `${at}: ${p} is outside the package graph of ${pj.name} (may depend only on ${allow.join(', ') || 'nothing'} at runtime; decision 0030 §2 / C7, RUNTIME_ALLOWLIST). Move neutral data it needs into @render-riff/features (or the package it may read), or inject it through an interface the package declares.`
              : `${at}: ${p} is not declared in packages/${name}/package.json. Declare it (and keep the dependency direction: packages never depend on apps/*).`,
        );
      }
    }
  }

  return violations;
}

/** The workspace directories (apps/*, packages/*, tools/*) with their package.json. */
function workspaceDirs(root) {
  const out = [];
  for (const top of ['apps', 'packages', 'tools']) {
    let names;
    try {
      names = readdirSync(join(root, top));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const dir = join(root, top, name);
      try {
        out.push({
          dir,
          rel: `${top}/${name}`,
          pj: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')),
        });
      } catch {
        // not a JS workspace
      }
    }
  }
  return out;
}

/**
 * K1: a standalone library (STANDALONE) is used only by its listed consumers: no other workspace
 * declares it or imports it by name or by a path into its directory.
 */
export function standaloneConsumerViolations(root) {
  const violations = [];
  const all = workspaceDirs(root);
  for (const [lib, { consumers }] of Object.entries(STANDALONE)) {
    const home = all.find((w) => w.pj.name === lib);
    const needles = [lib, ...(home ? [home.rel.split('/').pop()] : [])];
    const fix = `only ${consumers.join(', ')} may use ${lib} (decision 0038; scripts/check-package-deps.mjs STANDALONE). Remove the import, or, when this workspace is meant to use the library, add it to STANDALONE consumers together with a decision record.`;
    for (const w of all) {
      if (w.pj.name === lib || consumers.includes(w.rel)) continue;
      for (const field of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ])
        if (w.pj[field]?.[lib])
          violations.push(`${w.rel}/package.json: ${lib} is listed under ${field}; ${fix}`);
      for (const file of walk(w.dir)) {
        const raw = readFileSync(file, 'utf8');
        // an import of the library by name or by a path into its directory names one of these
        if (!needles.some((n) => raw.includes(n))) continue;
        const src = stripComments(raw);
        for (const m of src.matchAll(SPEC_RE)) {
          const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
          if (!spec) continue;
          const byName = pkgName(spec) === lib;
          const target = spec.startsWith('.') ? resolve(dirname(file), spec) : null;
          const byPath =
            !!home && !!target && (target === home.dir || target.startsWith(home.dir + sep));
          if (byName || byPath)
            violations.push(`${relative(root, file)}: import '${spec}'; ${fix}`);
        }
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
  return ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((field) =>
    Object.keys(pj[field] ?? {})
      .filter((d) => d.startsWith('@render-riff/'))
      .map(
        (d) =>
          `apps/desktop/package.json: ${d} is listed under ${field}; move it to devDependencies (electron-vite externalizes runtime dependencies, so main would import its raw TS source and crash at launch; devDependencies are bundled).`,
      ),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const repoRoot = resolve(process.argv[2] ?? '.');
  const violations = [
    ...packageDepViolations(repoRoot),
    ...desktopRuntimeDepViolations(repoRoot),
    ...standaloneConsumerViolations(repoRoot),
  ];
  if (violations.length > 0) {
    console.error(`package dependency direction: ${violations.length} violation(s)`);
    for (const v of violations) console.error(`  - ${v}`);
    console.error('See docs/architecture.md "Dependency direction" (packages -> never apps/*).');
    process.exit(1);
  }
  console.log('package dependency direction: ok');
}
