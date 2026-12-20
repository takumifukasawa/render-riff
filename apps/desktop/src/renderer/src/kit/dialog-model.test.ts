import { describe, expect, it } from 'vitest';
import { trapIndex } from './dialog-model';

describe('dialog focus trap (UI04)', () => {
  it('Tab on the last control wraps to the first; Shift+Tab on the first wraps to the last', () => {
    expect(trapIndex(3, 2, false)).toBe(0);
    expect(trapIndex(3, 0, true)).toBe(2);
  });
  it('elsewhere the browser moves normally', () => {
    expect(trapIndex(3, 1, false)).toBeNull();
    expect(trapIndex(3, 1, true)).toBeNull();
  });
  it('focus outside the dialog comes back in; an empty dialog traps nothing', () => {
    expect(trapIndex(3, -1, false)).toBe(0);
    expect(trapIndex(3, -1, true)).toBe(2);
    expect(trapIndex(0, -1, false)).toBeNull();
  });
});
