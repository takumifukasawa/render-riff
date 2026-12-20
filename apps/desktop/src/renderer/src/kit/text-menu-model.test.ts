import { describe, expect, it } from 'vitest';
import { isTextSurface, textMenuEntries } from './text-menu-model';

describe('isTextSurface', () => {
  it('accepts text inputs, textareas and contenteditable', () => {
    expect(isTextSurface({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextSurface({ tagName: 'input', type: 'search' })).toBe(true);
    expect(isTextSurface({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextSurface({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });
  it('refuses buttons, checkboxes and plain elements', () => {
    expect(isTextSurface({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextSurface({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextSurface({ tagName: 'DIV' })).toBe(false);
    expect(isTextSurface(null)).toBe(false);
  });
});

describe('textMenuEntries', () => {
  const on = (s: Parameters<typeof textMenuEntries>[0]) =>
    Object.fromEntries(textMenuEntries(s).map((e) => [e.id, e.enabled]));
  it('an editable field with a selection offers everything', () => {
    expect(on({ editable: true, hasSelection: true, hasText: true })).toEqual({
      cut: true,
      copy: true,
      paste: true,
      selectAll: true,
    });
  });
  it('an empty editable field only offers Paste', () => {
    expect(on({ editable: true, hasSelection: false, hasText: false })).toEqual({
      cut: false,
      copy: false,
      paste: true,
      selectAll: false,
    });
  });
  it('a read-only field cannot Cut or Paste', () => {
    expect(on({ editable: false, hasSelection: true, hasText: true })).toEqual({
      cut: false,
      copy: true,
      paste: false,
      selectAll: true,
    });
  });
  it('always lists the four items in the usual order', () => {
    expect(
      textMenuEntries({ editable: true, hasSelection: false, hasText: false }).map((e) => e.id),
    ).toEqual(['cut', 'copy', 'paste', 'selectAll']);
  });
});
