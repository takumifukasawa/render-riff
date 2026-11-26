// SUBSTITUTION TEST harness (dev/test only). Mutates the compiler's WGSL so
// that WebGPU itself rejects it with a positioned error, without invalidating
// the WGSL -> GLSL map: every edit keeps the text length and only touches
// ASCII, so every map offset still describes the mutated text.
//
// Results produced this way prove the WebGPU -> GLSL diagnostics path and the
// diagnostics UI; they are NOT naturally occurring post-conversion errors and
// are labelled "substitution test" wherever they are shown or logged.
import type { MapEntry } from '@render-riff/shader-compiler-wasm/types';
import type { Utf16Range } from '../editor/diagnostics';
import { lookupWgslByte, utf16ToUtf8Offset } from './wgsl-backmap';

export type SubstitutionKind = 'undefined-identifier' | 'no-entry-point';
export const SUBSTITUTION_KINDS: readonly SubstitutionKind[] = [
  'undefined-identifier',
  'no-entry-point',
];

export interface Substitution {
  kind: SubstitutionKind;
  wgsl: string;
  description: string;
  /** What was replaced and where WebGPU's error should map back to (undefined-identifier). */
  target: { wgslRange: Utf16Range; glslRange: Utf16Range } | null;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** An identifier of length `n` that does not occur in `text`. */
function freshName(text: string, n: number): string {
  const letters = 'QZXJKV';
  for (const a of letters) {
    for (const b of letters) {
      const name = (a + b.repeat(Math.max(0, n - 1))).slice(0, n);
      if (IDENT.test(name) && !new RegExp(`\\b${name}\\b`).test(text)) return name;
    }
  }
  throw new Error(`substitution: no fresh identifier of length ${n}`);
}

function replaceAt(text: string, from: number, to: number, by: string): string {
  if (by.length !== to - from) throw new Error('substitution must keep the length');
  return text.slice(0, from) + by + text.slice(to);
}

/**
 * Apply a map-preserving mutation to `compiled.wgsl`.
 *
 * - `undefined-identifier`: the last user-fragment `expr` whose WGSL text is a
 *   bare identifier (and which the lookup resolves to itself, i.e. it is the
 *   narrowest evidence at that offset) is renamed to an undeclared identifier
 *   of equal length. WebGPU reports "unresolved value" at that identifier.
 * - `no-entry-point`: `fn main(` becomes `fn nain(` (same length). The module
 *   compiles; createComputePipelineAsync fails without a source position.
 */
export function substituteWgsl(
  kind: SubstitutionKind,
  compiled: { wgsl: string; map: readonly MapEntry[] },
  fragmentId: string,
): Substitution {
  const wgsl = compiled.wgsl;
  if (kind === 'no-entry-point') {
    const at = wgsl.search(/\bfn main\(/);
    if (at < 0) throw new Error('substitution: no `fn main(` in WGSL');
    const from = at + 'fn '.length;
    return {
      kind,
      wgsl: replaceAt(wgsl, from, from + 4, 'nain'),
      description: 'renamed entry point `main` -> `nain` (pipeline creation must fail)',
      target: null,
    };
  }
  const candidates = compiled.map.filter((e) => {
    if (e.kind !== 'expr' || e.glsl.fragmentId !== fragmentId) return false;
    const text = wgsl.slice(e.wgslUtf16.start, e.wgslUtf16.end);
    return (
      IDENT.test(text) &&
      // Only a use (the next token is not `=`), so the error is "unresolved value".
      !/^\s*=[^=]/.test(wgsl.slice(e.wgslUtf16.end)) &&
      lookupWgslByte(compiled.map, utf16ToUtf8Offset(wgsl, e.wgslUtf16.start)) === e
    );
  });
  const e = candidates.at(-1);
  if (!e) throw new Error('substitution: no identifier expression in the user fragment');
  const { start, end } = e.wgslUtf16;
  const name = freshName(wgsl, end - start);
  return {
    kind,
    wgsl: replaceAt(wgsl, start, end, name),
    description: `renamed \`${wgsl.slice(start, end)}\` -> undeclared \`${name}\` at WGSL ${start}..${end}`,
    target: {
      wgslRange: { from: start, to: end },
      glslRange: { from: e.glsl.utf16.start, to: e.glsl.utf16.end },
    },
  };
}
