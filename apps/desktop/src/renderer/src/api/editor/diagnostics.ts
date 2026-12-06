/**
 * The editor window's `diagnostics.get` (AI03, decision 0021 C): the structured GLSL errors of
 * every editable function, from the function sessions the Code panel reads. Positions are
 * 1-based line / column (UTF-16 units) inside the text the last editor apply compiled (the
 * editor text when none); null when the compiler gave no position in the user's code.
 */
import type { DiagnosticsGetResult, GlslDiagnostic } from '../../../../shared/api/methods-document';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import type { FunctionRegistry } from '../../editor/functions/registry';
import {
  diagnosticsFunctionSessions,
  diagnosticsTextFunctionSessions,
  type FunctionSessions,
} from '../../editor/functions/sessions';

/** 1-based line / column of UTF-16 offset `at` in `text` (clamped to the text). */
export function lineColAt(text: string, at: number): { line: number; col: number } {
  const end = Math.max(0, Math.min(at, text.length));
  let line = 1;
  let lineStart = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < end; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, col: end - lineStart + 1 };
}

/**
 * The absolute path of a compiler label (`sketches/<sketch>/<file>`, `/`-separated) under the
 * project folder `root`: the folder IS the sketches root (`<root>/<sketch>/<file>`), so the
 * label's `sketches/` is dropped. The folder's own separator is used; an unknown root or an
 * absolute label stays as it is.
 */
export function absoluteFile(root: string | null, label: string): string {
  if (root === null || label.startsWith('/') || /^[A-Za-z]:[\\/]/.test(label)) return label;
  const file = label.replace(/^sketches\//, '');
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const rel = sep === '/' ? file : file.replaceAll('/', sep);
  return root.endsWith(sep) ? `${root}${rel}` : `${root}${sep}${rel}`;
}

export function toGlslDiagnostic(
  fn: string,
  d: EditorDiagnostic,
  text: string | null,
  root: string | null = null,
): GlslDiagnostic {
  const pos = d.range && text !== null ? lineColAt(text, d.range.from) : null;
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
