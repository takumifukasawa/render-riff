/**
 * The error strip's text (U04): where the current compile error is (`file:line`) and what it says.
 * Pure; the strip (editor/ErrorStrip.tsx) and the console feed (console/feeds.ts) use it.
 */
import type { EditorDiagnostic, UiStage } from './diagnostics';

/** 1-based line of the UTF-16 offset `at` in `text` (clamped to the text). */
export function lineAt(text: string, at: number): number {
  const end = Math.max(0, Math.min(at, text.length));
  let line = 1;
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** `path:line` when the diagnostic has a position or points into `text`, else the path. */
export function diagnosticLocation(d: EditorDiagnostic, text: string | null): string {
  if (d.position) return `${d.path}:${d.position.line}`;
  if (!d.range || text === null) return d.path;
  return `${d.path}:${lineAt(text, d.range.from)}`;
}

export type ErrorStripSummary = {
  location: string;
  /** First line of the first diagnostic's message. */
  message: string;
  stage: UiStage;
  /** Diagnostics after the first. */
  more: number;
};

export function errorStripSummary(
  list: readonly EditorDiagnostic[],
  text: string | null,
): ErrorStripSummary | null {
  const first = list[0];
  if (!first) return null;
  return {
    location: diagnosticLocation(first, text),
    message: first.message.split('\n')[0] ?? '',
    stage: first.stage,
    more: list.length - 1,
  };
}

export type OtherFailing = {
  count: number;
  /** The first failing function in tab order (the strip's "Show" selects it). */
  firstId: string;
  firstLabel: string;
  text: string;
};

/**
 * V01: the functions other than the shown one (`activeId`) whose last apply failed (`errorIds`), in
 * tab order (`functions`; ids it does not list come last, named by id). Null when there are none.
 * The strip names them so an error in a function that is not shown is not only a tab marker.
 */
export function otherFailingFunctions(
  errorIds: readonly string[],
  activeId: string,
  functions: readonly { id: string; label: string }[],
): OtherFailing | null {
  const failing = new Set(errorIds.filter((id) => id !== activeId));
  if (failing.size === 0) return null;
  const known = functions.filter((f) => failing.has(f.id));
  const unknown = [...failing]
    .filter((id) => !functions.some((f) => f.id === id))
    .map((id) => ({ id, label: id }));
  const list = [...known, ...unknown];
  const first = list[0]!;
  const n = list.length;
  return {
    count: n,
    firstId: first.id,
    firstLabel: first.label,
    text: `${n} other function${n === 1 ? '' : 's'} failing: ${list.map((f) => f.label).join(', ')}`,
  };
}
