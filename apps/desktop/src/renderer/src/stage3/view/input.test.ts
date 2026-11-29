import { describe, expect, it } from 'vitest';
import {
  freeCameraKey,
  isEditableTarget,
  isViewSwitch,
  stage3ActionKey,
  VIEW_SWITCH_COMMAND,
} from './input';

const k = (
  key: string,
  o: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {},
) => ({
  key,
  metaKey: o.meta ?? false,
  ctrlKey: o.ctrl ?? false,
  shiftKey: o.shift ?? false,
  altKey: o.alt ?? false,
});

describe('stage-3 shortcuts', () => {
  it('plain V (camera.next) only outside text fields; the modified chords are keymap rows', () => {
    expect(isViewSwitch(k('v'), false)).toBe(true);
    expect(isViewSwitch(k('v'), true)).toBe(false);
    expect(isViewSwitch(k('v', { meta: true }), false)).toBe(false); // Cmd+V = paste
    // C401: Cmd/Ctrl+Shift+V (camera.next) / +Alt (camera.previous) are commands/keymap.ts rows
    expect(isViewSwitch(k('v', { meta: true, shift: true }), true)).toBe(false);
    expect(isViewSwitch(k('V', { shift: true }), false)).toBe(false);
    expect(isViewSwitch(k('v', { alt: true }), false)).toBe(false);
    expect(VIEW_SWITCH_COMMAND).toBe('camera.next');
  });

  it('recognises editable targets', () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(isEditableTarget({ tagName: 'CANVAS' } as unknown as EventTarget)).toBe(false);
  });

  it('maps free-camera keys', () => {
    expect(freeCameraKey('W')).toEqual({ dolly: 0.15 });
    expect(freeCameraKey('f')).toEqual({ reframe: true });
    expect(freeCameraKey('x')).toBeNull();
  });
});

describe('stage-3 action keys', () => {
  it('C places the cube, B cycles the debug view, only without text focus / modifiers', () => {
    expect(stage3ActionKey(k('c'), false)).toBe('placeCube');
    expect(stage3ActionKey(k('B'), false)).toBe('cycleDebug');
    expect(stage3ActionKey(k('c'), true)).toBeNull();
    expect(stage3ActionKey(k('c', { meta: true }), false)).toBeNull();
    expect(stage3ActionKey(k('b', { shift: true }), false)).toBeNull();
    expect(stage3ActionKey(k('o'), false)).toBe('cycleOrientation');
    expect(stage3ActionKey(k('o'), true)).toBeNull();
    expect(stage3ActionKey(k('O', { shift: true }), false)).toBeNull();
    expect(stage3ActionKey(k('w'), false)).toBeNull();
  });
});
