import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, ipcMain: {} }));

import { exportDialogHook, playerBuildDir } from './export-host';

describe('playerBuildDir', () => {
  const base = { appPath: '/repo/apps/desktop', resourcesPath: '/App/Contents/Resources' };
  it('packaged: the shipped resources, whatever the environment says', () => {
    expect(playerBuildDir({ ...base, packaged: true, env: { RENDER_RIFF_PLAYER_DIR: '/x' } })).toBe(
      '/App/Contents/Resources/player',
    );
  });
  it('unpackaged: apps/player/dist, or the override', () => {
    expect(playerBuildDir({ ...base, packaged: false, env: {} })).toBe('/repo/apps/player/dist');
    expect(
      playerBuildDir({ ...base, packaged: false, env: { RENDER_RIFF_PLAYER_DIR: '/x' } }),
    ).toBe('/x');
  });
});

describe('exportDialogHook', () => {
  it('only an unpackaged e2e build answers from the test hook (null = cancel)', () => {
    const env = { RENDER_RIFF_E2E: '1' };
    expect(exportDialogHook({ packaged: false, env, hook: '/out' })).toEqual({ path: '/out' });
    expect(exportDialogHook({ packaged: false, env, hook: null })).toEqual({ path: null });
    // unset = the real in-app browser
    expect(exportDialogHook({ packaged: false, env, hook: undefined })).toBeNull();
    expect(exportDialogHook({ packaged: true, env, hook: '/out' })).toBeNull();
    expect(exportDialogHook({ packaged: false, env: {}, hook: '/out' })).toBeNull();
  });
});
