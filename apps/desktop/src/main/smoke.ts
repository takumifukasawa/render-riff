import type { CompileRequest, CompileResponse } from '../shared/compiler-protocol';

/**
 * Honoured in packaged builds on purpose: `npm run smoke:packaged` depends on it. Acceptable
 * because smoke mode can only compile the bundled default sketch through the utility, print one
 * line and exit; it opens no window, takes no input and writes no files from the environment.
 */
export function isSmokeMode(env: Record<string, string | undefined>): boolean {
  return env['RENDER_RIFF_SMOKE'] === '1';
}

export interface SmokeDeps {
  compile(req: CompileRequest): Promise<CompileResponse>;
  loadDefaultSketch(): Promise<string>;
  wasmEntry: string;
  isPackaged: boolean;
  log(line: string): void;
}

/** Compile the default sketch once through the real utility process. Returns the exit code. */
export async function runSmoke(deps: SmokeDeps): Promise<number> {
  const code = await deps.loadDefaultSketch();
  const res = await deps.compile({
    sketchPath: 'smoke.riff',
    fragmentId: 'acceleration',
    code,
    revision: 1,
  });
  const ok = res.result?.ok === true && res.hostError === null;
  deps.log(
    `[smoke] ok=${String(ok)} wgslLen=${res.result?.wgsl?.length ?? 0} wasmLoads=${res.wasmLoads} ` +
      `hostError=${String(res.hostError)} packaged=${String(deps.isPackaged)} wasm=${deps.wasmEntry}`,
  );
  return ok ? 0 : 1;
}
