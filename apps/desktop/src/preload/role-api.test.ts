import { describe, expect, it } from 'vitest';
import type { PreloadApi } from '../shared/preload-api';
import { apiForRole } from './role-api';

const full = {
  versions: { electron: '', chrome: '' },
  compiler: {},
  lastGood: {},
  sketch: {},
  capture: {},
  menu: {},
  engine: {},
  placement: {},
} as unknown as PreloadApi;

describe('apiForRole', () => {
  it('the editor gets no compiler and no last-good; the output gets everything', () => {
    const editor = apiForRole('editor', full);
    expect('compiler' in editor).toBe(false);
    expect('lastGood' in editor).toBe(false);
    expect(Object.keys(editor).sort()).toEqual(
      ['capture', 'engine', 'menu', 'placement', 'sketch', 'versions'].sort(),
    );
    expect(apiForRole('output', full)).toBe(full);
  });
});
