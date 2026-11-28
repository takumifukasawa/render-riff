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

/** `path:line` when the diagnostic points into `text`, else the path. */
export function diagnosticLocation(d: EditorDiagnostic, text: string | null): string {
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
