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
  uiLayout: {},
  assets: {},
} as unknown as PreloadApi;

describe('apiForRole', () => {
  it('the editor gets no compiler and no last-good; the output gets everything but the UI layout and the asset lists', () => {
    const editor = apiForRole('editor', full);
    expect('compiler' in editor).toBe(false);
    expect('lastGood' in editor).toBe(false);
    expect(Object.keys(editor).sort()).toEqual(
      ['assets', 'capture', 'engine', 'menu', 'placement', 'sketch', 'uiLayout', 'versions'].sort(),
    );
    const output = apiForRole('output', full);
    expect('uiLayout' in output).toBe(false);
    expect('assets' in output).toBe(false);
    expect(Object.keys(output).sort()).toEqual(
      Object.keys(full)
        .filter((k) => k !== 'uiLayout' && k !== 'assets')
        .sort(),
    );
  });
});
