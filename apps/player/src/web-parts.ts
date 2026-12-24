/**
 * F6-6: the web player's parts for `startEngineService` (in the app: `window.api` from the
 * preload). Everything reads the exported folder relative to the page: sketch files (no fallback:
 * the export wrote every function file, F6-2), the scripts as `.js` (F6-5), the audio files
 * (offset 0, not background). No capture, no last-good, no session values, no MIDI.
 */
import type { AudioSnapshot } from '../../desktop/src/shared/audio-files';
import type { OutputAudioApi, ScriptsApi, SketchApi } from '../../desktop/src/shared/preload-api';
import { fetchFolderText, folderUrl, type FetchLike, type PlayerManifest } from './export-folder';

/** The default file of a sketch (`SketchApi.load`). */
const DEFAULT_SKETCH_FILE = 'acceleration.glsl';

export type WebParts = {
  sketch: SketchApi;
  scripts: ScriptsApi;
  outputAudio: OutputAudioApi;
  audioUrl: (file: string, mtimeMs: number) => string;
  scriptUrl: (gen: number, path: string) => string;
};

/** `scripts/a.ts` -> `scripts/a.js` (the exported name, F6-5 `exportedScriptPath`). */
export const exportedScript = (path: string): string => path.replace(/\.ts$/, '.js');

export function createWebParts(base: string, m: PlayerManifest, f: FetchLike): WebParts {
  let gen = 0;
  const audio: AudioSnapshot = {
    seq: 1,
    files: m.files
      .filter((x) => x.kind === 'audio')
      .map((x) => ({
        file: x.path,
        name: x.path.slice(x.path.lastIndexOf('/') + 1),
        bytes: x.bytes,
        mtimeMs: 0,
      })),
    truncated: false,
  };
  const filesIn = (name: string) =>
    m.files
      .map((x) => x.path)
      .filter((p) => p.startsWith(`${name}/`) && !p.slice(name.length + 1).includes('/'))
      .map((p) => p.slice(name.length + 1))
      .sort();
  const load = (name: string, file?: string) =>
    fetchFolderText(base, `${name}/${file ?? DEFAULT_SKETCH_FILE}`, f);
  return {
    sketch: {
      load: (name, file) => load(name, file),
      functionFiles: async () => ({ ...m.functionFiles }),
      list: async (name) => filesIn(name),
      save: () => Promise.reject(new Error('the player saves nothing')),
      replace: () => Promise.reject(new Error('the player saves nothing')),
      onExternalChange: () => () => {},
      // the exported files; they never change
      watchFolder: (folder, on) => {
        let open = true;
        Promise.all(
          filesIn(folder)
            .filter((file) => /\.(glsl|(material|post)\.json)$/.test(file))
            .map(async (file) => ({ file, text: await load(folder, file) })),
        ).then(
          (files) => open && on.onFiles(files),
          (e: unknown) => open && on.onError?.(e instanceof Error ? e.message : String(e)),
        );
        return () => void (open = false);
      },
    },
    scripts: {
      begin: async () => ({ gen: ++gen, files: [...m.scripts], edits: {}, diagnostics: [] }),
      heartbeat: () => {},
      onChanged: () => () => {},
    },
    outputAudio: {
      background: false,
      files: async () => audio,
      onFiles: () => () => {},
      avOffsetMs: async () => 0,
      onAvOffsetMs: () => () => {},
    },
    audioUrl: (file) => folderUrl(base, file),
    scriptUrl: (_gen, path) => new URL(folderUrl(base, exportedScript(path)), baseHref()).href,
  };
}

/** Absolute base for `import()` (a relative specifier would resolve against the module, not the page). */
const baseHref = (): string =>
  typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
