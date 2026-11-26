import { describe, expect, it } from 'vitest';
import { isLayoutToggle, nextLayout, presetIndexFromEvent } from './shortcuts';

const ev = (o: Partial<KeyboardEvent>) => o as KeyboardEvent;

describe('shortcuts', () => {
  it('detects Cmd/Ctrl+Shift+M', () => {
    expect(isLayoutToggle(ev({ key: 'M', metaKey: true, shiftKey: true }))).toBe(true);
    expect(isLayoutToggle(ev({ key: 'm', ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isLayoutToggle(ev({ key: 'm', ctrlKey: true }))).toBe(false);
    expect(isLayoutToggle(ev({ key: 'm', shiftKey: true }))).toBe(false);
  });
  it('toggles overlay and split', () => {
    expect(nextLayout('overlay')).toBe('split');
    expect(nextLayout('split')).toBe('overlay');
  });
  it('maps Cmd/Ctrl+1..9 to index 0..8', () => {
    expect(presetIndexFromEvent(ev({ key: '1', metaKey: true }))).toBe(0);
    expect(presetIndexFromEvent(ev({ key: '9', ctrlKey: true }))).toBe(8);
    expect(presetIndexFromEvent(ev({ key: '0', ctrlKey: true }))).toBeNull();
    expect(presetIndexFromEvent(ev({ key: '1' }))).toBeNull();
    expect(presetIndexFromEvent(ev({ key: '1', ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});
