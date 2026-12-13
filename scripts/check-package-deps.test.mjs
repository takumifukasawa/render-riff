// X1-3 (decision 0030 §2 / §4 C7): the package graph. `packageDepViolations` reports a runtime
// dependency outside a package's RUNTIME_ALLOWLIST entry (features -> params, scene only; scene and
// params depend on nothing; render-graph may read the catalogue), plus the older rules (no apps/*,
// declared dependencies only).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { packageDepViolations, RUNTIME_ALLOWLIST } from './check-package-deps.mjs';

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
