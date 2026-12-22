// X1-3 (decision 0030 §2 / §4 C7): the package graph. `packageDepViolations` reports a runtime
// dependency outside a package's RUNTIME_ALLOWLIST entry (features -> params, scene only; scene and
// params depend on nothing; render-graph may read the catalogue), plus the older rules (no apps/*,
// declared dependencies only).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  desktopRuntimeDepViolations,
  packageDepViolations,
  RUNTIME_ALLOWLIST,
  standaloneConsumerViolations,
  STANDALONE,
} from './check-package-deps.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A repo with one package per entry: `{ dir: { name, dependencies, src } }`. */
function repo(pkgs) {
  const root = mkdtempSync(join(tmpdir(), 'pkg-deps-'));
  roots.push(root);
  for (const [dir, p] of Object.entries(pkgs)) {
    mkdirSync(join(root, 'packages', dir, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'packages', dir, 'package.json'),
      JSON.stringify({ name: p.name, dependencies: p.dependencies ?? {} }),
    );
    writeFileSync(join(root, 'packages', dir, 'src', 'index.ts'), p.src ?? 'export {};\n');
  }
  return root;
}

describe('apps are never a package dependency (F6-7: apps/player)', () => {
  it('fails a package that imports or declares @render-riff/player', () => {
    const root = repo({
      sc: {
        name: '@render-riff/scene',
        dependencies: { '@render-riff/player': '*' },
        src: "import { bootPlayer } from '@render-riff/player';\nexport { bootPlayer };\n",
      },
    });
    const v = packageDepViolations(root);
    expect(v.some((l) => l.includes('depends on app package @render-riff/player'))).toBe(true);
    expect(v.some((l) => l.includes("import '@render-riff/player'") && l.includes('apps/*'))).toBe(
      true,
    );
  });
});

describe('RUNTIME_ALLOWLIST (C7)', () => {
  it('declares the graph of decision 0030 §2 (0011 #22 amended)', () => {
    expect(RUNTIME_ALLOWLIST['@render-riff/features']).toEqual([
      '@render-riff/params',
      '@render-riff/scene',
    ]);
    expect(RUNTIME_ALLOWLIST['@render-riff/scene']).toEqual([]);
    expect(RUNTIME_ALLOWLIST['@render-riff/params']).toEqual([]);
    expect(RUNTIME_ALLOWLIST['@render-riff/render-graph']).toEqual([
      '@render-riff/gpu-pass',
      '@render-riff/features',
    ]);
    for (const p of ['@render-riff/vfx', '@render-riff/field'])
      expect(RUNTIME_ALLOWLIST[p]).toContain('@render-riff/features');
    // RX1: gpu-pass (WebGPU types + the host <-> pass contract) depends on nothing
    expect(RUNTIME_ALLOWLIST['@render-riff/gpu-pass']).toEqual([]);
  });

  it('fails any runtime dependency of gpu-pass (RX1)', () => {
    const root = repo({
      gp: { name: '@render-riff/gpu-pass', dependencies: { '@render-riff/timeline': '*' } },
    });
    const v = packageDepViolations(root);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('@render-riff/gpu-pass may depend only on nothing');
    expect(v[0]).toContain('got @render-riff/timeline');
  });

  it('an undeclared import outside the allowlist names C7, not "Declare it" (RX1, L8)', () => {
    const root = repo({
      features: {
        name: '@render-riff/features',
        dependencies: { '@render-riff/scene': '*' },
        src: "import { FREE_LAYOUT } from '@render-riff/vfx';\nexport const y = FREE_LAYOUT;\n",
      },
    });
    const v = packageDepViolations(root);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain(
      '@render-riff/vfx is outside the package graph of @render-riff/features',
    );
    expect(v[0]).not.toContain('Declare it');
    expect(v[0]).toContain('Move neutral data it needs into @render-riff/features');
  });

  it('sees template-literal / commented dynamic imports, and a /* inside a string hides nothing (RX1, L1 / L2)', () => {
    const root = repo({
      features: {
        name: '@render-riff/features',
        dependencies: { '@render-riff/scene': '*' },
        src: [
          "const glob = 'src/*';",
          "import { X } from '@render-riff/params';",
          '/** doc */',
          'void import(`@render-riff/field`);',
          "void import(/* @vite-ignore */ '@render-riff/timeline');",
          'export const y = [glob, X];',
          '',
        ].join('\n'),
      },
    });
    const v = packageDepViolations(root).join('\n');
    expect(v).toContain("import '@render-riff/params'");
    expect(v).toContain("import '@render-riff/field'");
    expect(v).toContain("import '@render-riff/timeline'");
  });

  it('accepts features -> params, scene', () => {
    const root = repo({
      features: {
        name: '@render-riff/features',
        dependencies: { '@render-riff/params': '*', '@render-riff/scene': '*' },
        src: "import { x } from '@render-riff/scene';\nexport const y = x;\n",
      },
    });
    expect(packageDepViolations(root)).toEqual([]);
  });

  it('fails features -> gpu-pass with the rule and the fix', () => {
    const root = repo({
      features: {
        name: '@render-riff/features',
        dependencies: { '@render-riff/scene': '*', '@render-riff/gpu-pass': '*' },
      },
    });
    const v = packageDepViolations(root);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('@render-riff/features may depend only on');
    expect(v[0]).toContain('got @render-riff/gpu-pass');
    expect(v[0]).toContain('decision 0030');
  });

  it('fails any runtime dependency of scene', () => {
    const root = repo({
      scene: { name: '@render-riff/scene', dependencies: { '@render-riff/params': '*' } },
    });
    expect(packageDepViolations(root).join('\n')).toContain('got @render-riff/params');
  });

  it('accepts render-graph -> features, still fails render-graph -> vfx', () => {
    const ok = repo({
      rg: {
        name: '@render-riff/render-graph',
        dependencies: { '@render-riff/gpu-pass': '*', '@render-riff/features': '*' },
      },
    });
    expect(packageDepViolations(ok)).toEqual([]);
    const bad = repo({
      rg: { name: '@render-riff/render-graph', dependencies: { '@render-riff/vfx': '*' } },
    });
    expect(packageDepViolations(bad).join('\n')).toContain('got @render-riff/vfx');
  });

  it('still fails an undeclared import', () => {
    const root = repo({
      features: {
        name: '@render-riff/features',
        src: "import { x } from '@render-riff/scene';\nexport const y = x;\n",
      },
    });
    expect(packageDepViolations(root).join('\n')).toContain(
      '@render-riff/scene is not declared in packages/features/package.json',
    );
  });
});

// X1-7: electron-vite externalizes every runtime `dependencies` entry of apps/desktop for main, so a
// workspace package listed there is imported as raw TS source and main crashes at launch.
describe('desktopRuntimeDepViolations (X1-7)', () => {
  function desktop(pj) {
    const root = mkdtempSync(join(tmpdir(), 'desk-deps-'));
    roots.push(root);
    mkdirSync(join(root, 'apps', 'desktop'), { recursive: true });
    writeFileSync(join(root, 'apps', 'desktop', 'package.json'), JSON.stringify(pj));
    return root;
  }
  it('is empty when workspace packages are devDependencies only', () => {
    const root = desktop({
      dependencies: { react: '^19' },
      devDependencies: { '@render-riff/scene': '*' },
    });
    expect(desktopRuntimeDepViolations(root)).toEqual([]);
  });
  it('flags every @render-riff/* package in dependencies, with the fix', () => {
    const root = desktop({ dependencies: { '@render-riff/scene': '*', react: '^19' } });
    const v = desktopRuntimeDepViolations(root);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('@render-riff/scene');
    expect(v[0]).toContain('move it to devDependencies');
    expect(v[0]).toContain('electron-vite externalizes runtime dependencies');
  });
  it('also flags optionalDependencies / peerDependencies (RX1, L8)', () => {
    const root = desktop({
      optionalDependencies: { '@render-riff/vfx': '*' },
      peerDependencies: { '@render-riff/field': '*' },
    });
    const v = desktopRuntimeDepViolations(root);
    expect(v).toHaveLength(2);
    expect(v[0]).toContain('@render-riff/vfx is listed under optionalDependencies');
    expect(v[1]).toContain('@render-riff/field is listed under peerDependencies');
  });
  it('passes when there is no apps/desktop', () => {
    const root = mkdtempSync(join(tmpdir(), 'desk-none-'));
    roots.push(root);
    expect(desktopRuntimeDepViolations(root)).toEqual([]);
  });
});

describe('standalone library vernia-ui (K1, decision 0038)', () => {
  const LIB = 'vernia-ui';
  /** vernia-ui with `src` and the given apps: `{ dir: { name, deps, src } }` */
  function withRiff(src, apps = {}) {
    const root = repo({
      'vernia-ui': { name: LIB, src },
      params: { name: '@render-riff/params' },
    });
    const pj = JSON.parse(
      readFileSync(join(root, 'packages', 'vernia-ui', 'package.json'), 'utf8'),
    );
    writeFileSync(
      join(root, 'packages', 'vernia-ui', 'package.json'),
      JSON.stringify({ ...pj, peerDependencies: { react: '>=18' } }),
    );
    for (const [dir, a] of Object.entries(apps)) {
      mkdirSync(join(root, dir, 'src'), { recursive: true });
      writeFileSync(
        join(root, dir, 'package.json'),
        JSON.stringify({ name: a.name, dependencies: a.deps ?? {} }),
      );
      writeFileSync(join(root, dir, 'src', 'main.ts'), a.src ?? 'export {};\n');
    }
    return root;
  }

  it('declares react as its only dependency and apps/ui-lab and apps/desktop as its users (DG5)', () => {
    expect(STANDALONE[LIB]).toEqual({
      deps: ['react'],
      consumers: ['apps/ui-lab', 'apps/desktop'],
    });
  });

  it('passes react and its own files', () => {
    const root = withRiff("import { useRef } from 'react';\nimport { x } from './x';\n");
    expect(packageDepViolations(root)).toEqual([]);
  });

  it('fails an import from apps/, another render-riff package or a path outside the package', () => {
    const root = withRiff(
      [
        "import { a } from '../../../apps/desktop/src/kit';",
        "import { b } from '@render-riff/params';",
        "import { c } from '../../params/src/index';",
        '',
      ].join('\n'),
    );
    const v = packageDepViolations(root);
    expect(v).toHaveLength(3);
    for (const line of v) {
      expect(line).toContain('standalone library (decision 0038)');
      expect(line).toContain('Move the code into packages/vernia-ui/src');
    }
  });

  it('fails a runtime dependency other than react', () => {
    const root = withRiff('export {};\n');
    const f = join(root, 'packages', 'vernia-ui', 'package.json');
    const pj = JSON.parse(readFileSync(f, 'utf8'));
    writeFileSync(f, JSON.stringify({ ...pj, dependencies: { '@render-riff/params': '*' } }));
    const v = packageDepViolations(root);
    expect(
      v.some((l) => l.includes('may depend only on react at runtime; got @render-riff/params')),
    ).toBe(true);
  });

  it('only its listed users may import it, by name or by path', () => {
    const root = withRiff('export {};\n', {
      'apps/ui-lab': {
        name: '@render-riff/ui-lab',
        src: "import { x } from 'vernia-ui';\n",
      },
      'apps/desktop': {
        name: '@render-riff/desktop',
        deps: { [LIB]: '*' },
        src: "import { x } from 'vernia-ui';\n",
      },
      'apps/other': {
        name: '@render-riff/other',
        deps: { [LIB]: '*' },
        src: "import { x } from 'vernia-ui';\nimport { y } from '../../../packages/vernia-ui/src/theme';\n",
      },
    });
    const v = standaloneConsumerViolations(root);
    expect(v).toHaveLength(3);
    expect(v[0]).toContain('apps/other/package.json: vernia-ui is listed under dependencies');
    expect(v[1]).toContain("import 'vernia-ui'");
    expect(v[2]).toContain("import '../../../packages/vernia-ui/src/theme'");
    for (const line of v)
      expect(line).toContain('only apps/ui-lab, apps/desktop may use vernia-ui');
  });

  it('a vitest.config file may import devDependencies, like vite.config (K1)', () => {
    const root = withRiff('export {};\n');
    const dir = join(root, 'packages', 'vernia-ui');
    const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ ...pj, devDependencies: { vitest: '*' } }),
    );
    writeFileSync(join(dir, 'vitest.config.ts'), "import { defineConfig } from 'vitest/config';\n");
    expect(packageDepViolations(root)).toEqual([]);
  });

  it('passes the real repository', () => {
    expect(standaloneConsumerViolations(join(import.meta.dirname, '..'))).toEqual([]);
  });
});
