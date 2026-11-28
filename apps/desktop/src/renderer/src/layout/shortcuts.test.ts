import { describe, expect, it } from 'vitest';
import { nextLayout } from './shortcuts';

describe('layout mode', () => {
  it('toggles overlay and split', () => {
    expect(nextLayout('overlay')).toBe('split');
    expect(nextLayout('split')).toBe('overlay');
  });
});
