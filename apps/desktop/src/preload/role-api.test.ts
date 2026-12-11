import { describe, expect, it } from 'vitest';
import type { PreloadApi } from '../shared/preload-api';
import { apiForRole } from './role-api';

const full = {
  versions: { electron: '', chrome: '' },
  compiler: {},
  lastGood: {},
  sessionValues: {},
  sketch: {},
  timelineFiles: {},
  capture: {},
  menu: {},
  engine: {},
  placement: {},
  uiLayout: {},
  assets: {},
  scene: {},
  playSettings: {},
  project: {},
  chrome: {},
  control: {},
  scripts: {},
} as unknown as PreloadApi;

describe('apiForRole', () => {
  it('the editor gets no compiler and no last-good; the output gets everything but the UI layout, the asset lists and the scene files', () => {
    const editor = apiForRole('editor', full);
    expect('compiler' in editor).toBe(false);
    expect('lastGood' in editor).toBe(false);
    expect('sessionValues' in editor).toBe(false);
    expect('scripts' in editor).toBe(false); // SB02: the output window loads the scripts
    expect(Object.keys(editor).sort()).toEqual(
      [
        'assets',
        'capture',
        'chrome',
        'control',
        'engine',
        'menu',
        'placement',
        'playSettings',
        'project',
        'scene',
        'sketch',
        'timelineFiles',
        'uiLayout',
        'versions',
      ].sort(),
    );
    const output = apiForRole('output', full);
    expect('uiLayout' in output).toBe(false);
    expect('assets' in output).toBe(false);
    expect('scene' in output).toBe(false);
    expect('chrome' in output).toBe(false); // UI04: the editor's own title bar
    expect('project' in output).toBe(false); // PJ02: the editor opens / switches projects
    expect('playSettings' in output).toBe(false); // P404: the editor owns the Play state
    expect(Object.keys(output).sort()).toEqual(
      Object.keys(full)
        .filter(
          (k) => !['uiLayout', 'assets', 'scene', 'playSettings', 'project', 'chrome'].includes(k),
        )
        .sort(),
    );
  });
});
