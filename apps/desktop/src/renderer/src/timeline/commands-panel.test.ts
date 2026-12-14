import { describe, expect, it } from 'vitest';
import { skippedHint } from './commands-panel';

describe('skippedHint (RC4)', () => {
  it('names the keys left alone; nothing skipped, no hint', () => {
    expect(skippedHint(0)).toBeNull();
    expect(skippedHint(undefined)).toBeNull();
    expect(skippedHint(1)).toBe('1 key left alone (not numbers)');
    expect(skippedHint(2)).toBe('2 keys left alone (not numbers)');
  });
  it('reads the skipped count of a command answer', () => {
    expect(skippedHint({ seq: 3, keys: 1, skipped: 2 })).toBe('2 keys left alone (not numbers)');
    expect(skippedHint({ seq: 3 })).toBeNull();
    expect(skippedHint('x')).toBeNull();
  });
});
