import { describe, expect, it } from 'vitest';
import { fitTabs } from './tab-fit';

describe('fitTabs (function tabs overflow, U05)', () => {
  it('everything fits: all visible, no overflow', () => {
    expect(fitTabs([50, 50, 50], 150, 30, 0)).toEqual({ visible: [0, 1, 2], hidden: [] });
  });

  it('too wide: leading tabs that fit next to the More button, the rest overflow', () => {
    expect(fitTabs([50, 50, 50, 50], 150, 30, 0)).toEqual({ visible: [0, 1], hidden: [2, 3] });
  });

  it('the active tab is always shown, replacing the last fitting ones', () => {
    expect(fitTabs([50, 50, 50, 50], 150, 30, 3)).toEqual({ visible: [0, 3], hidden: [1, 2] });
    expect(fitTabs([50, 50, 50, 90], 150, 30, 3)).toEqual({ visible: [3], hidden: [0, 1, 2] });
  });

  it('even an active tab wider than the strip stays visible', () => {
    expect(fitTabs([50, 500, 50], 120, 30, 1)).toEqual({ visible: [1], hidden: [0, 2] });
  });

  it('no tabs / unknown active', () => {
    expect(fitTabs([], 100, 30, 0)).toEqual({ visible: [], hidden: [] });
    expect(fitTabs([80, 80], 100, 30, -1)).toEqual({ visible: [0], hidden: [1] });
  });
});
