import { describe, expect, it } from 'vitest';
import { runExample } from './basic';

describe('scene example', () => {
  it('runs behaviours and composes the hierarchy', () => {
    const lines: string[] = [];
    expect(runExample((l) => lines.push(l))).toEqual([2, 1, 0]);
    expect(lines).toEqual([
      'start cube',
      'fixed cube dt=0.016666666666666666',
      'update cube t=0.016',
    ]);
  });
});
