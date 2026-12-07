import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  apiShim,
  beginScripts,
  createScriptServer,
  KEPT_GENERATIONS,
  listScriptFiles,
  parseScriptUrl,
  scriptFile,
  serveScript,
} from './script-scheme';

const modules = { active: { 'render-riff': ['defineComponent', 'prop'] }, inactive: [] };

let root = '';
const put = (rel: string, text: string) => {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-scripts-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('parseScriptUrl', () => {
  it('reads the generation, the path and the api module', () => {
    expect(parseScriptUrl('rr-script://g12/scripts/a/b.ts')).toEqual({
      kind: 'script',
      gen: 12,
      path: 'scripts/a/b.ts',
    });
    expect(parseScriptUrl('rr-script://api/render-riff%2Fvfx.js')).toEqual({
      kind: 'api',
      name: 'render-riff/vfx',
    });
  });
  it('refuses other hosts and paths outside scripts/', () => {
    expect(parseScriptUrl('rr-script://x/scripts/a.ts')).toMatchObject({ kind: 'bad' });
    expect(parseScriptUrl('rr-script://g1/sketch.riff')).toMatchObject({ kind: 'bad' });
    expect(parseScriptUrl('rr-script://g1/scripts/..%2f..%2fetc/passwd')).toMatchObject({
      kind: 'bad',
    });
    expect(parseScriptUrl('rr-script://g1/scripts/%E0%A4%A')).toMatchObject({ kind: 'bad' });
  });
});

describe('scriptFile', () => {
  it('keeps paths inside <root>/scripts', () => {
    expect(scriptFile('/p', 'scripts/a.ts')).toBe(join('/p', 'scripts', 'a.ts'));
    expect(scriptFile('/p', 'scripts/../x.ts')).toBeNull();
    expect(scriptFile('/p', 'scripts')).toBeNull();
    expect(scriptFile('/p', '../p/scripts/a.ts')).toBe(join('/p', 'scripts', 'a.ts'));
    expect(scriptFile('/p', 'scripts/../../etc/passwd')).toBeNull();
  });
});

describe('listScriptFiles', () => {
  it('lists scripts/**/*.ts recursively, without .d.ts, dot folders or symlinks', async () => {
    put('scripts/spin.ts', '');
    put('scripts/sub/deep.ts', '');
    put('scripts/types.d.ts', '');
    put('scripts/notes.md', '');
    put('scripts/.hidden/x.ts', '');
    put('outside.ts', '');
    symlinkSync(join(root, 'outside.ts'), join(root, 'scripts', 'link.ts'));
    expect(await listScriptFiles(root)).toEqual(['scripts/spin.ts', 'scripts/sub/deep.ts']);
  });
  it('is empty without a scripts folder', async () => {
    expect(await listScriptFiles(root)).toEqual([]);
  });
});

describe('apiShim', () => {
  it('re-exports the names from the window API object', () => {
    const code = apiShim('render-riff', ['defineComponent', 'prop', 'not-a-name']);
    expect(code).toContain('globalThis.__rrScriptApi?.["render-riff"]');
    expect(code).toContain('export const { defineComponent, prop } = m;');
    expect(apiShim('render-riff/vfx', [])).toContain('export {};');
  });
});

describe('beginScripts / serveScript', () => {
  it('snapshots a generation: transformed files, edits and diagnostics', async () => {
    put('scripts/spin.ts', "import { prop } from 'render-riff';\nimport { K } from './util';\n");
    put('scripts/util.ts', 'export const K: number = 2;\n');
    put('scripts/bad.ts', "import { x } from './nope';\n");
    const s = createScriptServer(() => root);
    const b = await beginScripts(s, modules);
    expect(b.gen).toBe(1);
    expect(b.files).toEqual(['scripts/bad.ts', 'scripts/spin.ts', 'scripts/util.ts']);
    expect(b.edits['scripts/spin.ts']).toHaveLength(2);
    expect(b.diagnostics).toEqual([
      {
        file: 'scripts/bad.ts',
        line: 1,
        col: 20,
        message: 'cannot import ./nope: no file scripts/nope.ts',
      },
    ]);
    const spin = serveScript(s, 'rr-script://g1/scripts/spin.ts');
    expect(spin.status).toBe(200);
    expect(spin.body).toContain("from './util.ts'");
    expect(serveScript(s, 'rr-script://g1/scripts/util.ts').body).toContain('export const K');
    expect(serveScript(s, 'rr-script://g1/scripts/bad.ts').body).toContain('rrScript');
    expect(serveScript(s, 'rr-script://g1/scripts/nope.ts').status).toBe(404);
    expect(serveScript(s, 'rr-script://g9/scripts/spin.ts').status).toBe(404);
    expect(serveScript(s, 'rr-script://api/render-riff.js').body).toContain('defineComponent');
    expect(serveScript(s, 'rr-script://api/lodash.js').status).toBe(404);
    expect(serveScript(s, 'rr-script://g1/etc/passwd').status).toBe(400);
  });
  it('a later generation sees the saved file; the earlier one keeps its snapshot', async () => {
    put('scripts/v.ts', 'export const V = 1;\n');
    const s = createScriptServer(() => root);
    await beginScripts(s, modules);
    put('scripts/v.ts', 'export const V = 2;\n');
    const b2 = await beginScripts(s, modules);
    expect(b2.gen).toBe(2);
    expect(serveScript(s, 'rr-script://g1/scripts/v.ts').body).toContain('V = 1');
    expect(serveScript(s, 'rr-script://g2/scripts/v.ts').body).toContain('V = 2');
    for (let i = 0; i < KEPT_GENERATIONS; i++) await beginScripts(s, modules);
    expect(serveScript(s, 'rr-script://g1/scripts/v.ts').status).toBe(404);
  });
});
