/**
 * PK1 (`RENDER_RIFF_SMOKE`, main/smoke-output.ts): the output window opened with `?smoke=script`
 * runs this instead of the engine. It loads the project's scripts with the real loader (preload
 * `scripts.begin`, `import()` over `rr-script:` under the page's CSP, the API shims) and prints one
 * console line main reads: `[smoke-output] ok ...` or `[smoke-output] failed(<reason>)`.
 * Packaged builds honour it on purpose (the packaged smoke needs it); main only adds the query in
 * smoke mode, and the scripts it loads still go through main's loader and gate.
 */
import type { ScriptDiagnostic } from '../../../shared/scripts';
import { loadScripts, type ScriptLoad, type ScriptLoader } from './script-loader';

/** main/smoke-output.ts parses lines with this prefix. */
export const OUTPUT_SMOKE_PREFIX = '[smoke-output]';

const where = (d: ScriptDiagnostic): string =>
  d.line === null ? d.file : `${d.file}:${d.line}:${d.col ?? '?'}`;

/** Null = every served file was imported and evaluated and exported a component, else why not. */
export function outputSmokeProblem(
  load: Pick<ScriptLoad, 'files' | 'components' | 'diagnostics'>,
): string | null {
  const d = load.diagnostics[0];
  if (d)
    return d.line === null && d.message.includes(d.file) ? d.message : `${where(d)} ${d.message}`;
  if (load.files.length === 0) return 'main served no script files';
  if (load.components.length === 0) return 'no component definition was exported';
  return null;
}

export function outputSmokeLine(
  problem: string | null,
  counts?: { gen: number; files: number; components: number },
): string {
  if (problem !== null)
    return `${OUTPUT_SMOKE_PREFIX} failed(${problem.replace(/\s+/g, ' ').trim()})`;
  const c = counts ?? { gen: 0, files: 0, components: 0 };
  return `${OUTPUT_SMOKE_PREFIX} ok gen=${c.gen} files=${c.files} components=${c.components}`;
}

/** One load through `loader`; logs the one line (never throws). */
export async function runOutputScriptSmoke(
  loader: ScriptLoader,
  log: (line: string) => void,
): Promise<void> {
  try {
    const load = await loadScripts(loader, 'play');
    const problem = outputSmokeProblem(load);
    log(
      outputSmokeLine(problem, {
        gen: load.gen,
        files: load.files.length,
        components: load.components.length,
      }),
    );
  } catch (e) {
    log(outputSmokeLine(String(e)));
  }
}
