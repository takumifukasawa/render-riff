import { describe, expect, it } from 'vitest';
import { functionCycleStep } from './shortcut';

describe('functionCycleStep', () => {
  it('Cmd/Ctrl+Shift+F = next, +Alt = previous', () => {
    expect(functionCycleStep({ key: 'F', code: 'KeyF', metaKey: true, shiftKey: true })).toBe(1);
    expect(functionCycleStep({ key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true })).toBe(1);
    expect(
      functionCycleStep({ key: 'Ï', code: 'KeyF', metaKey: true, shiftKey: true, altKey: true }),
    ).toBe(-1);
  });

  it('ignores plain F (stage-3 re-frame), Cmd+F and other chords', () => {
    expect(functionCycleStep({ key: 'f', code: 'KeyF' })).toBe(0);
    expect(functionCycleStep({ key: 'f', code: 'KeyF', metaKey: true })).toBe(0);
    expect(functionCycleStep({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true })).toBe(0);
  });
});
