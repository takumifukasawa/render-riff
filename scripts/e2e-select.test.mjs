// e2e-select.mjs (CS02): which e2e specs a `harness check --since` run needs. Pure selection logic
// plus the map file (apps/desktop/e2e/areas.json) checked against the real spec files. No Electron.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  e2eImporters,
  globToRegExp,
  loadAreas,
  selectE2eSpecs,
  formatSelection,
} from './e2e-select.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const e2eDir = join(root, 'apps/desktop/e2e');
const realSpecs = readdirSync(e2eDir)
  .filter((f) => f.endsWith('.spec.ts'))
  .sort();

// A small map so the rule tests do not depend on how the real map is drawn.
const map = {
  smoke: ['smoke-a.spec.ts', 'smoke-b.spec.ts'],
  all: ['apps/desktop/e2e/fixtures.ts', 'apps/desktop/playwright.config.ts', 'package-lock.json'],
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
  ],
};
const specs = [
  'smoke-a.spec.ts',
  'smoke-b.spec.ts',
  'inspector.spec.ts',
  'p401.spec.ts',
  'scene-doc.spec.ts',
  'other.spec.ts',
  'helper-user.spec.ts',
];
const sel = (changed, importers = {}) => selectE2eSpecs({ changed, specs, map, importers });

describe('selectE2eSpecs', () => {
  it('unmapped app source -> every spec', () => {
    const r = sel(['apps/desktop/src/renderer/src/host/render-host.ts']);
    expect(r.all).toBe(true);
    expect(r.reasons.join(' ')).toContain('apps/desktop/src/renderer/src/host/render-host.ts');
  });

  it('crates / unmapped package source -> every spec', () => {
    expect(sel(['crates/shader-compiler/src/lib.rs']).all).toBe(true);
    expect(sel(['packages/gpu-pass/src/pass.ts']).all).toBe(true);
  });

  it('only a spec changed -> smoke + that spec', () => {
    const r = sel(['apps/desktop/e2e/other.spec.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['other.spec.ts', 'smoke-a.spec.ts', 'smoke-b.spec.ts']);
  });

  it('inspector source -> the inspector area specs + smoke', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/EntityRows.tsx']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual([
      'inspector.spec.ts',
      'p401.spec.ts',
      'smoke-a.spec.ts',
      'smoke-b.spec.ts',
    ]);
    expect(r.reasons.join(' ')).toContain('inspector');
  });

  it('packages/scene source -> the scene area (union with other areas)', () => {
    const r = sel(['packages/scene/src/ops.ts', 'apps/desktop/src/renderer/src/inspector/x.ts']);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual([
      'inspector.spec.ts',
      'p401.spec.ts',
      'scene-doc.spec.ts',
      'smoke-a.spec.ts',
      'smoke-b.spec.ts',
    ]);
  });

  it('e2e fixture / Playwright config / lock file -> every spec', () => {
    expect(sel(['apps/desktop/e2e/fixtures.ts']).all).toBe(true);
    expect(sel(['apps/desktop/playwright.config.ts']).all).toBe(true);
    expect(sel(['package-lock.json']).all).toBe(true);
  });

  it('tests and docs only -> smoke only', () => {
    const r = sel([
      'apps/desktop/src/renderer/src/inspector/EntityRows.test.tsx',
      'packages/scene/src/ops.test.ts',
      'docs/handoff.md',
      'packages/scene/README.md',
      'scripts/check-raw-values.test.mjs',
    ]);
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['smoke-a.spec.ts', 'smoke-b.spec.ts']);
  });

  it('nothing changed -> smoke only', () => {
    expect(sel([]).specs).toEqual(['smoke-a.spec.ts', 'smoke-b.spec.ts']);
  });

  it('an e2e helper -> the specs that import it', () => {
    const r = sel(['apps/desktop/e2e/ui.ts'], {
      'apps/desktop/e2e/ui.ts': ['helper-user.spec.ts'],
    });
    expect(r.all).toBe(false);
    expect(r.specs).toEqual(['helper-user.spec.ts', 'smoke-a.spec.ts', 'smoke-b.spec.ts']);
  });

  it('a non-app file a spec imports (scripts/vsync.mjs) -> its importers', () => {
    const r = sel(['scripts/vsync.mjs'], { 'scripts/vsync.mjs': ['helper-user.spec.ts'] });
    expect(r.all).toBe(false);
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
    expect(r.specs).toEqual(['smoke-a.spec.ts', 'smoke-b.spec.ts']);
  });

  it('one unmapped file wins over mapped ones', () => {
    const r = sel([
      'apps/desktop/src/renderer/src/inspector/x.ts',
      'apps/desktop/src/main/index.ts',
    ]);
    expect(r.all).toBe(true);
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
  });
});

describe('formatSelection', () => {
  it('says how many of all were chosen and why', () => {
    const r = sel(['apps/desktop/src/renderer/src/inspector/x.ts']);
    const line = formatSelection(r, 92);
    expect(line).toMatch(/選んだ spec 4 本/);
    expect(line).toMatch(/全 92 本/);
    expect(line).toMatch(/inspector/);
    expect(formatSelection(sel(['apps/desktop/src/main/index.ts']), 92)).toMatch(/全 92 本を回す/);
  });
});

describe('the real map (apps/desktop/e2e/areas.json)', () => {
  const real = loadAreas(join(e2eDir, 'areas.json'));
  const mapped = new Set([...real.smoke, ...real.areas.flatMap((a) => a.specs)]);

  it('every spec file is in the smoke set or in an area', () => {
    const missing = realSpecs.filter((s) => !mapped.has(s));
    expect(
      missing,
      `これらの spec が apps/desktop/e2e/areas.json のどのエリアにも smoke にも無い。` +
        `spec が触る UI / コードのエリアの "specs" に足す（合うエリアが無ければエリアを足し、"paths" にその src の glob を書く）。` +
        `docs/decisions/0025-e2e-related-selection.md`,
    ).toEqual([]);
  });

  it('every spec the map names exists', () => {
    const stale = [...mapped].filter((s) => !realSpecs.includes(s));
    expect(stale, 'areas.json が存在しない spec を挙げている。消すか名前を直す。').toEqual([]);
  });

  it('every area path matches at least one tracked file', () => {
    const files = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).stdout.split(
      '\n',
    );
    const dead = real.areas.flatMap((a) =>
      a.paths
        .filter((p) => !files.some((f) => globToRegExp(p).test(f)))
        .map((p) => `${a.name}: ${p}`),
    );
    expect(
      dead,
      'areas.json の paths がどのファイルにも当たらない（移動・改名の跡）。今の場所に直す。',
    ).toEqual([]);
  });

  it('smoke is a few specs', () => {
    expect(real.smoke.length).toBeGreaterThan(0);
    expect(real.smoke.length).toBeLessThanOrEqual(5);
  });

  it('typical changes select a subset, unmapped core code selects all', () => {
    const importers = e2eImporters(root);
    const pick = (changed) => selectE2eSpecs({ changed, specs: realSpecs, map: real, importers });
    const insp = pick(['apps/desktop/src/renderer/src/inspector/EntityRows.tsx']);
    expect(insp.all).toBe(false);
    expect(insp.specs).toContain('inspector.spec.ts');
    expect(insp.specs.length).toBeLessThan(realSpecs.length / 2);
    expect(pick(['docs/handoff.md']).specs).toEqual([...real.smoke].sort());
    expect(pick(['apps/desktop/src/renderer/src/host/render-host.ts']).all).toBe(true);
    expect(pick(['apps/desktop/e2e/fixtures.ts']).all).toBe(true);
    expect(pick(['apps/desktop/e2e/run-check.sh']).all).toBe(true);
    expect(pick(['scripts/e2e-launch.mjs']).all).toBe(true);
    expect(pick(['apps/desktop/electron.vite.config.ts']).all).toBe(true);
    expect(pick(['sketches/default/main.glsl']).all).toBe(true);
  });

  it('TS01: script types, the F1 demo seed; protocol / engine-service stay all', () => {
    const importers = e2eImporters(root);
    const pick = (changed) => selectE2eSpecs({ changed, specs: realSpecs, map: real, importers });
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
    // other sketches/** (copied into every e2e project) and the engine hubs keep selecting everything
    expect(pick(['sketches/project.json']).all).toBe(true);
    expect(pick(['sketches/scenes/other.scene.json']).all).toBe(true);
    expect(pick(['apps/desktop/src/renderer/src/host/protocol.ts']).all).toBe(true);
    expect(pick(['apps/desktop/src/renderer/src/host/engine-service.ts']).all).toBe(true);
    for (const f of [
      'apps/desktop/e2e/fixtures.ts',
      'apps/desktop/playwright.config.ts',
      'apps/desktop/e2e/run-check.sh',
      'apps/desktop/package.json',
    ]) {
      expect(pick([f]).all, f).toBe(true);
    }
  });

  it('helpers imported by fixtures.ts reach every spec', () => {
    const importers = e2eImporters(root);
    const fixtureUsers = importers['apps/desktop/e2e/fixtures.ts'] ?? [];
    expect(fixtureUsers.length).toBeGreaterThan(realSpecs.length / 2);
    const src = readFileSync(join(e2eDir, 'fixtures.ts'), 'utf8');
    for (const m of src.matchAll(/from '\.\/([\w-]+)'/g)) {
      expect((importers[`apps/desktop/e2e/${m[1]}.ts`] ?? []).length).toBeGreaterThanOrEqual(
        fixtureUsers.length,
      );
    }
  });
});
