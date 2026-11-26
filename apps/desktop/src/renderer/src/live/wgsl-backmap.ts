// WebGPU diagnostics -> edited GLSL. Pure TS (no GPU, no React).
//
// Units, explicitly:
//   GPUCompilationMessage.offset/length  UTF-16 code units in the WGSL
//   MapEntry.wgslBytes                   UTF-8 bytes in the WGSL
//   MapEntry.glsl.utf16                  UTF-16 units relative to the fragment (CodeMirror offsets)
// Naga's WGSL is ASCII today (so UTF-16 == bytes), but the conversion below
// does not rely on it.
import type { MapEntry, MapKind } from '@render-riff/shader-compiler-wasm/types';
import type { Utf16Range } from '../editor/diagnostics';

/** The fields of a GPUCompilationMessage this module reads. */
export interface WebGpuMessageLike {
  type: string;
  message: string;
  /** UTF-16 units in the WGSL. */
  offset: number;
  length: number;
  /** 1-based; 0 when the message has no position. */
  lineNum: number;
  linePos: number;
}

export interface Backmapped {
  /** Fragment-relative UTF-16 range to underline; null: no user position. */
  range: Utf16Range | null;
  /** Kind of the map entry used, or null when none matched. */
  kind: MapKind | null;
  /** UTF-16 range in the WGSL (for the WGSL view), null when positionless. */
  wgslRange: Utf16Range | null;
  /** 1-based WGSL line/column, null when positionless. */
  line: number | null;
  column: number | null;
}

/** UTF-16 offset -> UTF-8 byte offset in `text`. A split surrogate pair rounds down. */
export function utf16ToUtf8Offset(text: string, utf16: number): number {
  const end = Math.max(0, Math.min(utf16, text.length));
  let bytes = 0;
  for (let i = 0; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // High surrogate: the pair is 4 bytes; count it only if the low half is inside.
      if (i + 1 < end) {
        bytes += 4;
        i++;
      }
    } else bytes += 3;
  }
  return bytes;
}

/** 1-based line/column (UTF-16 units) of `offset` in `text`. */
export function wgslLineCol(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const nl = before.lastIndexOf('\n');
  return { line: before.split('\n').length, column: before.length - nl };
}

const KIND_ORDER: Record<MapKind, number> = { expr: 0, stmt: 1, function: 2, global: 3 };
const len = (s: { start: number; end: number }) => s.end - s.start;

/**
 * Narrowest map entry whose WGSL byte range contains `byte`. Port of Rust
 * `shader_compiler::map_wgsl_to_glsl`: order by WGSL length, then kind
 * (expr < stmt < function < global), then GLSL length; an `expr` candidate is
 * used only if its GLSL range lies inside the innermost enclosing `stmt`
 * (variable references carry the declaration's span). GLSL ranges are compared
 * in assembled-GLSL bytes, as in Rust.
 */
export function lookupWgslByte(map: readonly MapEntry[], byte: number): MapEntry | null {
  const hits = map
    .filter((e) => e.wgslBytes.start <= byte && byte < e.wgslBytes.end)
    .sort(
      (a, b) =>
        len(a.wgslBytes) - len(b.wgslBytes) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        len(a.glsl.assembledBytes) - len(b.glsl.assembledBytes),
    );
  const stmt = hits.find((e) => e.kind === 'stmt');
  return (
    hits.find((e) => {
      if (e.kind !== 'expr' || !stmt) return true;
      const s = stmt.glsl.assembledBytes;
      const g = e.glsl.assembledBytes;
      return s.start <= g.start && g.end <= s.end;
    }) ?? null
  );
}

/**
 * Map one WebGPU compilation message back to the edited fragment. Returns a
 * `range` only when the map entry's GLSL lies in fragment `fragmentId`;
 * template-owned or unmapped positions keep only the WGSL location.
 */
export function backmapWebGpuMessage(
  msg: WebGpuMessageLike,
  compiled: { wgsl: string; map: readonly MapEntry[] },
  fragmentId: string,
): Backmapped {
  const positioned = msg.lineNum > 0 && msg.offset >= 0 && msg.offset <= compiled.wgsl.length;
  if (!positioned) return { range: null, kind: null, wgslRange: null, line: null, column: null };
  const from = msg.offset;
  const to = Math.min(compiled.wgsl.length, msg.offset + Math.max(0, msg.length));
  const lc = wgslLineCol(compiled.wgsl, from);
  const base = {
    wgslRange: { from, to },
    line: msg.lineNum || lc.line,
    column: msg.linePos || lc.column,
  };
  const entry = lookupWgslByte(compiled.map, utf16ToUtf8Offset(compiled.wgsl, from));
  if (!entry) return { range: null, kind: null, ...base };
  const g = entry.glsl;
  const range = g.fragmentId === fragmentId ? { from: g.utf16.start, to: g.utf16.end } : null;
  return { range, kind: entry.kind, ...base };
}
