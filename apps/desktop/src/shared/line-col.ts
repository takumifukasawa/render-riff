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
