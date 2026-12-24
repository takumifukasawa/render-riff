// F6-4: the compiler diagnostic conversion the engine side runs (`live/apply-controller.ts`), kept
// out of `editor/` so the output side does not import the editor. The diagnostic types stay in
// `editor/diagnostics.ts` (type imports are erased at build time).
import type { EditorDiagnostic } from '../editor/diagnostics';

/** Structural subset of the shader-compiler `Diagnostic`. */
export interface CompilerDiagnosticLike {
  stage: 'template' | 'parse' | 'validate' | 'write';
  message: string;
  location: { fragmentId: string | null; utf16: { start: number; end: number } } | null;
}

const STAGE_MAP = {
  template: 'Pipeline',
  parse: 'Parse',
  validate: 'Validate',
  write: 'Write',
} as const;

/**
 * Convert a compiler diagnostic. Only a location owned by `fragmentId` (the edited fragment)
 * yields a range; template-owned (`fragmentId === null`) positions are not user code.
 */
export function fromCompilerDiagnostic(
  d: CompilerDiagnosticLike,
  path: string,
  fragmentId = 'acceleration',
  wgsl?: EditorDiagnostic['wgsl'],
): EditorDiagnostic {
  const loc = d.location;
  const range =
    loc && loc.fragmentId === fragmentId ? { from: loc.utf16.start, to: loc.utf16.end } : null;
  return { path, stage: STAGE_MAP[d.stage], message: d.message, range, ...(wgsl ? { wgsl } : {}) };
}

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
