// e2e-select.mjs (CS02 / TS04, decisions 0025 and 0027): which e2e specs a `harness check --since`
// run needs. Pure selection logic, the import / type-only helpers on a temp repo, the map file
// (apps/desktop/e2e/areas.json) checked against the real files, and a replay of real task ranges.
// No Electron.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  e2eImporters,
  formatSelection,
  globToRegExp,
  loadAreas,
  parseImports,
  readScopeAreas,
  readScopePerf,
  resolveImport,
  selectE2eSpecs,
  selectForRepo,
  smokeOnlyWarning,
  typeOnlyChecker,
  valueImporterGraph,
} from './e2e-select.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const e2eDir = join(root, 'apps/desktop/e2e');
const realSpecs = readdirSync(e2eDir)
  .filter((f) => f.endsWith('.spec.ts'))
  .sort();

// A small map so the rule tests do not depend on how the real map is drawn.
const map = {
  smoke: ['smoke-a.spec.ts', 'smoke-b.spec.ts'],
  all: [
    'apps/desktop/e2e/fixtures.ts',
    'apps/desktop/playwright.config.ts',
    'package-lock.json',
    'apps/desktop/src/shared/build-flags.ts',
  ],
  neutral: ['**/*.md'],
  appCode: ['apps/desktop/**', 'packages/**', 'crates/**'],
  areas: [
    {
      name: 'inspector',
      paths: ['apps/desktop/src/renderer/src/inspector/**'],
      specs: ['inspector.spec.ts', 'p401.spec.ts'],
    },
    {
      name: 'scene',
      paths: ['packages/scene/**', 'apps/desktop/src/renderer/src/scene/**'],
      specs: ['scene-doc.spec.ts', 'inspector.spec.ts'],
    },
    {
      name: 'console',
      paths: ['apps/desktop/src/renderer/src/console/**'],
      specs: ['con.spec.ts'],
    },
  ],
  coreSets: {
    main: ['window-chrome.spec.ts'],
    output: ['play.spec.ts', 'window-split.spec.ts'],
    look: ['design-ref.spec.ts'],
  },
  compositionPoints: [
    { set: 'main', paths: ['apps/desktop/src/main/index.ts'] },
    { set: 'output', paths: ['apps/desktop/src/renderer/src/host/engine-service.ts'] },
    { set: 'look', paths: ['**/*.css'] },
  ],
  coreSetTriggers: [{ set: 'look', paths: ['apps/desktop/src/renderer/**/*.{tsx,css}'] }],
  typeOnlyExcept: ['apps/desktop/src/shared/channels.ts'],
};
const specs = [
  'smoke-a.spec.ts',
  'smoke-b.spec.ts',
  'inspector.spec.ts',
  'p401.spec.ts',
  'scene-doc.spec.ts',
  'con.spec.ts',
  'other.spec.ts',
  'helper-user.spec.ts',
  'window-chrome.spec.ts',
  'play.spec.ts',
  'window-split.spec.ts',
  'design-ref.spec.ts',
];
const SMOKE = ['smoke-a.spec.ts', 'smoke-b.spec.ts'];
const sel = (changed, opts = {}) => selectE2eSpecs({ changed, specs, map, ...opts });
// value importer graph for the rule tests: key is imported by the listed files
const graph = (edges) => (f) => edges[f] ?? [];

describe('selectE2eSpecs: kept rules', () => {
  it('only a spec changed -> smoke + that spec', () => {
    const r = sel(['apps/desktop/e2e/other.spec.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['other.spec.ts', ...SMOKE]);
    expect(r.warnings).toEqual([]);
  });

  it('inspector source -> the inspector area specs + smoke', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/inspector-model.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['inspector.spec.ts', 'p401.spec.ts', ...SMOKE]);
    expect(r.reasons.join(' ')).toContain('inspector');
  });

  it('packages/scene source -> the scene area (union with other areas)', () => {
    const r = sel(['packages/scene/src/ops.ts', 'apps/desktop/src/renderer/src/inspector/x.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['inspector.spec.ts', 'p401.spec.ts', 'scene-doc.spec.ts', ...SMOKE]);
  });

  it('e2e fixture / Playwright config / lock file / build-flags -> every spec', () => {
    expect(sel(['apps/desktop/e2e/fixtures.ts']).all).toBe(true);
    expect(sel(['apps/desktop/playwright.config.ts']).all).toBe(true);
    expect(sel(['package-lock.json']).all).toBe(true);
    expect(sel(['apps/desktop/src/shared/build-flags.ts']).all).toBe(true);
  });

  it('an `all` file wins over everything else', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/x.ts', 'package-lock.json'], {
      scopeAreas: ['console'],
    });
    expect(r.all).toBe(true);
    expect(r.specs).toEqual([...specs].sort());
  });

  it('tests and docs only -> smoke only, no warning', () => {
    const r = sel([
      'apps/desktop/src/renderer/src/inspector/EntityRows.test.tsx',
      'packages/scene/src/ops.test.ts',
      'docs/handoff.md',
      'packages/scene/README.md',
      'scripts/check-raw-values.test.mjs',
    ]);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(SMOKE);
    expect(r.warnings).toEqual([]);
  });

  it('nothing changed -> smoke only', () => {
    expect(sel([]).specs).toEqual(SMOKE);
  });

  it('an e2e helper -> the specs that import it', () => {
    const r = sel(['apps/desktop/e2e/ui.ts'], {
      importers: { 'apps/desktop/e2e/ui.ts': ['helper-user.spec.ts'] },
    });
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['helper-user.spec.ts', ...SMOKE]);
  });

  it('a non-app file a spec imports (scripts/vsync.mjs) -> its importers', () => {
    const r = sel(['scripts/vsync.mjs'], {
      importers: { 'scripts/vsync.mjs': ['helper-user.spec.ts'] },
    });
    expect(r.specs).toContain('helper-user.spec.ts');
  });

  it('a screenshot baseline -> its spec', () => {
    const r = sel(['apps/desktop/e2e/other.spec.ts-snapshots/a-darwin.png']);
    expect(r.specs).toContain('other.spec.ts');
  });

  it('allExcept: a file in `all` that an allExcept glob matches goes through the areas instead', () => {
    const m = {
      ...map,
      all: [...map.all, 'sketches/**'],
      allExcept: ['sketches/scenes/demo.scene.json'],
      areas: [
        ...map.areas,
        { name: 'demo seed', paths: ['sketches/scenes/demo.scene.json'], specs: ['demo.spec.ts'] },
      ],
    };
    const r = selectE2eSpecs({
      changed: ['sketches/scenes/demo.scene.json'],
      specs: [...specs, 'demo.spec.ts'],
      map: m,
    });
    expect(r.all).toBe(false);
    expect(r.specs).toContain('demo.spec.ts');
    expect(selectE2eSpecs({ changed: ['sketches/default/main.glsl'], specs, map: m }).all).toBe(
      true,
    );
  });

  it('a spec that no longer exists is not selected', () => {
    const r = sel(['apps/desktop/e2e/gone.spec.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(SMOKE);
  });
});

describe('selectE2eSpecs: unmapped app code (0027)', () => {
  it('a composition point -> its core set, no warning', () => {
    const r = sel(['apps/desktop/src/main/index.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual([...SMOKE, 'window-chrome.spec.ts'].sort());
    expect(r.warnings).toEqual([]);
    expect(r.reasons.join(' ')).toContain('core set: main');
    const out = sel(['apps/desktop/src/renderer/src/host/engine-service.ts']);
    expect(out.specs).toEqual(expect.arrayContaining(['play.spec.ts', 'window-split.spec.ts']));
  });

  it('neighbourhood: the areas of the direct value importers only (depth 1, TS07)', () => {
    const f = 'apps/desktop/src/renderer/src/host/util.ts';
    const mid = 'apps/desktop/src/renderer/src/host/mid.ts';
    const edges = {
      [f]: [mid, 'apps/desktop/src/renderer/src/scene/direct.ts'],
      [mid]: ['apps/desktop/src/renderer/src/inspector/two-up.ts'],
      'apps/desktop/src/renderer/src/inspector/two-up.ts': [
        'apps/desktop/src/renderer/src/console/three-up.ts',
      ],
    };
    const r = sel([f], { valueImportersOf: graph(edges) });
    expect(r.all).toBe(false);
    // scene (1 up) only; inspector (2 up, p401.spec) and console (3 up) are not selected
    expect(r.specs).toEqual(['inspector.spec.ts', 'scene-doc.spec.ts', ...SMOKE]);
    expect(r.reasons.join(' ')).toMatch(/import の近傍: .*scene/);
    expect(r.warnings).toEqual([]);
  });

  it('neighbourhood depth is a parameter: depth 2 adds the importers of the importers', () => {
    const f = 'apps/desktop/src/renderer/src/host/util.ts';
    const mid = 'apps/desktop/src/renderer/src/host/mid.ts';
    const edges = {
      [f]: [mid, 'apps/desktop/src/renderer/src/scene/direct.ts'],
      [mid]: ['apps/desktop/src/renderer/src/inspector/two-up.ts'],
    };
    const r = sel([f], { valueImportersOf: graph(edges), depth: 2 });
    // scene (1 up) and inspector (2 up)
    expect(r.specs).toEqual(['inspector.spec.ts', 'p401.spec.ts', 'scene-doc.spec.ts', ...SMOKE]);
  });

  it('neighbourhood skips test files that import the changed file', () => {
    const f = 'apps/desktop/src/renderer/src/host/util.ts';
    const r = sel([f], {
      valueImportersOf: graph({ [f]: ['apps/desktop/src/renderer/src/inspector/util.test.ts'] }),
    });
    expect(r.specs).toEqual(SMOKE);
    expect(r.warnings).toEqual([smokeOnlyWarning(f)]);
  });

  it('nothing matched -> smoke only + a warning naming the file', () => {
    const f = 'apps/desktop/src/renderer/src/host/lonely.ts';
    const r = sel([f]);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(SMOKE);
    expect(r.warnings).toEqual([
      `smoke only: ${f}. add it to an area in areas.json or to test_scope.areas`,
    ]);
    expect(r.reasons.join(' ')).toContain(`smoke だけ: ${f}`);
  });

  it('crates / unmapped package source with no importers -> smoke only + warning (not every spec)', () => {
    const r = sel(['crates/shader-compiler/src/lib.rs', 'packages/gpu-pass/src/pass.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(SMOKE);
    expect(r.warnings).toHaveLength(2);
  });

  it('an unmapped file a spec imports by value -> that spec, no warning', () => {
    const f = 'apps/desktop/src/shared/stage3-toggle.ts';
    const r = sel([f], { importers: { [f]: ['helper-user.spec.ts'] } });
    expect(r.specs).toEqual(['helper-user.spec.ts', ...SMOKE]);
    expect(r.warnings).toEqual([]);
  });

  it('type-only / constant-only files widen nothing (no neighbourhood, no warning)', () => {
    const f = 'apps/desktop/src/renderer/src/host/protocol.ts';
    const r = sel([f], {
      isTypeOnly: (x) => x === f,
      valueImportersOf: graph({ [f]: ['apps/desktop/src/renderer/src/inspector/a.ts'] }),
    });
    expect(r.specs).toEqual(SMOKE);
    expect(r.warnings).toEqual([]);
    expect(r.reasons.join(' ')).toContain('型・定数だけ');
  });

  it('typeOnlyExcept (shared/channels.ts) still widens through its importers', () => {
    const f = 'apps/desktop/src/shared/channels.ts';
    const r = sel([f], {
      isTypeOnly: () => true,
      valueImportersOf: graph({ [f]: ['apps/desktop/src/renderer/src/console/feeds.ts'] }),
    });
    expect(r.specs).toEqual(['con.spec.ts', ...SMOKE].sort());
  });

  it('a type-only file that an area maps still selects its area', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/types.ts'], { isTypeOnly: () => true });
    expect(r.specs).toEqual(['inspector.spec.ts', 'p401.spec.ts', ...SMOKE]);
  });

  it('renderer *.tsx / *.css (mapped or not) -> the look core set', () => {
    const mapped = sel(['apps/desktop/src/renderer/src/inspector/Inspector.tsx']);
    expect(mapped.specs).toEqual(
      ['design-ref.spec.ts', 'inspector.spec.ts', 'p401.spec.ts', ...SMOKE].sort(),
    );
    const css = sel(['apps/desktop/src/renderer/src/styles/vj-tokens.css']);
    expect(css.specs).toEqual(['design-ref.spec.ts', ...SMOKE].sort());
    expect(css.warnings).toEqual([]);
    // a test tsx does not count; a renderer .ts does not either
    expect(sel(['apps/desktop/src/renderer/src/inspector/Inspector.test.tsx']).specs).toEqual(
      SMOKE,
    );
    expect(sel(['apps/desktop/src/renderer/src/inspector/model.ts']).specs).not.toContain(
      'design-ref.spec.ts',
    );
  });
});

describe('selectE2eSpecs: declared scope (HARNESS_TASK_SCOPE areas)', () => {
  it('adds the declared areas to the diff selection (union, never drops)', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/x.ts'], { scopeAreas: ['console'] });
    expect(r.specs).toEqual(['con.spec.ts', 'inspector.spec.ts', 'p401.spec.ts', ...SMOKE].sort());
    expect(r.reasons.join(' ')).toContain('宣言したエリア: console');
  });

  it('an unknown area name -> a warning, not a failure', () => {
    const r = sel([], { scopeAreas: ['no such area', 'scene'] });
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['inspector.spec.ts', 'scene-doc.spec.ts', ...SMOKE].sort());
    expect(r.warnings).toEqual([expect.stringContaining('unknown area "no such area"')]);
  });
});

describe('selectE2eSpecs: timing (T, @perf) tests (TS10)', () => {
  // T tests run in a task check only when the task's scope says perf, or a changed file is in an
  // area marked `perf: true` or matches `perfPaths` (per-frame code outside the areas, timing helpers).
  const mapP = {
    ...map,
    areas: [
      ...map.areas,
      {
        name: 'post',
        paths: ['packages/render-graph/src/standard/post.ts'],
        specs: ['post.spec.ts'],
        perf: true,
      },
    ],
    perfPaths: [
      'apps/desktop/src/renderer/src/host/engine-service.ts',
      'scripts/vsync.mjs',
      'apps/desktop/e2e/frame-attribution.ts',
    ],
  };
  const selP = (changed, opts = {}) =>
    selectE2eSpecs({ changed, specs: [...specs, 'post.spec.ts'], map: mapP, ...opts });

  it('a change outside the per-frame paths -> no T', () => {
    const r = selP(['apps/desktop/src/renderer/src/inspector/x.ts']);
    expect(r.perf).toBe(false);
    expect(r.perfReasons).toEqual([]);
  });

  it('a change in an area marked perf -> T, with the area as the reason', () => {
    const r = selP(['packages/render-graph/src/standard/post.ts']);
    expect(r.perf).toBe(true);
    expect(r.perfReasons.join(' ')).toContain('post');
  });

  it('a change matching perfPaths (unmapped per-frame code, an e2e timing helper) -> T', () => {
    expect(selP(['apps/desktop/src/renderer/src/host/engine-service.ts']).perf).toBe(true);
    expect(selP(['apps/desktop/src/renderer/src/host/engine-service.test.ts']).perf).toBe(false);
    const e2eHelper = selP(['apps/desktop/e2e/frame-attribution.ts']);
    expect(e2eHelper.perf).toBe(true);
    expect(e2eHelper.perfReasons.join(' ')).toContain('apps/desktop/e2e/frame-attribution.ts');
  });

  it('the task scope says perf -> T, whatever changed', () => {
    const r = selP(['docs/x.md'], { scopePerf: true });
    expect(r.perf).toBe(true);
    expect(r.perfReasons.join(' ')).toContain('test_scope.perf');
  });

  it('a run of every spec still says whether T is in', () => {
    expect(selP(['package-lock.json']).all).toBe(true);
    expect(selP(['package-lock.json']).perf).toBe(false);
    const both = selP(['package-lock.json', 'scripts/vsync.mjs']);
    expect(both.all).toBe(true);
    expect(both.perf).toBe(true);
  });

  it('a map without perf keys -> never T', () => {
    expect(sel(['apps/desktop/src/renderer/src/host/engine-service.ts']).perf).toBe(false);
  });
});

describe('formatSelection', () => {
  it('says how many of all were chosen and why', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/x.ts']);
    const line = formatSelection(r, 92);
    expect(line).toMatch(/選んだ spec 4 本/);
    expect(line).toMatch(/全 92 本/);
    expect(line).toMatch(/inspector/);
    expect(formatSelection(sel(['package-lock.json']), 92)).toMatch(/全 92 本を回す/);
  });
});

describe('globToRegExp', () => {
  it('** spans folders, * does not, {a,b} alternates', () => {
    expect(globToRegExp('apps/**').test('apps/desktop/src/x.ts')).toBe(true);
    expect(globToRegExp('apps/*.ts').test('apps/desktop/x.ts')).toBe(false);
    expect(globToRegExp('apps/*.ts').test('apps/x.ts')).toBe(true);
    expect(globToRegExp('a/{b,c}.ts').test('a/c.ts')).toBe(true);
    expect(globToRegExp('**/*.md').test('README.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/a/b.md')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
    expect(globToRegExp('src/**/*.{tsx,css}').test('src/a/b/C.tsx')).toBe(true);
  });
});

describe('parseImports', () => {
  it('tells type-only imports from value imports', () => {
    const src = [
      "import type { A } from './a';",
      "import { type B, type C } from './b';",
      "import { type D, e } from './d';",
      "import f from './f';",
      "import './side-effect';",
      "export type { G } from './g';",
      "export * from './h';",
      "const i = await import('./i');",
      'import {\n  type J,\n  k,\n} from "./j";',
    ].join('\n');
    expect(parseImports(src)).toEqual([
      { spec: './a', typeOnly: true },
      { spec: './b', typeOnly: true },
      { spec: './d', typeOnly: false },
      { spec: './f', typeOnly: false },
      { spec: './side-effect', typeOnly: false },
      { spec: './g', typeOnly: true },
      { spec: './h', typeOnly: false },
      { spec: './i', typeOnly: false },
      { spec: './j', typeOnly: false },
    ]);
  });
});

describe('helpers on a temp repo', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'e2e-select-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(tmp, rel)), { recursive: true });
    writeFileSync(join(tmp, rel), text);
  };
  put('apps/desktop/src/shared/hooks.ts', 'export type Hook = { a: number };\n');
  put('apps/desktop/src/shared/toggle.ts', "export const TOGGLE = 'x';\n");
  put('apps/desktop/src/shared/util.ts', 'export function u() { return 1; }\n');
  put(
    'apps/desktop/src/renderer/src/a.ts',
    "import { u } from '@shared/util';\nimport type { Hook } from '@shared/hooks';\nimport { s } from '@render-riff/pkg/standard';\nexport const a = () => u() + s;\n",
  );
  put('apps/desktop/src/renderer/src/a.test.ts', "import { a } from './a';\n");
  put(
    'packages/pkg/package.json',
    JSON.stringify({
      name: '@render-riff/pkg',
      main: './src/index.ts',
      exports: { '.': './src/index.ts', './standard': './src/std/index.ts' },
    }),
  );
  put('packages/pkg/src/index.ts', "export * from './std';\n");
  put('packages/pkg/src/std/index.ts', 'export const s = 1;\n');
  put(
    'apps/desktop/e2e/helper.ts',
    "import { TOGGLE } from '../src/shared/toggle';\nimport type { Hook } from '../src/shared/hooks';\nexport const h = TOGGLE;\n",
  );
  put('apps/desktop/e2e/one.spec.ts', "import { h } from './helper';\n");
  put('apps/desktop/e2e/two.spec.ts', "import type { Hook } from '../src/shared/hooks';\n");
  put(
    'apps/desktop/src/shared/types-and-consts.ts',
    [
      "import type { Hook } from './hooks';",
      'export interface I { h: Hook }',
      'export type T = 1 | 2;',
      "export const NAMES = ['a', 'b'] as const;",
      'export const LIMITS = { max: -1, on: true, none: null } satisfies Record<string, unknown>;',
      "export type { Hook } from './hooks';",
    ].join('\n'),
  );
  put('apps/desktop/src/shared/with-fn.ts', 'export type T = 1;\nexport const f = () => 1;\n');
  put('apps/desktop/src/shared/with-side.ts', "import './x';\nexport type T = 1;\n");
  put('apps/desktop/src/shared/with-let.ts', 'export let n = 1;\n');
  put('apps/desktop/src/shared/with-call.ts', 'export const n = Number(1);\n');
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('resolveImport: relative, @shared, @render-riff package exports', () => {
    const from = 'apps/desktop/src/renderer/src/a.ts';
    expect(resolveImport(tmp, from, '@shared/util')).toBe('apps/desktop/src/shared/util.ts');
    expect(resolveImport(tmp, from, '@render-riff/pkg/standard')).toBe(
      'packages/pkg/src/std/index.ts',
    );
    expect(resolveImport(tmp, from, '@render-riff/pkg')).toBe('packages/pkg/src/index.ts');
    expect(resolveImport(tmp, from, 'react')).toBe(null);
  });

  it('e2eImporters counts value imports only (through helpers)', () => {
    const imp = e2eImporters(tmp);
    expect(imp['apps/desktop/src/shared/toggle.ts']).toEqual(['one.spec.ts']);
    expect(imp['apps/desktop/e2e/helper.ts']).toEqual(['one.spec.ts']);
    expect(imp['apps/desktop/src/shared/hooks.ts']).toBeUndefined();
  });

  it('valueImporterGraph: production value importers, no tests, no type edges', () => {
    const g = valueImporterGraph(tmp);
    expect(g('apps/desktop/src/shared/util.ts')).toEqual(['apps/desktop/src/renderer/src/a.ts']);
    expect(g('packages/pkg/src/std/index.ts')).toEqual([
      'apps/desktop/src/renderer/src/a.ts',
      'packages/pkg/src/index.ts',
    ]);
    expect(g('apps/desktop/src/shared/hooks.ts')).toEqual([]);
    expect(g('apps/desktop/src/renderer/src/a.ts')).toEqual([]); // only a.test.ts imports it
  });

  it('typeOnlyChecker: types, type imports / exports and literal consts only', () => {
    const check = typeOnlyChecker(tmp);
    expect(check('apps/desktop/src/shared/hooks.ts')).toBe(true);
    expect(check('apps/desktop/src/shared/toggle.ts')).toBe(true);
    expect(check('apps/desktop/src/shared/types-and-consts.ts')).toBe(true);
    expect(check('apps/desktop/src/shared/util.ts')).toBe(false);
    expect(check('apps/desktop/src/shared/with-fn.ts')).toBe(false);
    expect(check('apps/desktop/src/shared/with-side.ts')).toBe(false);
    expect(check('apps/desktop/src/shared/with-let.ts')).toBe(false);
    expect(check('apps/desktop/src/shared/with-call.ts')).toBe(false);
    expect(check('apps/desktop/src/shared/missing.ts')).toBe(false);
  });

  it('readScopeAreas: `areas` (or test_scope.areas) of the scope file; none -> []', () => {
    put('scope-a.json', JSON.stringify({ task: 'T1', paths: ['x/**'], areas: ['inspector'] }));
    put('scope-b.json', JSON.stringify({ test_scope: { areas: ['console'] } }));
    put('scope-c.json', JSON.stringify({ task: 'T1', paths: ['x/**'] }));
    expect(readScopeAreas(join(tmp, 'scope-a.json'))).toEqual(['inspector']);
    expect(readScopeAreas(join(tmp, 'scope-b.json'))).toEqual(['console']);
    expect(readScopeAreas(join(tmp, 'scope-c.json'))).toEqual([]);
    expect(readScopeAreas(join(tmp, 'missing.json'))).toEqual([]);
    expect(readScopeAreas(undefined)).toEqual([]);
  });

  it('readScopePerf: test_scope.perf (or perf) is true; anything else -> false', () => {
    put('scope-p1.json', JSON.stringify({ test_scope: { perf: true } }));
    put('scope-p2.json', JSON.stringify({ perf: true, areas: [] }));
    put('scope-p3.json', JSON.stringify({ test_scope: { perf: 'yes', areas: ['x'] } }));
    expect(readScopePerf(join(tmp, 'scope-p1.json'))).toBe(true);
    expect(readScopePerf(join(tmp, 'scope-p2.json'))).toBe(true);
    expect(readScopePerf(join(tmp, 'scope-p3.json'))).toBe(false);
    expect(readScopePerf(join(tmp, 'missing.json'))).toBe(false);
    expect(readScopePerf(undefined)).toBe(false);
  });

  it('CLI --perf-only: one line perf | noperf and the reason; scope from HARNESS_TASK_SCOPE', () => {
    put('scope-cli-perf.json', JSON.stringify({ test_scope: { perf: true } }));
    const run = (args, scope) =>
      spawnSync(process.execPath, [join(root, 'scripts/e2e-select.mjs'), '--perf-only', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HARNESS_TASK_SCOPE: scope ?? '' },
      });
    const no = run(['docs/README.md']);
    expect(no.status).toBe(0);
    expect(no.stdout.trim().split('\n')[0]).toBe('noperf');
    const yes = run(['docs/README.md'], join(tmp, 'scope-cli-perf.json'));
    expect(yes.stdout.trim().split('\n')[0]).toBe('perf');
    expect(run(['scripts/vsync.mjs']).stdout.split('\n')[0]).toBe('perf');
  });

  it('CLI: SUBSET / summary / spec lines on stdout, warnings on stderr, scope from HARNESS_TASK_SCOPE', () => {
    put('scope-cli.json', JSON.stringify({ areas: ['console', 'nope'] }));
    const r = spawnSync(
      process.execPath,
      [join(root, 'scripts/e2e-select.mjs'), 'apps/desktop/src/renderer/src/host/no-such-file.ts'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HARNESS_TASK_SCOPE: join(tmp, 'scope-cli.json') },
      },
    );
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines[0]).toBe('SUBSET noperf');
    expect(lines[1]).toMatch(/^e2e: 選んだ spec \d+ 本/);
    for (const l of lines.slice(2)) expect(l).toMatch(/^e2e\/[\w.-]+\.spec\.ts$/);
    expect(lines).toContain('e2e/scene-refused.spec.ts'); // an area 'console' spec
    expect(r.stderr).toContain('smoke only: apps/desktop/src/renderer/src/host/no-such-file.ts');
    expect(r.stderr).toContain('unknown area "nope"');
  });
});

describe('the real map (apps/desktop/e2e/areas.json)', () => {
  const real = loadAreas(join(e2eDir, 'areas.json'));
  const mapped = new Set([...real.smoke, ...real.areas.flatMap((a) => a.specs)]);
  const tracked = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean);
  const pick = (changed, scopeAreas = []) => selectForRepo(root, changed, { scopeAreas }).result;

  it('every Curve editor source file is mapped to the timeline area itself, not through its importers (RC3 L5)', () => {
    const area = real.areas.find((a) => a.name === 'timeline');
    const res = area.paths.map((g) => globToRegExp(g));
    const ce = tracked.filter(
      (f) =>
        /^apps\/desktop\/src\/renderer\/src\/timeline\/(curve-|curves-|gesture-curves|tangent-commands|key-menu|edit-|use-lane-edit|lane-draw|view-model|TimelineCurves|TimelineDetail|TimelineEditBar)[^/]*\.tsx?$/.test(
          f,
        ) &&
        !/\.(test|bench\.test)\.tsx?$/.test(f) &&
        !/fixtures\.ts$/.test(f),
    );
    expect(ce.length).toBeGreaterThan(15);
    const unmapped = ce.filter((f) => !res.some((re) => re.test(f)));
    expect(unmapped, 'areas.json の timeline エリアの paths に足す').toEqual([]);
    for (const f of [
      'apps/desktop/src/renderer/src/kit/TimelineModeToggle.tsx',
      'apps/desktop/src/renderer/src/kit/TimelineCanvas.tsx',
      'apps/desktop/src/renderer/src/kit/TrackRow.tsx',
    ]) {
      expect(pick([f]).specs, `${f} selects timeline-curves.spec.ts`).toContain(
        'timeline-curves.spec.ts',
      );
    }
  });

  it('every spec file is in the smoke set or in an area', () => {
    const missing = realSpecs.filter((s) => !mapped.has(s));
    expect(
      missing,
      `これらの spec が apps/desktop/e2e/areas.json のどのエリアにも smoke にも無い。` +
        `spec が触る UI / コードのエリアの "specs" に足す（合うエリアが無ければエリアを足し、"paths" にその src の glob を書く）。` +
        `docs/decisions/0025-e2e-related-selection.md`,
    ).toEqual([]);
  });

  it('every spec the map names exists (areas and core sets)', () => {
    const named = [...mapped, ...Object.values(real.coreSets).flat()];
    const stale = named.filter((s) => !realSpecs.includes(s));
    expect(stale, 'areas.json が存在しない spec を挙げている。消すか名前を直す。').toEqual([]);
  });

  it('every area / composition point / trigger path matches at least one tracked file', () => {
    const groups = [
      ...real.areas.map((a) => [a.name, a.paths]),
      ...real.compositionPoints.map((p) => [`compositionPoints ${p.set}`, p.paths]),
      ...real.coreSetTriggers.map((p) => [`coreSetTriggers ${p.set}`, p.paths]),
      ['typeOnlyExcept', real.typeOnlyExcept],
    ];
    const dead = groups.flatMap(([name, paths]) =>
      paths
        .filter((p) => !tracked.some((f) => globToRegExp(p).test(f)))
        .map((p) => `${name}: ${p}`),
    );
    expect(
      dead,
      'areas.json の paths がどのファイルにも当たらない（移動・改名の跡）。今の場所に直す。',
    ).toEqual([]);
  });

  it('every core set a composition point or trigger names exists', () => {
    const names = [...real.compositionPoints, ...real.coreSetTriggers].map((p) => p.set);
    expect(names.filter((n) => !real.coreSets[n])).toEqual([]);
  });

  it('every src file an `all` file imports by value is itself in `all` (build config reads it)', () => {
    const isAll = (f) =>
      real.all.some((g) => globToRegExp(g).test(f)) &&
      !real.allExcept.some((g) => globToRegExp(g).test(f));
    const start = tracked.filter((f) => isAll(f) && /\.(ts|tsx|mts|mjs|js)$/.test(f));
    const seen = new Set();
    const stack = [...start];
    const missing = [];
    while (stack.length) {
      const f = stack.pop();
      let src;
      try {
        src = readFileSync(join(root, f), 'utf8');
      } catch {
        continue;
      }
      for (const { spec, typeOnly } of parseImports(src)) {
        if (typeOnly) continue;
        const to = resolveImport(root, f, spec);
        if (!to || seen.has(to) || !/^(apps\/desktop\/src|packages)\//.test(to)) continue;
        seen.add(to);
        if (!isAll(to)) missing.push(`${to} (imported by ${f})`);
        stack.push(to);
      }
    }
    expect(seen.has('apps/desktop/src/shared/build-flags.ts')).toBe(true);
    expect(
      missing,
      'ビルド設定・e2e 基盤が値で import する src のファイルが areas.json の all に無い。all に足す（決定 0027）。',
    ).toEqual([]);
  });

  it('smoke is a few specs', () => {
    expect(real.smoke.length).toBeGreaterThan(0);
    expect(real.smoke.length).toBeLessThanOrEqual(5);
  });

  it('typical changes select a subset; e2e infra and build-flags select all', () => {
    const insp = pick(['apps/desktop/src/renderer/src/inspector/inspector-model.ts']);
    expect(insp.all).toBe(false);
    expect(insp.specs).toContain('inspector.spec.ts');
    expect(insp.specs.length).toBeLessThan(realSpecs.length / 2);
    expect(pick(['docs/handoff.md']).specs).toEqual([...real.smoke].sort());
    for (const f of [
      'apps/desktop/e2e/fixtures.ts',
      'apps/desktop/e2e/run-check.sh',
      'scripts/e2e-launch.mjs',
      'apps/desktop/electron.vite.config.ts',
      'apps/desktop/playwright.config.ts',
      'apps/desktop/package.json',
      'apps/desktop/src/shared/build-flags.ts',
      'sketches/default/main.glsl',
      'sketches/project.json',
      'sketches/scenes/other.scene.json',
    ]) {
      expect(pick([f]).all, f).toBe(true);
    }
  });

  it('a new version of app-mcp-bridge selects the API specs (S2c)', () => {
    const api = real.areas.find((a) => a.name === 'MCP / API').specs;
    expect(api).toContain('api-bridge.spec.ts');
    // where the version is written: the lock file and the app's manifest select every spec
    for (const f of ['package-lock.json', 'apps/desktop/package.json', 'tools/rr-mcp/package.json'])
      expect(pick([f]).specs, f).toEqual(expect.arrayContaining(api));
  });

  it('composition points select their core set, not every spec', () => {
    const main = pick(['apps/desktop/src/main/index.ts']);
    expect(main.all).toBe(false);
    expect(main.specs).toEqual(expect.arrayContaining(real.coreSets.main));
    const editor = pick(['apps/desktop/src/renderer/src/App.tsx']);
    expect(editor.specs).toEqual(
      expect.arrayContaining([...real.coreSets.editor, ...real.coreSets.look]),
    );
    const out = pick(['apps/desktop/src/renderer/src/host/engine-service.ts']);
    expect(out.all).toBe(false);
    expect(out.specs).toEqual(expect.arrayContaining(real.coreSets.output));
    expect(out.specs.length).toBeLessThan(realSpecs.length);
  });

  it('protocol.ts / preload-api.ts / channels.ts are type-only / constant-only (smoke; TS08: channels.contract.test.ts guards it)', () => {
    for (const f of [
      'apps/desktop/src/renderer/src/host/protocol.ts',
      'apps/desktop/src/shared/preload-api.ts',
      'apps/desktop/src/shared/channels.ts',
    ]) {
      const r = pick([f]);
      expect(r.all, f).toBe(false);
      expect(r.specs, f).toEqual([...real.smoke].sort());
      expect(r.warnings, f).toEqual([]);
    }
    expect(real.typeOnlyExcept).toEqual([]);
  });

  it('TS05b: engine-service feature files select their area; context.ts the output core set', () => {
    const area = (name) => real.areas.find((a) => a.name === name).specs;
    const engineService = 'apps/desktop/src/renderer/src/host/engine-service';
    for (const [f, specs] of [
      [`${engineService}/play.ts`, area('play / restart')],
      [`${engineService}/scripts.ts`, area('scripts runner')],
      [`${engineService}/params.ts`, area('post / grade')],
      [`${engineService}/context.ts`, real.coreSets.output],
    ]) {
      const r = pick([f]);
      expect(r.all, f).toBe(false);
      expect(r.warnings, f).toEqual([]);
      expect(r.specs, f).toEqual([...new Set([...real.smoke, ...specs])].sort());
    }
  });

  it('TS01: script types and the F1 demo seed select a subset', () => {
    const types = pick([
      'apps/desktop/resources/script-types/core/index.d.ts',
      'apps/desktop/resources/script-types/modules/midi.d.ts',
    ]);
    expect(types.all).toBe(false);
    expect(types.specs).toEqual(
      expect.arrayContaining(['project-scripts.spec.ts', 'f1-demo.spec.ts']),
    );
    for (const f of [
      'sketches/scenes/f1-demo.scene.json',
      'sketches/scripts/f1-demo/midi-mover.ts',
    ]) {
      const r = pick([f]);
      expect(r.all, f).toBe(false);
      expect(r.specs, f).toContain('f1-demo.spec.ts');
      expect(r.specs.length, f).toBeLessThanOrEqual(real.smoke.length + 1);
    }
    expect(pick(['sketches/scripts/f1-demo/README.md']).all).toBe(false); // docs: neutral
  });

  it('declared areas add their specs to the real selection', () => {
    const r = pick(['docs/handoff.md'], ['console', 'no such area']);
    const consoleSpecs = real.areas.find((a) => a.name === 'console').specs;
    expect(r.specs).toEqual(expect.arrayContaining(consoleSpecs));
    expect(r.warnings).toHaveLength(1);
  });

  it('TS10: the per-frame areas are marked perf, and every perf area / perfPaths glob matches a file', () => {
    const perfAreas = real.areas.filter((a) => a.perf === true).map((a) => a.name);
    expect(perfAreas).toEqual(
      expect.arrayContaining(['frame-debugger', 'post / grade', 'hud / stage-3 vfx lanes']),
    );
    expect(real.perfPaths.length).toBeGreaterThan(0);
    for (const g of real.perfPaths) {
      const re = globToRegExp(g);
      expect(
        tracked.some((f) => re.test(f)),
        `perfPaths glob matches no file: ${g}`,
      ).toBe(true);
    }
    // the output composition point (render host, stage-3 runtime) turns T on
    expect(pick(['apps/desktop/src/renderer/src/host/render-host.ts']).perf).toBe(true);
    expect(pick(['apps/desktop/src/renderer/src/stage3/stage3-runtime.ts']).perf).toBe(true);
    expect(pick(['apps/desktop/src/renderer/src/inspector/Inspector.tsx']).perf).toBe(false);
  });

  it('TS10: the timing tests carry the @perf / @timing tag (perf-check.sh and the T mode filter by it)', () => {
    const tagged = realSpecs.filter((f) =>
      / @(perf|timing)'/.test(readFileSync(join(e2eDir, f), 'utf8')),
    );
    expect(tagged).toEqual(
      expect.arrayContaining([
        'frame-debugger.spec.ts',
        'grade.spec.ts',
        'post.spec.ts',
        'restart.spec.ts',
        'scene-gizmos-rf02.spec.ts',
        'scene-gizmos-rf04.spec.ts',
        'scene-tab.spec.ts',
        'window-split.spec.ts',
      ]),
    );
  });

  it('helpers imported by fixtures.ts reach every spec', () => {
    const importers = e2eImporters(root);
    const fixtureUsers = importers['apps/desktop/e2e/fixtures.ts'] ?? [];
    expect(fixtureUsers.length).toBeGreaterThan(realSpecs.length / 2);
    const src = readFileSync(join(e2eDir, 'fixtures.ts'), 'utf8');
    for (const m of src.matchAll(/^import \{[^}]*\} from '\.\/([\w-]+)'/gm)) {
      if (/^import \{\s*(type\s+[^,}]+,?\s*)+\}/.test(m[0])) continue;
      expect((importers[`apps/desktop/e2e/${m[1]}.ts`] ?? []).length).toBeGreaterThanOrEqual(
        fixtureUsers.length,
      );
    }
  });
});

// Replay over real task ranges on this branch (TS02 draft rev. 3, §2.4 "slice C"): the changed files
// of each range, selected with today's map and graph. Skipped when the commits are not in the clone.
describe('replay: slice C task ranges', () => {
  const has = (sha) =>
    spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: root }).status === 0;
  const changedIn = (range) =>
    spawnSync('git', ['diff', '--name-only', range], { cwd: root, encoding: 'utf8' })
      .stdout.split('\n')
      .filter(Boolean);
  const real = loadAreas(join(e2eDir, 'areas.json'));
  const areaSpecs = (...names) => names.flatMap((n) => real.areas.find((a) => a.name === n).specs);
  const cases = [
    // SC03: MIDI debug keymap (game view, inspector, midi, engine-service, protocol)
    ['3a45be5', '7fb9bd7f', ['show deck / midi', 'inspector', 'game view'], 40],
    // SC04b: VFX lanes take bursts (script output, stage3-runtime, packages/scene, packages/vfx)
    ['3a45be5', '23e3150f', ['scripts runner', 'scene ops / packages/scene'], 55],
    // SC04: script modules in the inspector (also changes shared/channels.ts)
    [
      '51be0a6',
      'db0f50a9',
      ['scripts runner', 'inspector', 'scene view / gizmo'],
      realSpecs.length,
    ],
  ];
  for (const [a, b, areas, max] of cases) {
    it.skipIf(!has(a) || !has(b))(`${a}..${b}: a subset with ${areas.join(', ')}`, () => {
      const r = selectForRepo(root, changedIn(`${a}..${b}`)).result;
      expect(r.all).toBe(false);
      expect(r.specs.length).toBeLessThan(realSpecs.length);
      expect(r.specs.length).toBeLessThanOrEqual(max);
      expect(r.specs).toEqual(expect.arrayContaining(areaSpecs(...areas)));
      expect(r.specs).toEqual(expect.arrayContaining(real.smoke));
    });
  }
});
