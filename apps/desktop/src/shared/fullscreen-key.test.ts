import { describe, expect, it } from 'vitest';
import { panicModeForKey } from './panic-keys';
import { isFullscreenToggleKey } from './fullscreen-key';

describe('fullscreen toggle key (T423)', () => {
  it('Cmd/Ctrl+Shift+F only', () => {
    expect(isFullscreenToggleKey({ key: 'F', metaKey: true, shiftKey: true })).toBe(true);
    expect(isFullscreenToggleKey({ key: 'f', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isFullscreenToggleKey({ key: 'f', ctrlKey: true })).toBe(false); // no Shift
    expect(isFullscreenToggleKey({ key: 'f', shiftKey: true })).toBe(false); // no modifier
    expect(isFullscreenToggleKey({ key: 'f', ctrlKey: true, shiftKey: true, altKey: true })).toBe(
      false,
    );
    expect(isFullscreenToggleKey({ key: 'p', ctrlKey: true, shiftKey: true })).toBe(false);
  });
  it('does not clash with the panic keys', () => {
    expect(panicModeForKey({ key: 'f', ctrlKey: true, shiftKey: true })).toBeNull();
  });
});
