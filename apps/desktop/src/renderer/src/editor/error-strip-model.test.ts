import { describe, expect, it } from 'vitest';
import type { EditorDiagnostic } from './diagnostics';
import { diagnosticLocation, errorStripSummary, lineAt } from './error-strip-model';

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
