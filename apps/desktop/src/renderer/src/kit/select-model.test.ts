import { describe, expect, it } from 'vitest';
import { indexOfValue, optionsEnabled, selectKeyAction, type SelectOption } from './select-model';

const opts: SelectOption[] = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B', disabled: true },
  { value: 'c', label: 'C' },
];
const en = optionsEnabled(opts);

describe('select keyboard model', () => {
  it('lookup and enabled flags', () => {
    expect(en).toEqual([true, false, true]);
    expect(indexOfValue(opts, 'c')).toBe(2);
    expect(indexOfValue(opts, null)).toBe(-1);
    expect(indexOfValue(opts, 'zz')).toBe(-1);
  });
  it('closed: open keys open on the selected option (or the first enabled one)', () => {
    expect(selectKeyAction(false, 'ArrowDown', 2, en)).toEqual({ type: 'open', index: 2 });
    expect(selectKeyAction(false, 'Enter', -1, en)).toEqual({ type: 'open', index: 0 });
    expect(selectKeyAction(false, ' ', 1, en)).toEqual({ type: 'open', index: 0 });
    expect(selectKeyAction(false, 'End', 0, en)).toEqual({ type: 'open', index: 2 });
    expect(selectKeyAction(false, 'Escape', 0, en)).toBeNull();
    expect(selectKeyAction(false, 'ArrowDown', -1, [false])).toBeNull();
  });
  it('open: arrows skip disabled options, Home / End, Enter commits, Escape / Tab close', () => {
    expect(selectKeyAction(true, 'ArrowDown', 0, en)).toEqual({ type: 'move', index: 2 });
    expect(selectKeyAction(true, 'ArrowUp', 0, en)).toEqual({ type: 'move', index: 2 });
    expect(selectKeyAction(true, 'Home', 2, en)).toEqual({ type: 'move', index: 0 });
    expect(selectKeyAction(true, 'End', 0, en)).toEqual({ type: 'move', index: 2 });
    expect(selectKeyAction(true, 'Enter', 2, en)).toEqual({ type: 'commit' });
    expect(selectKeyAction(true, ' ', 0, en)).toEqual({ type: 'commit' });
    expect(selectKeyAction(true, 'Enter', 1, en)).toBeNull();
    expect(selectKeyAction(true, 'Escape', 0, en)).toEqual({ type: 'close' });
    expect(selectKeyAction(true, 'Tab', 0, en)).toEqual({ type: 'close' });
    expect(selectKeyAction(true, 'x', 0, en)).toBeNull();
  });
});
