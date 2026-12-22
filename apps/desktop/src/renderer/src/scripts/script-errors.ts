/**
 * EDITOR window (RV02, decision 0022 E): the scripts' exceptions of the current run, for
 * `diagnostics.get` (stage `Script`) next to the Console's `script.error` lines. The page keeps
 * the output's `script.error` events from Play / Restart until the next Play / Restart (an
 * exception turns its instance off until Restart, so the list says what is off now and what was
 * off in the last run). `file` / `line` come along when the output knows them.
 *
 * Plain data + functions.
 */
import type { GlslDiagnostic } from '../../../shared/api/methods-document';
import { absoluteFile } from '../functions/function-table';
import type { ScriptErrorEvent, ScriptsStateEvent } from '../host/protocol';

/** At most this many are kept (the oldest go first). */
export const MAX_SCRIPT_ERRORS = 100;

export type ScriptErrors = { list: ScriptErrorEvent[] };

export function createScriptErrors(): ScriptErrors {
  return { list: [] };
}

export function addScriptError(s: ScriptErrors, e: ScriptErrorEvent): void {
  s.list.push(e);
  if (s.list.length > MAX_SCRIPT_ERRORS) s.list.splice(0, s.list.length - MAX_SCRIPT_ERRORS);
}

export function clearScriptErrors(s: ScriptErrors): void {
  s.list.length = 0;
}

/** CA3: the stage as messages name it (`update`; an event handler: `event "hit"`). */
export const componentStageLabel = (e: { stage: string; event?: string | undefined }): string =>
  e.stage === 'event' && e.event !== undefined ? `event "${e.event}"` : e.stage;

/** The kept exceptions as `diagnostics.get` entries (stage `Script`), oldest first. */
export function scriptDiagnostics(s: ScriptErrors, root: string | null): GlslDiagnostic[] {
  return s.list.map((e) => {
    const where = {
      file: e.file ?? '',
      path: e.file ? absoluteFile(root, e.file) : '',
      line: e.line ?? null,
      col: e.col ?? null, // SB02: the source column of a project script
      stage: 'Script',
    };
    return e.kind === 'component'
      ? {
          function: e.componentType,
          componentType: e.componentType,
          ...where,
          message: `${e.entityName} (${e.entity}/${e.component}): ${componentStageLabel(e)} threw: ${e.message}`,
        }
      : {
          function: `${e.module} system`,
          ...where,
          message: `${e.module} system (${e.stage}, ${e.order}) threw: ${e.message}`,
        };
  });
}

/**
 * SB02: the load problems of the project scripts the output loaded last (`scripts.state`):
 * strip / syntax errors, missing or refused imports, top-level throws, duplicate component ids.
 * `function` = the script file.
 */
export function scriptLoadDiagnostics(
  state: Pick<ScriptsStateEvent, 'diagnostics'> | null,
  root: string | null,
): GlslDiagnostic[] {
  return (state?.diagnostics ?? []).map((d) => ({
    function: d.file,
    file: d.file,
    path: absoluteFile(root, d.file),
    line: d.line,
    col: d.col,
    message: d.message,
    stage: 'Script',
  }));
}

let page: ScriptErrors | null = null;

/** The page's list (the editor boot feeds it; `diagnostics.get` reads it). */
export function getScriptErrors(): ScriptErrors {
  return (page ??= createScriptErrors());
}
