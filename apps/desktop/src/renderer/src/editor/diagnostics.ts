import type { Diagnostic as LintDiagnostic } from '@codemirror/lint';

/** Processing stage shown in the UI. */
/** `Host`: the compiler host (utility process / IPC) failed, not the shader. */
export type UiStage = 'Parse' | 'Validate' | 'Write' | 'WebGPU' | 'Pipeline' | 'Host';

/** Half-open UTF-16 range. */
export interface Utf16Range {
  from: number;
  to: number;
}

/** A diagnostic as the editor and the diagnostics panel consume it. */
export interface EditorDiagnostic {
  /** Where the problem comes from, e.g. `sketches/default/acceleration.glsl` or a settings path. */
  path: string;
  stage: UiStage;
  message: string;
  /** UTF-16 range in the edited GLSL. `null`: no user location, so never underlined. */
  range: Utf16Range | null;
  /** Generated WGSL and, if known, the referenced UTF-16 range and 1-based line:column inside it. */
  wgsl?: { text: string; range?: Utf16Range; position?: { line: number; column: number } };
}

/**
 * True when the compiler host gave up (crash cap): only a restart brings it back, so the
 * diagnostics area offers a "Restart compiler" action (the host reports `compiler unavailable`).
 */
export function isCompilerUnavailable(list: readonly EditorDiagnostic[]): boolean {
  return list.some((d) => d.stage === 'Host' && d.message.includes('compiler unavailable'));
}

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

/** Clamp to the document; an empty range is widened to one character so it stays visible. */
export function clampRange(r: Utf16Range, docLength: number): Utf16Range | null {
  if (!Number.isFinite(r.from) || !Number.isFinite(r.to)) return null;
  let from = Math.max(0, Math.min(r.from, docLength));
  let to = Math.max(from, Math.min(r.to, docLength));
  if (to === from) {
    if (to < docLength) to += 1;
    else if (from > 0) from -= 1;
    else return null;
  }
  return { from, to };
}

/** Positionless diagnostics (and ones whose range collapses) are returned in `panelOnly`. */
export function splitDiagnostics(
  list: readonly EditorDiagnostic[],
  docLength: number,
): { underlined: { diag: EditorDiagnostic; range: Utf16Range }[]; panelOnly: EditorDiagnostic[] } {
  const underlined: { diag: EditorDiagnostic; range: Utf16Range }[] = [];
  const panelOnly: EditorDiagnostic[] = [];
  for (const diag of list) {
    const range = diag.range ? clampRange(diag.range, docLength) : null;
    if (range) underlined.push({ diag, range });
    else panelOnly.push(diag);
  }
  return { underlined, panelOnly };
}

/** Map to @codemirror/lint diagnostics. Only located diagnostics are included. */
export function toLintDiagnostics(
  list: readonly EditorDiagnostic[],
  docLength: number,
): LintDiagnostic[] {
  return splitDiagnostics(list, docLength).underlined.map(({ diag, range }) => ({
    from: range.from,
    to: range.to,
    severity: 'error',
    source: diag.stage,
    message: diag.message,
  }));
}

/** Split WGSL text around the referenced range for highlighting. */
export function splitWgsl(
  text: string,
  range?: Utf16Range,
): { before: string; mark: string; after: string } {
  const r = range ? clampRange(range, text.length) : null;
  if (!r) return { before: text, mark: '', after: '' };
  return { before: text.slice(0, r.from), mark: text.slice(r.from, r.to), after: text.slice(r.to) };
}
