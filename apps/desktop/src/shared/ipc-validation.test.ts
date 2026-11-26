import { describe, expect, it } from 'vitest';
import {
  MAX_CODE_BYTES,
  assertCaptureTarget,
  assertFrameIndex,
  assertMaxSeconds,
  assertRecordingFile,
  assertCompileRequest,
  assertSketchLoad,
  assertSketchSave,
  assertStreamSettings,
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

describe('assertCaptureTarget', () => {
  it.each([
    { kind: 'auto' },
    { kind: 'wifi' },
    { kind: 'tcp', host: '127.0.0.1', port: 47800 },
    { kind: 'tcp', host: 'iphone.local', port: 1 },
    { kind: 'tcp', host: 'fe80::1%en0', port: 65535 },
    { kind: 'usb', deviceId: 3 },
    { kind: 'usb', deviceId: 3, port: 47800 },
  ])('accepts %j', (t) => {
    expect(assertCaptureTarget(t)).toEqual(t);
  });
  it.each([
    null,
    'auto',
    { kind: 'nfc' },
    { kind: 'tcp', host: '', port: 1 },
    { kind: 'tcp', host: 'a b', port: 1 },
    { kind: 'tcp', host: 'x'.repeat(254), port: 1 },
    { kind: 'tcp', host: 'h', port: 0 },
    { kind: 'tcp', host: 'h', port: 65536 },
    { kind: 'tcp', host: 'h', port: 1.5 },
    { kind: 'usb', deviceId: -1 },
    { kind: 'usb', deviceId: '3' },
    { kind: 'usb', deviceId: 3, port: 0 },
  ])('rejects %j', (t) => {
    expect(() => assertCaptureTarget(t)).toThrow(/capture target/);
  });
  it('re-picks fields so nothing else rides along', () => {
    expect(assertCaptureTarget({ kind: 'tcp', host: 'h', port: 2, extra: 'x' })).toEqual({
      kind: 'tcp',
      host: 'h',
      port: 2,
    });
  });
});

describe('recording validation', () => {
  it('accepts plain clip names only', () => {
    expect(assertRecordingFile('2026-11-26T01-02-03-456Z.rrclip')).toBe(
      '2026-11-26T01-02-03-456Z.rrclip',
    );
    for (const bad of [
      '../a.rrclip',
      'a/b.rrclip',
      '.rrclip',
      'a.txt',
      '',
      5,
      null,
      'a\\b.rrclip',
    ]) {
      expect(() => assertRecordingFile(bad)).toThrow();
    }
  });
  it('bounds maxSeconds and index', () => {
    expect(assertMaxSeconds(undefined)).toBeUndefined();
    expect(assertMaxSeconds(5)).toBe(5);
    for (const bad of [0, -1, 1e9, NaN, '5']) expect(() => assertMaxSeconds(bad)).toThrow();
    expect(assertFrameIndex(0)).toBe(0);
    for (const bad of [-1, 1.5, '1', undefined]) expect(() => assertFrameIndex(bad)).toThrow();
  });
});

describe('assertStreamSettings', () => {
  const ok = { rgb: { width: 1280, height: 960, quality: 0.8 }, fps: 30 };
  it('accepts in-range settings and returns a fresh object with only known fields', () => {
    const out = assertStreamSettings({ ...ok, extra: 1, rgb: { ...ok.rgb, x: 2 } });
    expect(out).toEqual(ok);
    expect(out).not.toBe(ok);
  });
  it('accepts the limits', () => {
    expect(() =>
      assertStreamSettings({ rgb: { width: 16, height: 16, quality: 0.05 }, fps: 1 }),
    ).not.toThrow();
    expect(() =>
      assertStreamSettings({ rgb: { width: 1920, height: 1440, quality: 1 }, fps: 60 }),
    ).not.toThrow();
  });
  it.each([
    [null],
    ['x'],
    [{ fps: 30 }],
    [{ ...ok, rgb: { ...ok.rgb, width: 1921 } }],
    [{ ...ok, rgb: { ...ok.rgb, width: 15 } }],
    [{ ...ok, rgb: { ...ok.rgb, height: 1441 } }],
    [{ ...ok, rgb: { ...ok.rgb, width: 960.5 } }],
    [{ ...ok, rgb: { ...ok.rgb, quality: 0 } }],
    [{ ...ok, rgb: { ...ok.rgb, quality: 1.1 } }],
    [{ ...ok, rgb: { ...ok.rgb, quality: Number.NaN } }],
    [{ ...ok, fps: 0 }],
    [{ ...ok, fps: 61 }],
    [{ ...ok, fps: '30' }],
  ])('rejects %j', (v) => {
    expect(() => assertStreamSettings(v)).toThrow(/invalid stream settings/);
  });
});

describe('sketch file args (T309)', () => {
  it('accepts an optional <name>.glsl file and an optional fallback text', () => {
    expect(() => assertSketchLoad('vfx-pointcloud', 'update.glsl', '// x')).not.toThrow();
    expect(() => assertSketchLoad('default', undefined, undefined)).not.toThrow();
    expect(() => assertSketchSave('vfx-pointcloud', 'c', 'update.glsl')).not.toThrow();
  });

  it('rejects traversal, other extensions and oversized fallbacks', () => {
    expect(() => assertSketchLoad('default', '../a.glsl', undefined)).toThrow(
      /invalid sketch file/,
    );
    expect(() => assertSketchLoad('default', 'a.txt', undefined)).toThrow(/invalid sketch file/);
    expect(() => assertSketchLoad('default', 1, undefined)).toThrow(/invalid sketch file/);
    expect(() => assertSketchLoad('default', 'a.glsl', 'a'.repeat(MAX_CODE_BYTES + 1))).toThrow(
      /too large/,
    );
    expect(() => assertSketchSave('default', 'c', 'x/y.glsl')).toThrow(/invalid sketch file/);
  });
});
