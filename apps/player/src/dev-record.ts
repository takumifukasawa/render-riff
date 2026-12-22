/**
 * F6-6 dev only (never in a build: imported behind `import.meta.env.DEV`): compile with the dev
 * server's Node compiler (`/__dev/compile`, vite.config.ts), which records each success under its
 * `shaderKey` for `/__dev/save`. The dev stand-in for the export's recorded table (F6-3 / F6-8).
 */
import type { CompileRequest, CompileResponse } from '../../desktop/src/shared/compiler-protocol';
import type { SketchApi } from '../../desktop/src/shared/preload-api';
import type { TableCompiler } from './shader-compiler';

/**
 * A function file missing from the fixture is written with its default text (`/__dev/file`), as
 * the exporter writes default bodies (F6-2), and the default is answered.
 */
export function devRecordSketch(s: SketchApi): SketchApi {
  return {
    ...s,
    load: (name, file, fallback) =>
      s.load(name, file).catch(async (e: unknown) => {
        if (fallback === undefined) throw e;
        const path = `${name}/${file ?? 'acceleration.glsl'}`;
        await fetch('/__dev/file', {
          method: 'POST',
          body: JSON.stringify({ path, text: fallback }),
        });
        return fallback;
      }),
  };
}

export function devRecordCompiler(): TableCompiler {
  return {
    async compile(req: CompileRequest): Promise<CompileResponse> {
      const r = await fetch('/__dev/compile', { method: 'POST', body: JSON.stringify(req) });
      return (await r.json()) as CompileResponse;
    },
    async restart() {},
  };
}
