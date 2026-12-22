import { beforeAll, describe, expect, it } from 'vitest';
import { lexerReady, resolveSpecifier, transformScript, exportShimPath } from '../script-transform';
import { exportedScriptPath, exportScripts } from './scripts';

const modules = {
  active: { 'render-riff': ['defineComponent'], 'render-riff/vfx': [] },
  inactive: ['@x/off'],
};
const files = new Set(['scripts/spin.ts', 'scripts/util.ts', 'scripts/sub/deep.ts']);
const ctx = { files, modules, target: 'export' as const };

beforeAll(() => lexerReady);

describe('export target', () => {
  it('relative .ts / extensionless / .js imports become .js', () => {
    expect(resolveSpecifier('scripts/spin.ts', './util', ctx)).toEqual({ to: './util.js' });
    expect(resolveSpecifier('scripts/spin.ts', './util.ts', ctx)).toEqual({ to: './util.js' });
    expect(resolveSpecifier('scripts/sub/deep.ts', '../util.js', ctx)).toEqual({
      to: '../util.js',
    });
  });
  it('app modules point to the shim relative to the file', () => {
    expect(exportShimPath('scripts/spin.ts', 'render-riff')).toBe('../rr/api/render-riff.js');
    expect(exportShimPath('scripts/sub/deep.ts', 'render-riff/vfx')).toBe(
      '../../rr/api/render-riff/vfx.js',
    );
  });
  it('reports bare packages and unknown modules', () => {
    expect('problem' in resolveSpecifier('scripts/spin.ts', 'lodash', ctx)).toBe(true);
    expect('problem' in resolveSpecifier('scripts/spin.ts', 'render-riff/nope', ctx)).toBe(true);
    expect('problem' in resolveSpecifier('scripts/spin.ts', '@x/off', ctx)).toBe(true);
  });
  it('in-app mode is unchanged by default', () => {
    const app = { files, modules };
    expect(resolveSpecifier('scripts/spin.ts', './util', app)).toEqual({ to: './util.ts' });
    expect(resolveSpecifier('scripts/spin.ts', 'render-riff', app)).toEqual({
      to: 'rr-script://api/render-riff.js',
    });
  });
  it('rewrites a whole file, dynamic import included', () => {
    const t = transformScript(
      'scripts/spin.ts',
      "import { defineComponent } from 'render-riff';\nimport { K } from './util';\nconst n: number = K;\nawait import('./sub/deep');\n",
      ctx,
    );
    expect(t.problems).toEqual([]);
    expect(t.code).toContain("from '../rr/api/render-riff.js'");
    expect(t.code).toContain("'./util.js'");
    expect(t.code).toContain("import('./sub/deep.js')");
    expect(t.code).not.toContain(': number');
  });
});

describe('exportedScriptPath', () => {
  it('maps .ts under scripts/ to .js and skips the rest', () => {
    expect(exportedScriptPath('scripts/a/b.ts')).toBe('scripts/a/b.js');
    expect(exportedScriptPath('scripts/a.d.ts')).toBeNull();
    expect(exportedScriptPath('other/a.ts')).toBeNull();
    expect(exportedScriptPath('scripts/a.json')).toBeNull();
  });
});

describe('exportScripts', () => {
  const scripts = [
    {
      path: 'scripts/spin.ts',
      source: "import { K } from './util';\nexport const n: number = K;\n",
    },
    { path: 'scripts/util.ts', source: 'export const K = 1;\n' },
    { path: 'scripts/types.d.ts', source: 'declare const x: number;\n' },
  ];
  it('writes each script as JS', async () => {
    const out = new Map<string, string>();
    const r = await exportScripts({ scripts, modules, write: (p, t) => void out.set(p, t) });
    expect(r.problems).toEqual([]);
    expect(r.written).toEqual(['scripts/spin.js', 'scripts/util.js']);
    expect(out.get('scripts/spin.js')).toContain("from './util.js'");
    expect(out.get('scripts/spin.js')).not.toContain(': number');
  });
  it('reports problems and writes nothing', async () => {
    const out = new Map<string, string>();
    const r = await exportScripts({
      scripts: [{ path: 'scripts/a.ts', source: "import _ from 'lodash';\n" }],
      modules,
      write: (p, t) => void out.set(p, t),
    });
    expect(r.written).toEqual([]);
    expect(r.problems[0]?.file).toBe('scripts/a.ts');
    expect(r.problems[0]?.message).toContain('lodash');
    expect(out.size).toBe(0);
  });
});
