// UI01: the shared list keyboard model (moved from the Hierarchy row menu, SC06) and type-ahead.
import { describe, expect, it } from 'vitest';
import {
  isContextMenuKey,
  isTypeAheadKey,
  menuFocusIndex,
  TYPE_AHEAD_EMPTY,
  TYPE_AHEAD_MS,
  typeAheadStep,
} from './menu-model';

describe('menuFocusIndex', () => {
  it('Up / Down wrap over enabled items, Home / End, nothing enabled', () => {
    const en = [true, false, true, true];
    expect(menuFocusIndex(en, -1, 'ArrowDown')).toBe(0);
    expect(menuFocusIndex(en, -1, 'ArrowUp')).toBe(3);
    expect(menuFocusIndex(en, 0, 'ArrowDown')).toBe(2); // skips the disabled one
    expect(menuFocusIndex(en, 3, 'ArrowDown')).toBe(0);
    expect(menuFocusIndex(en, 0, 'ArrowUp')).toBe(3);
    expect(menuFocusIndex(en, 2, 'Home')).toBe(0);
    expect(menuFocusIndex(en, 0, 'End')).toBe(3);
    expect(menuFocusIndex(en, 0, 'a')).toBeNull();
    expect(menuFocusIndex([false, false], -1, 'ArrowDown')).toBeNull();
  });
});

describe('isContextMenuKey', () => {
  const k = (
    key: string,
    m: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {},
  ) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...m });
  it('the context-menu key and Shift+F10 open it; F10 alone or with Mod does not', () => {
    expect(isContextMenuKey(k('ContextMenu'))).toBe(true);
    expect(isContextMenuKey(k('F10', { shiftKey: true }))).toBe(true);
    expect(isContextMenuKey(k('F10'))).toBe(false);
    expect(isContextMenuKey(k('F10', { shiftKey: true, metaKey: true }))).toBe(false);
    expect(isContextMenuKey(k('Enter'))).toBe(false);
  });
  it('isTypeAheadKey: one printable character without Ctrl / Meta / Alt', () => {
    const t = (key: string, o = {}) =>
      isTypeAheadKey({ key, ctrlKey: false, metaKey: false, altKey: false, ...o });
    expect(t('a')).toBe(true);
    expect(t('Enter')).toBe(false);
    expect(t('a', { metaKey: true })).toBe(false);
  });
});

describe('typeAheadStep', () => {
  const labels = ['Alpha', 'Beta', 'Bravo', 'Charlie', 'Bonus'];
  const on = [true, true, true, true, true];
  it('a prefix finds the first match from the focused item', () => {
    const a = typeAheadStep(TYPE_AHEAD_EMPTY, 'b', 1000, labels, on, 0);
    expect(a.index).toBe(1);
    const b = typeAheadStep(a.state, 'r', 1100, labels, on, 1);
    expect(b.index).toBe(2); // "br" -> Bravo
  });
  it('the same character cycles through its items', () => {
    let s = TYPE_AHEAD_EMPTY;
    let from = 0;
    const seen: (number | null)[] = [];
    for (let t = 0; t < 4; t++) {
      const r = typeAheadStep(s, 'b', 1000 + t * 10, labels, on, from);
      seen.push(r.index);
      s = r.state;
      from = r.index ?? from;
    }
    expect(seen).toEqual([1, 2, 4, 1]);
  });
  it('an old buffer is dropped; disabled items and no match give null', () => {
    const a = typeAheadStep(TYPE_AHEAD_EMPTY, 'c', 0, labels, on, 0);
    expect(a.index).toBe(3);
    const b = typeAheadStep(a.state, 'a', TYPE_AHEAD_MS + 1, labels, on, 3);
    expect(b.state.buffer).toBe('a');
    expect(b.index).toBe(0);
    expect(
      typeAheadStep(TYPE_AHEAD_EMPTY, 'c', 0, labels, [true, true, true, false, true], 0).index,
    ).toBeNull();
    expect(typeAheadStep(TYPE_AHEAD_EMPTY, 'z', 0, labels, on, 0).index).toBeNull();
  });
});
