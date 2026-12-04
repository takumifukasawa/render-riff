// SV02 development flag: the page reads `engineGizmos=1` (main/engine-gizmos-flag.ts appends it).
import { describe, expect, it } from 'vitest';
import { engineGizmosOn, engineGizmosRequested } from './engine-gizmos-flag';

describe('engine gizmos flag, page side (SV02)', () => {
  it('on only with engineGizmos=1; off by default and outside a page', () => {
    expect(engineGizmosRequested('?role=editor&titlebar=mac&engineGizmos=1')).toBe(true);
    expect(engineGizmosRequested('?role=output&titlebar=none')).toBe(false);
    expect(engineGizmosRequested('?engineGizmos=0')).toBe(false);
    expect(engineGizmosOn()).toBe(false);
  });
});
