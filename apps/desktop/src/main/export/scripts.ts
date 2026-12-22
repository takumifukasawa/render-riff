/**
 * F6-5 (plan f6-export): write the project's `scripts/**` as browser JS. Types are stripped and
 * specifiers rewritten by `transformScript` with target `export` (relative imports end in `.js`,
 * app modules point to the player's shim). Nothing touches the file system here: the caller
 * passes the script sources and a `write` function.
 */
import { posix } from 'node:path';
import { SCRIPTS_DIR, type ScriptDiagnostic, type ScriptModulesInfo } from '../../shared/scripts';
import { lexerReady, transformScript } from '../script-transform';

export type ExportScript = { path: string; source: string };

export type ExportScriptsInput = {
  /** Project scripts: project-relative path (`scripts/a.ts`) and source text. */
  scripts: readonly ExportScript[];
  modules: ScriptModulesInfo;
  /** Writes `text` to the export-relative `path` (`scripts/a.js`). */
  write: (path: string, text: string) => Promise<void> | void;
};

export type ExportScriptsResult = {
  /** Export-relative paths written (empty when `problems` is not). */
  written: string[];
  /** Strip errors, unknown / disabled modules, npm packages, missing files: reported, never kept. */
  problems: ScriptDiagnostic[];
};

/** `scripts/a/b.ts` -> `scripts/a/b.js`; null for what is not a script (`.d.ts`, other files). */
export function exportedScriptPath(path: string): string | null {
  if (
    !path.startsWith(`${SCRIPTS_DIR}/`) ||
    posix.extname(path) !== '.ts' ||
    path.endsWith('.d.ts')
  )
    return null;
  return `${path.slice(0, -3)}.js`;
}

export async function exportScripts(input: ExportScriptsInput): Promise<ExportScriptsResult> {
  await lexerReady;
  const list = input.scripts.filter((s) => exportedScriptPath(s.path) !== null);
  const files = new Set(list.map((s) => s.path));
  const outputs: { path: string; code: string }[] = [];
  const problems: ScriptDiagnostic[] = [];
  for (const s of list) {
    const t = transformScript(s.path, s.source, {
      files,
      modules: input.modules,
      target: 'export',
    });
    problems.push(...t.problems);
    outputs.push({ path: exportedScriptPath(s.path)!, code: t.code });
  }
  if (problems.length > 0) return { written: [], problems };
  for (const o of outputs) await input.write(o.path, o.code);
  return { written: outputs.map((o) => o.path), problems };
}
