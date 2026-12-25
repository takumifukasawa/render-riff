import { beforeAll, describe, expect, it } from 'vitest';
import { sourceColumn } from '../shared/scripts';
import {
  errorModule,
  lexerReady,
  positionOf,
  resolveSpecifier,
  smokeScript,
  stripErrorPosition,
  transformScript,
  type TransformContext,
} from './script-transform';

const ctx: TransformContext = {
  files: new Set(['scripts/spin.ts', 'scripts/util.ts', 'scripts/sub/deep.ts']),
  modules: {
    active: { 'render-riff': ['defineComponent', 'prop'], 'render-riff/vfx': [] },
    inactive: ['@someone/off'],
  },
};

beforeAll(() => lexerReady);

describe('positionOf', () => {
  it('gives 1-based line / col', () => {
    expect(positionOf('ab\ncd', 0)).toEqual({ line: 1, col: 1 });
    expect(positionOf('ab\ncd', 4)).toEqual({ line: 2, col: 2 });
    expect(positionOf('ab\n\ncd', 3)).toEqual({ line: 2, col: 1 });
  });
});

describe('resolveSpecifier', () => {
  it('adds .ts to a relative import (and maps .js to .ts)', () => {
    expect(resolveSpecifier('scripts/spin.ts', './util', ctx)).toEqual({ to: './util.ts' });
    expect(resolveSpecifier('scripts/spin.ts', './util.js', ctx)).toEqual({ to: './util.ts' });
    expect(resolveSpecifier('scripts/spin.ts', './util.ts', ctx)).toEqual({ to: './util.ts' });
    expect(resolveSpecifier('scripts/sub/deep.ts', '../util', ctx)).toEqual({ to: '../util.ts' });
  });
  it('VS1: adds .ts to a script name with a dot in it', () => {
    const dotted = { ...ctx, files: new Set([...ctx.files, 'scripts/enemy.utils.ts']) };
    expect(resolveSpecifier('scripts/spin.ts', './enemy.utils', dotted)).toEqual({
      to: './enemy.utils.ts',
    });
    expect(
      resolveSpecifier('scripts/spin.ts', './enemy.utils', { ...dotted, target: 'export' }),
    ).toEqual({ to: './enemy.utils.js' });
    expect(resolveSpecifier('scripts/spin.ts', './enemy.json', dotted)).toMatchObject({
      problem: expect.stringContaining('only .ts'),
    });
  });
  it('rewrites an active module to its shim URL', () => {
    expect(resolveSpecifier('scripts/spin.ts', 'render-riff', ctx)).toEqual({
      to: 'rr-script://api/render-riff.js',
    });
  });
  it('refuses a missing file, a path leaving scripts/, other extensions', () => {
    expect(resolveSpecifier('scripts/spin.ts', './nope', ctx)).toEqual({
      problem: 'cannot import ./nope: no file scripts/nope.ts',
    });
    expect(resolveSpecifier('scripts/spin.ts', '../secret', ctx)).toMatchObject({
      problem: expect.stringContaining('leaves the project'),
    });
    expect(resolveSpecifier('scripts/spin.ts', './data.json', ctx)).toMatchObject({
      problem: expect.stringContaining('only .ts'),
    });
  });
  it('tells a disabled module from an unknown one and from npm', () => {
    expect(resolveSpecifier('scripts/a.ts', '@someone/off', ctx)).toEqual({
      problem: 'cannot import @someone/off: the module is disabled',
    });
    expect(resolveSpecifier('scripts/a.ts', 'render-riff/nope', ctx)).toEqual({
      problem: 'cannot import render-riff/nope: unknown module',
    });
    expect(resolveSpecifier('scripts/a.ts', 'lodash', ctx)).toMatchObject({
      problem: expect.stringContaining('no npm packages'),
    });
  });
});

describe('a disabled render-riff/midi (SC02)', () => {
  it('importing it is a diagnostic with file:line, the file becomes an error module', () => {
    const off: TransformContext = {
      ...ctx,
      modules: { active: ctx.modules.active, inactive: ['render-riff/midi'] },
    };
    const src = [
      "import { defineComponent } from 'render-riff';",
      "import { cc } from 'render-riff/midi';",
      "export default defineComponent({ id: 'knob', update: () => void cc(1, 1) });",
    ].join('\n');
    const r = transformScript('scripts/knob.ts', src, off);
    expect(r.problems).toEqual([
      expect.objectContaining({
        file: 'scripts/knob.ts',
        line: 2,
        message: expect.stringContaining('cannot import render-riff/midi: the module is disabled'),
      }),
    ]);
    expect(r.edits).toEqual([]);
  });
});

describe('transformScript', () => {
  it('strips types keeping positions and rewrites the specifiers with an edit each', () => {
    const src = [
      "import { defineComponent, prop } from 'render-riff';",
      "import type { Props } from 'render-riff';",
      "import { K } from './util'; const n: number = K;",
      'export const Spin = defineComponent({ id: "spin" });',
    ].join('\n');
    const r = transformScript('scripts/spin.ts', src, ctx);
    expect(r.problems).toEqual([]);
    const lines = r.code.split('\n');
    expect(lines.length).toBe(4);
    expect(lines[0]).toBe(
      "import { defineComponent, prop } from 'rr-script://api/render-riff.js';",
    );
    expect(lines[1]!.trim()).toBe(''); // `import type` is erased
    expect(lines[2]).toContain("from './util.ts';");
    expect(lines[3]).toBe(src.split('\n')[3]);
    expect(r.edits).toEqual([
      { line: 1, col: 40, oldLen: 11, newLen: 30 },
      { line: 3, col: 20, oldLen: 6, newLen: 9 },
    ]);
    // a column after the rewrite on line 3 maps back to the source column
    const served = lines[2]!.indexOf('K;') + 1;
    expect(sourceColumn(r.edits, 3, served)).toBe(src.split('\n')[2]!.indexOf('K;') + 1);
  });
  it('leaves a `from` inside a string or comment alone', () => {
    const src = "const s = \"from './nope'\"; // import x from 'lodash'\nexport {};";
    const r = transformScript('scripts/a.ts', src, ctx);
    expect(r.problems).toEqual([]);
    expect(r.code).toBe(src);
  });
  it('rewrites a literal import() and refuses a computed one', () => {
    const ok = transformScript('scripts/a.ts', "const m = import('./util');", ctx);
    expect(ok.code).toBe("const m = import('./util.ts');");
    const bad = transformScript('scripts/a.ts', 'const f = "x";\nconst m = import(f);', ctx);
    expect(bad.problems).toEqual([
      expect.objectContaining({ file: 'scripts/a.ts', line: 2, col: 18 }),
    ]);
  });
  it('reports a missing import at its line / col in the importing file', () => {
    const r = transformScript('scripts/spin.ts', "// x\n  import { a } from './nope';", ctx);
    expect(r.problems).toEqual([
      {
        file: 'scripts/spin.ts',
        line: 2,
        col: 22,
        message: 'cannot import ./nope: no file scripts/nope.ts',
      },
    ]);
    expect(r.code).toContain('throw');
  });
  it('SC01: a disabled plugin (render-riff/iphone) import is a diagnostic at its line / col', () => {
    const off = { ...ctx, modules: { ...ctx.modules, inactive: ['render-riff/iphone'] } };
    const r = transformScript(
      'scripts/reader.ts',
      "import { defineComponent } from 'render-riff';\nimport { getPose } from 'render-riff/iphone';\n",
      off,
    );
    expect(r.problems).toEqual([
      {
        file: 'scripts/reader.ts',
        line: 2,
        col: 26,
        message: 'cannot import render-riff/iphone: the module is disabled',
      },
    ]);
    expect(r.code).toContain('throw');
  });
  it('reports non-erasable syntax with the rule and its position', () => {
    const r = transformScript('scripts/enum.ts', 'const a = 1;\nenum E { A, B }\n', ctx);
    expect(r.problems).toEqual([
      {
        file: 'scripts/enum.ts',
        line: 2,
        col: 1,
        message: expect.stringContaining('erasable TypeScript only'),
      },
    ]);
  });
  it('reports a syntax error with its position', () => {
    const r = transformScript('scripts/syntax.ts', 'const a = 1;\nconst b = ;\n', ctx);
    expect(r.problems).toEqual([
      {
        file: 'scripts/syntax.ts',
        line: 2,
        col: expect.any(Number),
        message: expect.stringContaining('syntax error'),
      },
    ]);
    expect(r.problems[0]!.col).toBeGreaterThanOrEqual(10);
  });
});

describe('stripErrorPosition', () => {
  it('finds the caret even when the snippet begins above the error line', () => {
    const e = Object.assign(new Error('TypeScript enum is not supported'), {
      code: 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
      stack: ':3\n  const a = 1;\n  enum E {}\n  ^^^^\n  const c = 2;\n\nSyntaxError: ...',
    });
    expect(stripErrorPosition(e)).toMatchObject({ line: 3, col: 3 });
    expect(stripErrorPosition(new Error('x'))).toMatchObject({ line: null, col: null });
  });
});

describe('errorModule', () => {
  it('throws a SyntaxError carrying the place', async () => {
    const code = errorModule({ file: 'scripts/a.ts', line: 2, col: 3, message: 'bad' });
    expect(code).toContain('rrScript');
    const run = new Function(code.replace('throw', 'return'));
    const err = run() as SyntaxError & { rrScript: unknown };
    expect(err).toBeInstanceOf(SyntaxError);
    expect(err.message).toBe('scripts/a.ts:2:3 bad');
    expect(err.rrScript).toEqual({ file: 'scripts/a.ts', line: 2, col: 3, message: 'bad' });
  });
});

describe('smokeScript (the packaged smoke)', () => {
  it('passes in this build', async () => {
    expect(await smokeScript()).toBeNull();
  });
});
