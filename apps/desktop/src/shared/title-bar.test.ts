import { describe, expect, it } from 'vitest';
import { TITLE_BAR_INSET, titleBarFromSearch } from './title-bar';

describe('title bar (U11)', () => {
  it('reads the kind from the query, unknown = none', () => {
    expect(titleBarFromSearch('?role=editor&titlebar=mac')).toBe('mac');
    expect(titleBarFromSearch('?titlebar=win')).toBe('win');
    expect(titleBarFromSearch('?titlebar=x')).toBe('none');
    expect(titleBarFromSearch('')).toBe('none');
  });
  it('macOS reserves the left, Windows the right, none nothing', () => {
    expect(TITLE_BAR_INSET.mac).toEqual({ left: 78, right: 0 });
    expect(TITLE_BAR_INSET.win).toEqual({ left: 0, right: 140 });
    expect(TITLE_BAR_INSET.none).toEqual({ left: 0, right: 0 });
  });
});
