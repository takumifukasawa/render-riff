/**
 * The editor window's `diagnostics.get` (AI03, decision 0021 C): the structured GLSL errors of
 * every editable function, from the function sessions the Code panel reads. Positions are
 * 1-based line / column (UTF-16 units) inside the text the last editor apply compiled (the
 * editor text when none); null when the compiler gave no position in the user's code.
 */
import type { DiagnosticsGetResult, GlslDiagnostic } from '../../../../shared/api/methods-document';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import { lineColAt } from '../../functions/diagnostics';
import type { FunctionRegistry } from '../../editor/functions/registry';
import { absoluteFile } from '../../functions/function-table';
import {
  diagnosticsFunctionSessions,
  diagnosticsTextFunctionSessions,
  type FunctionSessions,
} from '../../editor/functions/sessions';

// F6-4: `absoluteFile` lives in the neutral `functions/function-table.ts` (the output side's script
// errors use it too).
export { absoluteFile } from '../../functions/function-table';

export function toGlslDiagnostic(
  fn: string,
  d: EditorDiagnostic,
  text: string | null,
  root: string | null = null,
): GlslDiagnostic {
  const pos = d.position ?? (d.range && text !== null ? lineColAt(text, d.range.from) : null);
  return {
    function: fn,
    file: d.path,
    path: absoluteFile(root, d.path),
    line: pos?.line ?? null,
    col: pos?.col ?? null,
    message: d.message,
    stage: d.stage,
  };
}

/** Every function with diagnostics, in registry order (then any session the registry lacks). */
export function diagnosticsGet(
  registry: FunctionRegistry | null,
  sessions: FunctionSessions,
  root: string | null = null,
): DiagnosticsGetResult {
  const ids = [...(registry?.fns.map((f) => f.id) ?? [])];
  for (const id of sessions.by.keys()) if (!ids.includes(id)) ids.push(id);
  const out: GlslDiagnostic[] = [];
  for (const id of ids) {
    // the text that was compiled (an API `text` may differ from the editor's)
    const text = diagnosticsTextFunctionSessions(sessions, id);
    for (const d of diagnosticsFunctionSessions(sessions, id))
      out.push(toGlslDiagnostic(id, d, text, root));
  }
  return { diagnostics: out };
}
