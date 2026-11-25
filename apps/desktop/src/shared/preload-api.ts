import type { CompileRequest, CompileResponse } from './compiler-protocol';

/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface SketchApi {
  load(name: string): Promise<string>;
  save(name: string, text: string): Promise<void>;
  /** Fires when the file changes on disk outside this app. Returns an unsubscribe function. */
  onExternalChange(cb: (change: { name: string; text: string }) => void): () => void;
}

export interface PreloadApi {
  versions: { electron: string; chrome: string };
  compiler: {
    /** Only (sketchPath, fragmentId, code, revision) crosses; the reply echoes the revision. */
    compile(req: CompileRequest): Promise<CompileResponse>;
  };
  sketch: SketchApi;
}
