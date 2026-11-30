import { describe, expect, it } from 'vitest';
import { isDesignedTitleBar, TITLE_BAR_INSET, titleBarFromSearch } from './title-bar';

describe('title bar (U11, UI04)', () => {
  it('reads the kind from the query, unknown = none', () => {
    expect(titleBarFromSearch('?role=editor&titlebar=mac')).toBe('mac');
    expect(titleBarFromSearch('?titlebar=win')).toBe('win');
    expect(titleBarFromSearch('?titlebar=linux')).toBe('linux');
    expect(titleBarFromSearch('?titlebar=x')).toBe('none');
    expect(titleBarFromSearch('')).toBe('none');
  });
  it('only macOS reserves room in the header (the traffic lights); the others draw their own bar', () => {
    expect(TITLE_BAR_INSET.mac).toEqual({ left: 78, right: 0 });
    for (const k of ['none', 'win', 'linux'] as const)
      expect(TITLE_BAR_INSET[k]).toEqual({ left: 0, right: 0 });
  });
  it('Windows and Linux get the designed title bar, macOS and none do not', () => {
    expect(isDesignedTitleBar('win')).toBe(true);
    expect(isDesignedTitleBar('linux')).toBe(true);
    expect(isDesignedTitleBar('mac')).toBe(false);
    expect(isDesignedTitleBar('none')).toBe(false);
  });
});
