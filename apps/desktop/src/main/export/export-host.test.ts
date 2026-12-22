import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, ipcMain: {} }));

import type { ExportReport, ExportWindowInfo } from '../../shared/export/report';
import { createExportHost, exportDialogHook, playerBuildDir } from './export-host';
import type { ExportDeps } from './write';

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

describe('createExportHost (F6-R2)', () => {
  const info = { scene: 'main' } as ExportWindowInfo;
  const setup = () => {
    let root = '/p1';
    const seen: { deps: ExportDeps; dir: string | null }[] = [];
    let unblock: () => void = () => {};
    const gate = new Promise<void>((r) => (unblock = r));
    const host = createExportHost(() => root, {
      write: async (deps, _i, dir) => {
        seen.push({ deps, dir });
        if (seen.length === 1) await gate;
        return { ok: true } as ExportReport;
      },
      userDataDir: () => '/ud',
      playerDir: () => '/player',
      functionFiles: async (dir) => ({ from: dir }),
    });
    return { host, seen, unblock, switchTo: (r: string) => (root = r) };
  };

  it('conc-8: the project and its function files are taken when the run is asked for', async () => {
    const s = setup();
    const first = s.host.run(info, '/out1');
    const second = s.host.run(info, '/out2');
    s.unblock();
    await first;
    await second;
    expect(s.seen[1]!.deps.projectDir).toBe('/p1');
    expect(await s.seen[1]!.deps.functionFiles()).toEqual({ from: '/p1' });
  });

  it('conc-8: a project switched while the run waited stops it', async () => {
    const s = setup();
    const first = s.host.run(info, '/out1');
    const second = s.host.run(info, '/out2');
    await vi.waitFor(() => expect(s.seen.length).toBe(1)); // the first is writing
    s.switchTo('/p2');
    s.unblock();
    await first;
    await expect(second).rejects.toThrow(/project was switched/);
  });

  it('conc-1: every run checks its folder like the picker (real path, project, app data)', async () => {
    const s = setup();
    s.unblock();
    await s.host.run(info, '/out1');
    const check = await s.seen[0]!.deps.checkDir!('relative/x');
    expect(check).toEqual({ ok: false, reason: 'The folder path must be absolute' });
  });
});
