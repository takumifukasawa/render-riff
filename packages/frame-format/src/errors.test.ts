import { describe, expect, it } from 'vitest';
import { createFrameFormatError, isFrameFormatError } from './errors';

describe('FrameFormatError', () => {
  it('has name, code, prefixed message and a stack', () => {
    const e = createFrameFormatError('truncated', 'short header');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('FrameFormatError');
    expect(e.code).toBe('truncated');
    expect(e.message).toBe('truncated: short header');
    expect(typeof e.stack).toBe('string');
    expect(isFrameFormatError(e)).toBe(true);
  });

  it('guard rejects other values', () => {
    expect(isFrameFormatError(new Error('x'))).toBe(false);
    expect(isFrameFormatError({ name: 'FrameFormatError', code: 'truncated' })).toBe(false);
    expect(isFrameFormatError(null)).toBe(false);
  });

  it('structured clone keeps the message but not the custom name (no guard relies on it)', () => {
    const c = structuredClone(createFrameFormatError('bad-meta', 'm'));
    expect(c.message).toBe('bad-meta: m');
    expect(isFrameFormatError(c)).toBe(false);
  });
});
