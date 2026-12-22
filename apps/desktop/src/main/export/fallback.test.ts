import { describe, expect, it } from 'vitest';
import { findFallback, withoutFallback } from './fallback';

describe('findFallback (F6-10)', () => {
  it('finds none, or the preferred one', () => {
    expect(findFallback(['export.json', 'index.html'])).toBeNull();
    expect(findFallback(['fallback.jpg', 'fallback.png'])).toBe('fallback.png');
    expect(findFallback(['fallback.png', 'fallback.webm', 'fallback.mp4'])).toBe('fallback.mp4');
  });
  it('ignores other names, other extensions and nested paths', () => {
    expect(
      findFallback(['fallback.gif', 'Fallback.mp4', 'sub/fallback.mp4', 'fallback.mp4.txt']),
    ).toBeNull();
  });
  it('withoutFallback drops only the fallback media', () => {
    expect(withoutFallback(['fallback.mp4', 'a.txt', 'fallback.gif'])).toEqual([
      'a.txt',
      'fallback.gif',
    ]);
  });
});
