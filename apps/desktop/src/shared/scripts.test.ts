import { describe, expect, it } from 'vitest';
import {
  apiModuleUrl,
  isExportName,
  mapScriptStack,
  scriptDiagnosticOf,
  scriptFrames,
  scriptUrl,
  sourceColumn,
  type ScriptEdit,
} from './scripts';

describe('script URLs', () => {
  it('put the generation in the host and keep the project-relative path', () => {
    expect(scriptUrl(3, 'scripts/a/spin.ts')).toBe('rr-script://g3/scripts/a/spin.ts');
    expect(scriptUrl(1, 'scripts/my file.ts')).toBe('rr-script://g1/scripts/my%20file.ts');
    expect(apiModuleUrl('render-riff')).toBe('rr-script://api/render-riff.js');
    expect(apiModuleUrl('render-riff/vfx')).toBe('rr-script://api/render-riff%2Fvfx.js');
  });
});

describe('sourceColumn (the delta table of one file)', () => {
  // `import { K } from './util'; if (K > 0) throw ...`: './util' (6 chars with quotes inside:
  // the specifier ./util is 6) became ./util.ts (9): +3 after it on line 1
  const edits: ScriptEdit[] = [{ line: 1, col: 20, oldLen: 6, newLen: 9 }];
  it('subtracts the delta after an edit on the same line only', () => {
    expect(sourceColumn(edits, 1, 49)).toBe(46);
    expect(sourceColumn(edits, 1, 5)).toBe(5); // before the edit
    expect(sourceColumn(edits, 2, 49)).toBe(49); // another line
    expect(sourceColumn([], 1, 49)).toBe(49);
  });
  it('maps a column inside the rewritten specifier to its start', () => {
    expect(sourceColumn(edits, 1, 25)).toBe(20);
  });
  it('adds up several edits on one line, in column order', () => {
    const two: ScriptEdit[] = [
      { line: 4, col: 40, oldLen: 3, newLen: 6 }, // ./b -> ./b.ts... (+3)
      { line: 4, col: 10, oldLen: 11, newLen: 29 }, // render-riff -> the shim URL (+18)
    ];
    // served: [0..10) same, edit 1 at 10 (29 long), then +18; edit 2 served at 58 (6 long), +3
    expect(sourceColumn(two, 4, 9)).toBe(9);
    expect(sourceColumn(two, 4, 50)).toBe(32);
    expect(sourceColumn(two, 4, 58)).toBe(40);
    expect(sourceColumn(two, 4, 70)).toBe(49);
  });
});

describe('script stacks', () => {
  const edits = { 'scripts/boom.ts': [{ line: 6, col: 20, oldLen: 6, newLen: 9 }] };
  const stack = [
    'Error: boom',
    '    at update (rr-script://g2/scripts/boom.ts:6:40)',
    '    at callHook (http://localhost:5173/node_modules/.vite/deps/scene.js:10:3)',
    '    at rr-script://g2/scripts/sub/deep%20one.ts:3:1',
  ].join('\n');
  it('gives the frames in project scripts with source columns', () => {
    expect(scriptFrames(stack, (g) => (g === 2 ? edits : null))).toEqual([
      { file: 'scripts/boom.ts', line: 6, col: 37 },
      { file: 'scripts/sub/deep one.ts', line: 3, col: 1 },
    ]);
    // another generation's edits are not applied
    expect(scriptFrames(stack, () => null)[0]).toEqual({
      file: 'scripts/boom.ts',
      line: 6,
      col: 40,
    });
  });
  it('rewrites the frames to scripts/...:L:C', () => {
    const out = mapScriptStack(stack, () => edits);
    expect(out).toContain('at update (scripts/boom.ts:6:37)');
    expect(out).toContain('at scripts/sub/deep one.ts:3:1');
    expect(out).toContain('scene.js:10:3');
  });
});

describe('scriptDiagnosticOf', () => {
  it('reads the detail an error module attaches', () => {
    const e = Object.assign(new SyntaxError('x'), {
      rrScript: { file: 'scripts/a.ts', line: 2, col: 5, message: 'enum is not supported' },
    });
    expect(scriptDiagnosticOf(e)).toEqual({
      file: 'scripts/a.ts',
      line: 2,
      col: 5,
      message: 'enum is not supported',
    });
    expect(scriptDiagnosticOf(new Error('x'))).toBeNull();
    expect(scriptDiagnosticOf(null)).toBeNull();
  });
});

describe('isExportName', () => {
  it('accepts identifiers only', () => {
    expect(isExportName('defineComponent')).toBe(true);
    expect(isExportName('$x_1')).toBe(true);
    expect(isExportName('default')).toBe(false);
    expect(isExportName('a-b')).toBe(false);
    expect(isExportName('1a')).toBe(false);
  });
});
