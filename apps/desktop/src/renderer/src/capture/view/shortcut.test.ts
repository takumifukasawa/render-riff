import { describe, expect, it } from 'vitest';
import { isDebugViewToggle } from './shortcut';

const ev = (o: Partial<KeyboardEvent>) => o as KeyboardEvent;

describe('isDebugViewToggle', () => {
  it('Cmd/Ctrl+Shift+D only', () => {
    expect(isDebugViewToggle(ev({ metaKey: true, shiftKey: true, key: 'D' }))).toBe(true);
    expect(isDebugViewToggle(ev({ ctrlKey: true, shiftKey: true, key: 'd' }))).toBe(true);
    expect(isDebugViewToggle(ev({ metaKey: true, key: 'd' }))).toBe(false);
    expect(isDebugViewToggle(ev({ shiftKey: true, key: 'd' }))).toBe(false);
  });
});
