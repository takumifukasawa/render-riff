import { describe, expect, it, vi } from 'vitest';
import { createSelection, getSelection, setSelection, subscribeSelection } from './selection';

describe('selection store', () => {
  it('starts empty', () => {
    expect(getSelection(createSelection())).toEqual([]);
  });

  it('set replaces the selection and notifies subscribers', () => {
    const s = createSelection();
    const cb = vi.fn();
    const off = subscribeSelection(s, cb);
    setSelection(s, [{ kind: 'light', id: 'spot1' }]);
    expect(getSelection(s)).toEqual([{ kind: 'light', id: 'spot1' }]);
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    setSelection(s, []);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(getSelection(s)).toEqual([]);
  });

  it('an equal selection is not a change', () => {
    const s = createSelection();
    const cb = vi.fn();
    subscribeSelection(s, cb);
    setSelection(s, [{ kind: 'light', id: 'a' }]);
    setSelection(s, [{ kind: 'light', id: 'a' }]);
    setSelection(s, []);
    setSelection(s, []);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('the returned list is a snapshot (later sets do not change it)', () => {
    const s = createSelection();
    const items = [{ kind: 'light', id: 'a' }];
    setSelection(s, items);
    const got = getSelection(s);
    items.push({ kind: 'light', id: 'b' });
    expect(got).toEqual([{ kind: 'light', id: 'a' }]);
    expect(getSelection(s)).toBe(got);
  });
});
