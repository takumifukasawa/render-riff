import { describe, expect, it } from 'vitest';
import type { EditorDiagnostic } from './diagnostics';
import {
  diagnosticLocation,
  errorStripSummary,
  lineAt,
  otherFailingFunctions,
} from './error-strip-model';

const d = (o: Partial<EditorDiagnostic> = {}): EditorDiagnostic => ({
  path: 'sketches/default/acceleration.glsl',
  stage: 'Validate',
  message: 'undefined variable nope',
  range: null,
  ...o,
});

describe('error strip model (U04)', () => {
  it('lineAt: 1-based line of a UTF-16 offset, clamped', () => {
    const text = 'a\nbb\nccc';
    expect(lineAt(text, 0)).toBe(1);
    expect(lineAt(text, 2)).toBe(2);
    expect(lineAt(text, 5)).toBe(3);
    expect(lineAt(text, 999)).toBe(3);
    expect(lineAt(text, -4)).toBe(1);
  });

  it('location: path:line when the diagnostic has a range and the text is known, else the path', () => {
    const text = 'x\ny\nz nope';
    expect(diagnosticLocation(d({ range: { from: 6, to: 10 } }), text)).toBe(
      'sketches/default/acceleration.glsl:3',
    );
    expect(diagnosticLocation(d({ range: { from: 6, to: 10 } }), null)).toBe(
      'sketches/default/acceleration.glsl',
    );
    // M2c: its own position wins (a file the output compiled; the editor may hold another text)
    expect(
      diagnosticLocation(d({ range: { from: 6, to: 10 }, position: { line: 9, col: 1 } }), ''),
    ).toBe('sketches/default/acceleration.glsl:9');
    expect(diagnosticLocation(d(), text)).toBe('sketches/default/acceleration.glsl');
  });

  it('summary: the first diagnostic (first line of its message) and how many more; null when clean', () => {
    expect(errorStripSummary([], 'x')).toBeNull();
    const s = errorStripSummary(
      [d({ message: 'first\nsecond line', range: { from: 0, to: 1 } }), d({ message: 'other' })],
      'x',
    );
    expect(s).toEqual({
      location: 'sketches/default/acceleration.glsl:1',
      message: 'first',
      stage: 'Validate',
      more: 1,
    });
  });
});

describe('error strip: the other functions (V01)', () => {
  const fns = [
    { id: 'a', label: 'acceleration' },
    { id: 'b', label: 'lane 1' },
    { id: 'c', label: 'lane 2' },
  ];
  it('null when no function other than the shown one fails', () => {
    expect(otherFailingFunctions([], 'a', fns)).toBeNull();
    expect(otherFailingFunctions(['a'], 'a', fns)).toBeNull();
  });
  it('counts the failing functions that are not shown; the first one (in tab order) is named', () => {
    expect(otherFailingFunctions(['c', 'a', 'b'], 'a', fns)).toEqual({
      count: 2,
      firstId: 'b',
      firstLabel: 'lane 1',
      text: '2 other functions failing: lane 1, lane 2',
    });
    expect(otherFailingFunctions(['c'], 'a', fns)).toEqual({
      count: 1,
      firstId: 'c',
      firstLabel: 'lane 2',
      text: '1 other function failing: lane 2',
    });
  });
  it('an id without a registered function is still counted, by its id', () => {
    expect(otherFailingFunctions(['x'], 'a', fns)?.text).toBe('1 other function failing: x');
  });
});
