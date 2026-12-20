import { describe, expect, it } from 'vitest';
import {
  angleSnapHeld,
  applyKeyEvent,
  attachDragKeys,
  checkboxKey,
  commandDown,
  detectPlatform,
  dragScale,
  heldAngleMode,
  heldAtPress,
  heldColorChannel,
  heldPositionAxis,
  heldTimeUnit,
  keyId,
  keyNames,
  numberFocusKey,
  scaleFactor,
  type HeldKeys,
  type KeyLike,
} from './drag-modifiers';

const down = (held: HeldKeys, e: KeyLike) => applyKeyEvent(held, 'keydown', e);
const up = (held: HeldKeys, e: KeyLike) => applyKeyEvent(held, 'keyup', e);
const SHIFT: KeyLike = { key: 'Shift', code: 'ShiftLeft', shiftKey: true };
const SHIFT_UP: KeyLike = { key: 'Shift', code: 'ShiftLeft', shiftKey: false };
const ALT: KeyLike = { key: 'Alt', code: 'AltLeft', altKey: true };
const ALT_UP: KeyLike = { key: 'Alt', code: 'AltLeft', altKey: false };
const letter = (c: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: c,
  code: `Key${c.toUpperCase()}`,
  ...mods,
});

describe('platform', () => {
  it('detects macOS, Windows and the rest', () => {
    expect(detectPlatform({ platform: 'MacIntel' })).toBe('mac');
    expect(detectPlatform({ userAgentData: { platform: 'Windows' } })).toBe('windows');
    expect(detectPlatform({ platform: 'Win32' })).toBe('windows');
    expect(detectPlatform({ platform: 'Linux x86_64' })).toBe('other');
    expect(detectPlatform({})).toBe('other');
  });
  it('names Option / Cmd on macOS and Alt / Ctrl elsewhere', () => {
    expect(keyNames('mac')).toEqual({ alt: 'Option', command: 'Cmd' });
    expect(keyNames('windows')).toEqual({ alt: 'Alt', command: 'Ctrl' });
  });
  it('reads the command key as Cmd on macOS and Ctrl elsewhere', () => {
    expect(commandDown({ metaKey: true }, 'mac')).toBe(true);
    expect(commandDown({ ctrlKey: true }, 'mac')).toBe(false);
    expect(commandDown({ ctrlKey: true }, 'windows')).toBe(true);
    expect(commandDown({ metaKey: true }, 'windows')).toBe(false);
  });
});

describe('keyId', () => {
  it('uses the physical letter so Option+Q (œ) is still q', () => {
    expect(keyId({ key: 'œ', code: 'KeyQ', altKey: true })).toBe('q');
    expect(keyId({ key: 'Q', code: 'KeyQ', shiftKey: true })).toBe('q');
  });
  it('names modifiers, digits and =', () => {
    expect(keyId(SHIFT)).toBe('shift');
    expect(keyId(ALT)).toBe('alt');
    expect(keyId({ key: '1', code: 'Digit1' })).toBe('1');
    expect(keyId({ key: '0', code: 'Numpad0' })).toBe('0');
    expect(keyId({ key: '=', code: 'Equal' })).toBe('=');
    expect(keyId({ key: 'ArrowUp', code: 'ArrowUp' })).toBe('arrowup');
  });
});

describe('held keys and drag scale', () => {
  it('Shift = x10, Alt = x0.1, both cancel, Q = snap', () => {
    expect(dragScale([])).toEqual({ exp: 0, snap: false });
    expect(scaleFactor(dragScale(['shift']))).toBe(10);
    expect(scaleFactor(dragScale(['alt']))).toBeCloseTo(0.1);
    expect(dragScale(['shift', 'alt']).exp).toBe(0);
    expect(dragScale(['q'])).toEqual({ exp: 0, snap: true });
  });
  it('scaleKeys: false ignores Shift / Alt (they pick a colour channel instead)', () => {
    expect(dragScale(['shift', 'q'], { scaleKeys: false })).toEqual({ exp: 0, snap: true });
  });
  it('updates mid-drag: press, hold Shift, add Q, release Shift', () => {
    let h = heldAtPress({ shiftKey: false, altKey: false });
    expect(h).toEqual([]);
    h = down(h, SHIFT);
    expect(dragScale(h).exp).toBe(1);
    h = down(h, letter('q', { shiftKey: true }));
    expect(dragScale(h)).toEqual({ exp: 1, snap: true });
    h = up(h, SHIFT_UP);
    expect(dragScale(h)).toEqual({ exp: 0, snap: true });
    h = up(h, letter('q'));
    expect(h).toEqual([]);
  });
  it('a press with Alt held starts fine; a lost keyup is fixed by the next event flags', () => {
    let h = heldAtPress({ altKey: true });
    expect(dragScale(h).exp).toBe(-1);
    expect(dragScale(up(h, ALT_UP)).exp).toBe(0);
    h = down(h, letter('q', { altKey: false }));
    expect(h).toEqual(['q']);
  });
  it('auto-repeat keydown keeps the order', () => {
    let h = down(down([], letter('s')), letter('v'));
    h = down(h, letter('s'));
    expect(h).toEqual(['s', 'v']);
  });
});

describe('attachDragKeys', () => {
  const key = (type: string, e: KeyLike) => Object.assign(new Event(type), e);
  it('reports changes from window key events and stops after detach', () => {
    const t = new EventTarget();
    const seen: HeldKeys[] = [];
    const detach = attachDragKeys(t, [], (h) => seen.push(h));
    t.dispatchEvent(key('keydown', SHIFT));
    t.dispatchEvent(key('keydown', SHIFT)); // auto-repeat: no change
    t.dispatchEvent(key('keyup', SHIFT_UP));
    detach();
    t.dispatchEvent(key('keydown', ALT));
    expect(seen).toEqual([['shift'], []]);
  });
  it('blur clears the held keys', () => {
    const t = new EventTarget();
    const seen: HeldKeys[] = [];
    attachDragKeys(t, ['q'], (h) => seen.push(h));
    t.dispatchEvent(new Event('blur'));
    expect(seen).toEqual([[]]);
  });
});

describe('numberFocusKey', () => {
  it('↑ ↓ step, Shift = snap step, Alt = fine', () => {
    expect(numberFocusKey({ key: 'ArrowUp' }, 'mac')).toEqual({
      kind: 'step',
      dir: 1,
      size: 'step',
    });
    expect(numberFocusKey({ key: 'ArrowDown', shiftKey: true }, 'mac')).toEqual({
      kind: 'step',
      dir: -1,
      size: 'snap',
    });
    expect(numberFocusKey({ key: 'ArrowUp', altKey: true }, 'windows')).toEqual({
      kind: 'step',
      dir: 1,
      size: 'fine',
    });
  });
  it('Cmd+= on macOS, Ctrl+= elsewhere enters expression mode', () => {
    const eq = { key: '=', code: 'Equal' };
    expect(numberFocusKey({ ...eq, metaKey: true }, 'mac')).toEqual({ kind: 'expression' });
    expect(numberFocusKey({ ...eq, ctrlKey: true }, 'mac')).toBeNull();
    expect(numberFocusKey({ ...eq, ctrlKey: true }, 'windows')).toEqual({ kind: 'expression' });
    expect(numberFocusKey(eq, 'windows')).toBeNull();
    expect(numberFocusKey({ key: 'a' }, 'mac')).toBeNull();
  });
});

describe('colour channel keys', () => {
  it('maps Shift / H, S, V, Alt / A, R, G, B', () => {
    expect(heldColorChannel(['shift'])).toBe('h');
    expect(heldColorChannel(['h'])).toBe('h');
    expect(heldColorChannel(['s'])).toBe('s');
    expect(heldColorChannel(['v'])).toBe('v');
    expect(heldColorChannel(['alt'])).toBe('a');
    expect(heldColorChannel(['a'])).toBe('a');
    expect(heldColorChannel(['r'])).toBe('r');
    expect(heldColorChannel(['g'])).toBe('g');
    expect(heldColorChannel(['b'])).toBe('b');
  });
  it('the last held channel key wins; keyup falls back; none = pointer choice (null)', () => {
    let h = down([], letter('r'));
    h = down(h, letter('s'));
    expect(heldColorChannel(h)).toBe('s');
    h = up(h, letter('s'));
    expect(heldColorChannel(h)).toBe('r');
    h = up(h, letter('r'));
    expect(heldColorChannel(h)).toBeNull();
    expect(heldColorChannel(['q'])).toBeNull();
  });
});

describe('per-kind keys (data)', () => {
  it('position axis X / 0 and Y / 1', () => {
    expect(heldPositionAxis(['0'])).toBe('x');
    expect(heldPositionAxis(['x', 'y'])).toBe('y');
    expect(heldPositionAxis(['1'])).toBe('y');
    expect(heldPositionAxis([])).toBeNull();
  });
  it('angle A absolute / R relative, Shift or Q snap', () => {
    expect(heldAngleMode(['a'])).toBe('absolute');
    expect(heldAngleMode(['r'])).toBe('relative');
    expect(angleSnapHeld(['shift'])).toBe(true);
    expect(angleSnapHeld(['q'])).toBe(true);
    expect(angleSnapHeld(['alt'])).toBe(false);
  });
  it('time unit H / M / S / F', () => {
    expect(heldTimeUnit(['h'])).toBe('hour');
    expect(heldTimeUnit(['m'])).toBe('minute');
    expect(heldTimeUnit(['s'])).toBe('second');
    expect(heldTimeUnit(['f'])).toBe('frame');
  });
  it('checkbox T Y 1 P on, F N 0 M off', () => {
    for (const c of ['t', 'y', 'p']) expect(checkboxKey(letter(c))).toBe(true);
    expect(checkboxKey({ key: '1', code: 'Digit1' })).toBe(true);
    for (const c of ['f', 'n', 'm']) expect(checkboxKey(letter(c))).toBe(false);
    expect(checkboxKey({ key: '0', code: 'Digit0' })).toBe(false);
    expect(checkboxKey(letter('x'))).toBeNull();
  });
});
