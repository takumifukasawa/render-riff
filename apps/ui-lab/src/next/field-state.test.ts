import { describe, expect, it } from 'vitest';
import { fieldState, fieldStateAttrs, stateProps } from './field-state';

describe('field state (UL2a5)', () => {
  it('disabled wins over invalid', () => {
    expect(fieldState({})).toBe('normal');
    expect(fieldState({ invalid: true })).toBe('invalid');
    expect(fieldState({ disabled: true, invalid: true })).toBe('disabled');
  });
  it('attributes for the shared styles and ARIA', () => {
    expect(fieldStateAttrs({})).toEqual({});
    expect(fieldStateAttrs({ disabled: true })).toEqual({
      'data-field-state': 'disabled',
      'aria-disabled': true,
    });
    expect(fieldStateAttrs({ invalid: true })).toEqual({
      'data-field-state': 'invalid',
      'aria-invalid': true,
    });
  });
  it('a switch value becomes props', () => {
    expect(stateProps('normal')).toEqual({ disabled: undefined, invalid: undefined });
    expect(stateProps('disabled').disabled).toBe(true);
    expect(stateProps('invalid').invalid).toBe(true);
  });
});
