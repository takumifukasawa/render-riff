import type { CompileRequest, CompileResponse } from './compiler-protocol';

/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface PreloadApi {
  versions: { electron: string; chrome: string };
  compiler: {
    /** Only (sketchPath, fragmentId, code, revision) crosses; the reply echoes the revision. */
    compile(req: CompileRequest): Promise<CompileResponse>;
  };
}
