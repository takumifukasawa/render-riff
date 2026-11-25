import { describe, expect, it } from 'vitest';
import {
  MAX_CODE_BYTES,
  assertCompileRequest,
  assertSketchSave,
  isTrustedSenderUrl,
} from './ipc-validation';

const good = { sketchPath: '/s.riff', fragmentId: 'acceleration', code: 'x', revision: 1 };

describe('assertCompileRequest', () => {
  it('accepts a well-formed request', () => {
    expect(() => assertCompileRequest(good)).not.toThrow();
  });
  it.each([
    [null],
    ['str'],
    [{ ...good, code: 5 }],
    [{ ...good, revision: 1.5 }],
    [{ ...good, revision: Number.NaN }],
    [{ ...good, sketchPath: '' }],
    [{ ...good, fragmentId: 'x'.repeat(300) }],
  ])('rejects malformed %j', (v) => {
    expect(() => assertCompileRequest(v)).toThrow();
  });
  it('rejects oversized code with a clear message', () => {
    expect(() => assertCompileRequest({ ...good, code: 'a'.repeat(MAX_CODE_BYTES + 1) })).toThrow(
      /too large/,
    );
  });
  it('counts bytes, not UTF-16 units', () => {
    const code = '日'.repeat(Math.floor(MAX_CODE_BYTES / 3) + 1);
    expect(() => assertCompileRequest({ ...good, code })).toThrow(/too large/);
  });
});

describe('assertSketchSave', () => {
  it('accepts valid', () => {
    expect(() => assertSketchSave('default', 'code')).not.toThrow();
  });
  it('rejects bad name / non-string / oversize', () => {
    expect(() => assertSketchSave('../x', 'c')).toThrow(/invalid sketch name/);
    expect(() => assertSketchSave(1, 'c')).toThrow();
    expect(() => assertSketchSave('default', 42)).toThrow(/string/);
    expect(() => assertSketchSave('default', 'a'.repeat(MAX_CODE_BYTES + 1))).toThrow(/too large/);
  });
});

describe('isTrustedSenderUrl', () => {
  const rendererFileUrl = 'file:///app/out/renderer/index.html';
  it('dev: accepts only the dev server origin', () => {
    const o = { devUrl: 'http://localhost:5173/', rendererFileUrl };
    expect(isTrustedSenderUrl('http://localhost:5173/', o)).toBe(true);
    expect(isTrustedSenderUrl('http://localhost:5173/x?y', o)).toBe(true);
    expect(isTrustedSenderUrl('http://evil.example/', o)).toBe(false);
    expect(isTrustedSenderUrl('file:///app/out/renderer/index.html', o)).toBe(false);
  });
  it('packaged: accepts only the renderer file', () => {
    const o = { rendererFileUrl };
    expect(isTrustedSenderUrl(rendererFileUrl, o)).toBe(true);
    expect(isTrustedSenderUrl('file:///etc/passwd', o)).toBe(false);
    expect(isTrustedSenderUrl('https://evil.example/', o)).toBe(false);
    expect(isTrustedSenderUrl('', o)).toBe(false);
  });
});
