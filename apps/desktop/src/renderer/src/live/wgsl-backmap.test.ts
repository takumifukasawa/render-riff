/// <reference types="node" />
// Node-only test: loads the shader-compiler WASM (requires `npm run build:wasm`).
import { describe, expect, it } from 'vitest';
import {
  loadShaderCompiler,
  type CompileResult,
  type MapEntry,
} from '@render-riff/shader-compiler-wasm';
import {
  backmapWebGpuMessage,
  lookupWgslByte,
  utf16ToUtf8Offset,
  wgslLineCol,
  type WebGpuMessageLike,
} from './wgsl-backmap';

const sc = loadShaderCompiler();
const FRAG = 'acceleration';

const DEFAULT = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // Swirl around the Y axis with a little drag.
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;
/** Same code with a Japanese comment (multibyte UTF-8, BMP + astral) before the target. */
const JAPANESE = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // 渦を巻きながら少し減速する 🌀（日本語コメント）
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;

function compile(src: string): CompileResult & { wgsl: string } {
  const r = sc.compile(src);
  expect(r.diagnostics).toEqual([]);
  expect(r.wgsl).not.toBeNull();
  return r as CompileResult & { wgsl: string };
}

/** A GPUCompilationMessage-shaped error at `needle` (UTF-16 offset/length in the WGSL). */
function messageAt(wgsl: string, needle: string, from = 0): WebGpuMessageLike {
  const offset = wgsl.indexOf(needle, from);
  expect(offset, needle).toBeGreaterThanOrEqual(0);
  const { line, column } = wgslLineCol(wgsl, offset);
  return {
    type: 'error',
    message: `test error at ${needle}`,
    offset,
    length: needle.length,
    lineNum: line,
    linePos: column,
  };
}

describe('utf16ToUtf8Offset', () => {
  it('is the identity for ASCII', () => {
    expect(utf16ToUtf8Offset('abc def', 4)).toBe(4);
  });
  it('counts multibyte characters before the offset', () => {
    const t = 'aあ😀b';
    // a=1, あ=3, 😀=4 bytes; UTF-16: a=1, あ=1, 😀=2
    expect(utf16ToUtf8Offset(t, 1)).toBe(1);
    expect(utf16ToUtf8Offset(t, 2)).toBe(4);
    expect(utf16ToUtf8Offset(t, 4)).toBe(8);
    expect(utf16ToUtf8Offset(t, 5)).toBe(9);
  });
  it('rounds a split surrogate pair down and clamps past the end', () => {
    expect(utf16ToUtf8Offset('😀x', 1)).toBe(0);
    expect(utf16ToUtf8Offset('ab', 99)).toBe(2);
  });
});

// naga numbers expression handles (`_eN`) by position; template changes (uniform fields, prelude)
// shift N. Derive the handle of the `velocity` load from the compiler output instead of hard-coding.
const velocityHandle = (wgsl: string): string => {
  const m = /let (_e\d+) = velocity_1;/.exec(wgsl);
  if (!m) throw new Error('no `let _eN = velocity_1;` in the WGSL: the template shape changed');
  return m[1]!;
};

describe('backmapWebGpuMessage (compiler output)', () => {
  it('maps a message on `(_eN * 0.1f)` to the GLSL expression `velocity * 0.1`', () => {
    const r = compile(DEFAULT);
    const h = velocityHandle(r.wgsl);
    const msg = messageAt(r.wgsl, `(${h} * 0.1f)`);
    const b = backmapWebGpuMessage(msg, r, FRAG);
    expect(b.range).not.toBeNull();
    expect(DEFAULT.slice(b.range!.from, b.range!.to)).toBe('velocity * 0.1');
    expect(b.kind).toBe('expr');
  });

  it('maps correctly when a Japanese comment precedes the target expression', () => {
    const r = compile(JAPANESE);
    // The WGSL is ASCII: the comment is dropped, so only the GLSL side shifts.
    expect([...r.wgsl].every((c) => c.charCodeAt(0) < 0x80)).toBe(true);
    const h = velocityHandle(r.wgsl);
    const msg = messageAt(r.wgsl, `(${h} * 0.1f)`);
    const b = backmapWebGpuMessage(msg, r, FRAG);
    expect(JAPANESE.slice(b.range!.from, b.range!.to)).toBe('velocity * 0.1');
    // UTF-16 range differs from the UTF-8 byte range in the fragment.
    const entry = lookupWgslByte(r.map, msg.offset)!;
    expect(entry.glsl.bytes.start).toBeGreaterThan(entry.glsl.utf16.start);
    // And the identifier use `_eN` maps to the `velocity` use site, not the parameter.
    const use = backmapWebGpuMessage(messageAt(r.wgsl, `${h} * 0.1f`), r, FRAG);
    expect(JAPANESE.slice(use.range!.from, use.range!.to)).toBe('velocity');
    expect(use.range!.from).toBe(JAPANESE.indexOf('velocity * 0.1'));
  });

  it('agrees with the fragments table (assembled bytes -> fragment UTF-16)', () => {
    const r = compile(JAPANESE);
    const frag = r.fragments.find((f) => f.fragmentId === FRAG)!;
    const enc = new TextEncoder();
    const asmBytes = enc.encode(r.assembledGlsl);
    const dec = new TextDecoder();
    for (const e of r.map.filter((m) => m.glsl.fragmentId === FRAG)) {
      const rel = dec.decode(
        asmBytes.slice(e.glsl.assembledBytes.start, e.glsl.assembledBytes.end),
      );
      expect(JAPANESE.slice(e.glsl.utf16.start, e.glsl.utf16.end)).toBe(rel);
      expect(e.glsl.assembledBytes.start - frag.assembledBytes.start).toBe(e.glsl.bytes.start);
    }
  });

  it('maps a variable use to the use site (Expr-inside-Stmt rule, mirrors Rust)', () => {
    const r = compile(DEFAULT);
    // `velocity_1` in `let _eN = velocity_1;` is a reference to the local copy
    // of the parameter; its Expr span would be the parameter declaration.
    const at = r.wgsl.indexOf('velocity_1;', r.wgsl.indexOf(`let ${velocityHandle(r.wgsl)}`));
    const b = backmapWebGpuMessage({ ...messageAt(r.wgsl, 'velocity_1;', at) }, r, FRAG);
    expect(b.range).not.toBeNull();
    const text = DEFAULT.slice(b.range!.from, b.range!.to);
    expect(b.range!.from).toBeGreaterThan(DEFAULT.indexOf('return'));
    expect(text).toContain('velocity');
  });

  it('template-located messages produce no underline but keep the WGSL location', () => {
    const r = compile(DEFAULT);
    // `global_1.deltaTime` is in the template's main().
    const msg = messageAt(r.wgsl, 'global_1.deltaTime');
    const b = backmapWebGpuMessage(msg, r, FRAG);
    expect(b.range).toBeNull();
    expect(b.wgslRange).toEqual({ from: msg.offset, to: msg.offset + msg.length });
    expect(b.line).toBe(msg.lineNum);
    expect(b.column).toBe(msg.linePos);
  });

  it('unmapped WGSL (entry-point wrapper) and positionless messages produce no underline', () => {
    const r = compile(DEFAULT);
    const wrapper = messageAt(r.wgsl, 'main_1();');
    expect(backmapWebGpuMessage(wrapper, r, FRAG)).toMatchObject({ range: null, kind: null });
    const none = backmapWebGpuMessage(
      { type: 'error', message: 'x', offset: 0, length: 0, lineNum: 0, linePos: 0 },
      r,
      FRAG,
    );
    expect(none).toMatchObject({ range: null, wgslRange: null, line: null });
  });
});

describe('lookupWgslByte (synthetic map)', () => {
  const loc = (fragmentId: string | null, s: number, e: number) => ({
    fragmentId,
    bytes: { start: s, end: e },
    utf16: { start: s, end: e },
    assembledBytes: { start: s + 100, end: e + 100 },
  });
  const entry = (ws: number, we: number, kind: MapEntry['kind'], gs: number, ge: number) => ({
    wgslBytes: { start: ws, end: we },
    wgslUtf16: { start: ws, end: we },
    kind,
    glsl: loc(FRAG, gs, ge),
  });

  it('picks the narrowest entry, then the narrower kind', () => {
    const map = [
      entry(0, 50, 'function', 0, 60),
      entry(10, 30, 'stmt', 10, 30),
      entry(12, 20, 'expr', 12, 18),
      entry(12, 20, 'stmt', 12, 18),
    ];
    expect(lookupWgslByte(map, 15)).toBe(map[2]);
    expect(lookupWgslByte(map, 25)).toBe(map[1]);
    expect(lookupWgslByte(map, 45)).toBe(map[0]);
    expect(lookupWgslByte(map, 50)).toBeNull();
  });

  it('skips an Expr whose GLSL lies outside the innermost Stmt', () => {
    const map = [
      entry(10, 30, 'stmt', 40, 50),
      entry(12, 16, 'expr', 2, 8),
      entry(12, 18, 'expr', 42, 45),
    ];
    expect(lookupWgslByte(map, 13)).toBe(map[2]);
  });

  it('converts a UTF-16 WGSL offset to bytes when the WGSL is not ASCII', () => {
    // Non-ASCII WGSL (e.g. a comment kept by a future writer): the map is in bytes.
    const wgsl = '// あ😀\nlet x = y;\n';
    const yU16 = wgsl.indexOf('y');
    const yByte = new TextEncoder().encode(wgsl.slice(0, yU16)).length;
    expect(yByte).not.toBe(yU16);
    const map = [entry(yByte, yByte + 1, 'expr', 5, 6)];
    const r = backmapWebGpuMessage(
      { type: 'error', message: 'm', offset: yU16, length: 1, lineNum: 2, linePos: 9 },
      { wgsl, map },
      FRAG,
    );
    expect(r.range).toEqual({ from: 5, to: 6 });
  });
});
