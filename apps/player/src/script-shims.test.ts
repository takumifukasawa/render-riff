// F6-7: the shim files the player build writes (`rr/api/<module>.js`), checked against F6-5's
// rewrite (`exportShimPath`) and evaluated as real modules (the shim re-exports the installed API,
// the iPhone / MIDI stubs report "unavailable in the web player" and keep the defaults).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WEBGPU_PLAYER_PROFILE } from '@render-riff/features';
import { defineComponent, moduleRegistry } from '@render-riff/scene';
import { exportShimPath } from '../../desktop/src/main/script-transform';
import { SCRIPT_API_GLOBAL } from '../../desktop/src/shared/scripts';
import { installScriptApi, scriptApiOf } from '../../desktop/src/renderer/src/scripts/script-api';
import { playerShimFiles, shimPath, UNAVAILABLE_TEXT, type ShimFile } from './script-shims';
import { builtShimFiles, scriptModuleExports } from './shim-files';

/** Writes the files into a fresh folder (a fresh module instance per test). */
function writeFolder(files: readonly ShimFile[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'rr-player-shims-'));
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.text);
  }
  return dir;
}

const load = (dir: string, path: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ pathToFileURL(join(dir, path)).href);

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[SCRIPT_API_GLOBAL];
  vi.restoreAllMocks();
});

describe('player shims (F6-7)', () => {
  it('one file per script module of the real registry; iPhone / MIDI are stubs', () => {
    const files = builtShimFiles();
    expect(files.map((f) => f.path)).toEqual([
      'rr/api/render-riff.js',
      'rr/api/render-riff/iphone.js',
      'rr/api/render-riff/midi.js',
      // F5-7: no exports, so an empty shim (not a stub: importing it does nothing on the Mac either)
      'rr/api/render-riff/remote.js',
      'rr/api/render-riff/vfx.js',
    ]);
    const stubs = files.filter((f) => f.text.includes(UNAVAILABLE_TEXT)).map((f) => f.path);
    expect(stubs).toEqual(['rr/api/render-riff/iphone.js', 'rr/api/render-riff/midi.js']);
    expect(Object.keys(WEBGPU_PLAYER_PROFILE.unavailableModules ?? {}).sort()).toEqual([
      'render-riff/iphone',
      'render-riff/midi',
    ]);
  });

  it("F6-5's rewritten import resolves to a shim file from any script folder", () => {
    const paths = new Set(builtShimFiles().map((f) => f.path));
    for (const file of ['scripts/a.ts', 'scripts/deep/er/b.ts'])
      for (const name of Object.keys(scriptModuleExports(moduleRegistry))) {
        const spec = exportShimPath(file, name);
        expect(paths.has(posix.join(posix.dirname(file), spec)), `${file}: ${spec}`).toBe(true);
      }
  });

  it('a shim re-exports the installed API object (the same functions)', async () => {
    const dir = writeFolder(builtShimFiles());
    installScriptApi(scriptApiOf(moduleRegistry));
    const core = await load(dir, 'rr/api/render-riff.js');
    expect(core.defineComponent).toBe(defineComponent);
    expect(Object.keys(core).sort()).toEqual(scriptModuleExports(moduleRegistry)['render-riff']);
  });

  it('a stub warns "unavailable in the web player" and keeps the default values', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = writeFolder(builtShimFiles());
    installScriptApi(scriptApiOf(moduleRegistry));
    const iphone = await load(dir, 'rr/api/render-riff/iphone.js');
    const midi = await load(dir, 'rr/api/render-riff/midi.js');
    expect((iphone.getPose as () => unknown)()).toBeNull();
    expect((midi.cc as (ch: number, cc: number) => number)(1, 7)).toBe(0);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringMatching(/^render-riff\/iphone: unavailable in the web player \(/),
      expect.stringMatching(/^render-riff\/midi: unavailable in the web player \(/),
    ]);
  });

  it('without the API installed: a shim throws, a stub still links (names undefined)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = writeFolder(builtShimFiles());
    await expect(load(dir, 'rr/api/render-riff.js')).rejects.toThrow(
      'render-riff: the scripting API is not installed in this page',
    );
    const midi = await load(dir, 'rr/api/render-riff/midi.js');
    expect(Object.keys(midi).sort()).toEqual(['cc', 'ccRaw', 'notes']);
    expect(midi.cc).toBeUndefined();
  });

  it('refuses a module name that leaves rr/api and drops invalid export names', () => {
    expect(() => shimPath('../x')).toThrow();
    expect(() => shimPath('a/../../x')).toThrow();
    const [f] = playerShimFiles({ m: ['ok', 'not-valid', 'ok'] });
    expect(f!.text).toContain('export const { ok } = m;');
  });
});
