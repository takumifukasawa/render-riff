// T313: the LSUIElement Electron copy that every non-interactive launcher runs
// (scripts/electron-bg.mjs), and parity of its background-mode rule with the app's own.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  electronBgEnv,
  electronBgExecutable,
  ensureElectronBg,
  isBackgroundMode as launcherIsBackground,
} from '../../../../scripts/electron-bg.mjs';
import { isBackgroundMode as appIsBackground } from './window-options';

describe('launcher background-mode rule', () => {
  it('matches the app main process (window-options.ts) for every flag combination', () => {
    for (const bg of [undefined, '', '0', '1', 'true'])
      for (const cc of [undefined, '', '1']) {
        const env = { RENDER_RIFF_BACKGROUND: bg, CLAUDECODE: cc };
        expect(launcherIsBackground(env), JSON.stringify(env)).toBe(appIsBackground(env));
      }
  });
});

const mac = process.platform === 'darwin';
describe.runIf(mac)('LSUIElement Electron copy (macOS)', () => {
  it('builds an Electron.app whose Info.plist has LSUIElement=true and a valid ad-hoc seal', () => {
    const dir = ensureElectronBg({ quiet: true });
    expect(dir).not.toBeNull();
    const app = join(dir!, 'Electron.app');
    const plist = join(app, 'Contents', 'Info.plist');
    const flag = execFileSync('plutil', ['-extract', 'LSUIElement', 'raw', plist], {
      encoding: 'utf8',
    }).trim();
    expect(flag).toBe('true');
    expect(() => execFileSync('codesign', ['--verify', '--deep', app])).not.toThrow();
  }, 60_000);

  it('is idempotent (a second call does not rebuild) and exposes the launcher env', () => {
    const dir = ensureElectronBg({ quiet: true })!;
    const stamp = join(dir, 'stamp.json');
    const before = statSync(stamp).mtimeMs;
    expect(ensureElectronBg({ quiet: true })).toBe(dir);
    expect(statSync(stamp).mtimeMs).toBe(before);

    const exe = electronBgExecutable({ quiet: true })!;
    expect(exe.startsWith(join(dir, 'Electron.app', 'Contents', 'MacOS'))).toBe(true);
    expect(existsSync(exe)).toBe(true);
    // electron npm package reads ELECTRON_OVERRIDE_DIST_PATH, electron-vite ELECTRON_EXEC_PATH.
    expect(electronBgEnv({ quiet: true })).toEqual({
      ELECTRON_OVERRIDE_DIST_PATH: dir,
      ELECTRON_EXEC_PATH: exe,
    });
  }, 60_000);
});
