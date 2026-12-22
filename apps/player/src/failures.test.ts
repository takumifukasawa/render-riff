import { describe, expect, it } from 'vitest';
import {
  audioWarning,
  failureMessage,
  limitShortfalls,
  probeGpu,
  type GpuLike,
  type PlayerFailure,
} from './failures';

const adapter = (limits: Record<string, number>) => ({ limits });
const gpu = (a: unknown): GpuLike => ({ requestAdapter: async () => a as never });

describe('probeGpu', () => {
  it('no navigator.gpu -> no-webgpu', async () => {
    expect(await probeGpu(undefined, {})).toEqual({ ok: false, failure: { kind: 'no-webgpu' } });
  });
  it('no adapter (null or a throw) -> no-adapter', async () => {
    expect(await probeGpu(gpu(null), {})).toEqual({ ok: false, failure: { kind: 'no-adapter' } });
    const throwing: GpuLike = {
      requestAdapter: async () => {
        throw new Error('blocked');
      },
    };
    expect(await probeGpu(throwing, {})).toEqual({
      ok: false,
      failure: { kind: 'no-adapter', detail: 'Error: blocked' },
    });
  });
  it('adapter limits lower than the export needs -> limits with every shortfall', async () => {
    const a = adapter({ maxStorageBufferBindingSize: 128 << 20, maxBufferSize: 1 << 30 });
    expect(
      await probeGpu(gpu(a), { maxStorageBufferBindingSize: 256 << 20, maxBufferSize: 1 << 20 }),
    ).toEqual({
      ok: false,
      failure: {
        kind: 'limits',
        short: [{ name: 'maxStorageBufferBindingSize', need: 256 << 20, have: 128 << 20 }],
      },
    });
  });
  it('enough -> ok', async () => {
    const a = adapter({ maxBufferSize: 1 << 30 });
    expect(await probeGpu(gpu(a), { maxBufferSize: 1 << 20 })).toEqual({ ok: true });
  });
});

describe('limitShortfalls', () => {
  it('an unknown limit counts as 0 (the device cannot promise it)', () => {
    expect(limitShortfalls({}, { maxFoo: 4 })).toEqual([{ name: 'maxFoo', need: 4, have: 0 }]);
  });
});

describe('audioWarning', () => {
  it('reads the timeline audio warnings (silent / fallback)', () => {
    expect(audioWarning('[timeline] audio/a.ogg: silent (cannot decode)')).toEqual({
      file: 'audio/a.ogg',
      reason: 'cannot decode',
    });
    expect(
      audioWarning(
        '[timeline] audio/a.wav: file missing; the clock runs on host time until it can sound',
      ),
    ).toEqual({ file: 'audio/a.wav', reason: 'file missing' });
  });
  it('ignores the other warnings', () => {
    expect(audioWarning('[timeline] timeline skipped 1.0 s (output stalled)')).toBeNull();
    expect(audioWarning('[script] x')).toBeNull();
  });
});

describe('failureMessage (the plan\'s "失敗時の動き" table)', () => {
  it('every row has a visible text; the ones that stop the player are fatal', () => {
    const rows = [
      [{ kind: 'no-webgpu' }, true, /WebGPU/],
      [{ kind: 'no-adapter' }, true, /GPU/],
      [
        { kind: 'limits', short: [{ name: 'maxBufferSize', need: 2, have: 1 }] },
        true,
        /this device's GPU.*maxBufferSize/s,
      ],
      [{ kind: 'fetch', path: 'scenes/a.scene.json', status: 404 }, true, /scenes\/a.*http\(s\)/s],
      [
        { kind: 'shader-missing', shader: 'slot/grade', source: 'post/grade.glsl' },
        false,
        /slot\/grade/,
      ],
      [{ kind: 'device-lost', recovered: false, message: 'reset' }, true, /reload/i],
      [{ kind: 'device-lost', recovered: true, message: 'reset' }, false, /GPU/],
      [
        { kind: 'audio', file: 'audio/a.ogg', reason: 'cannot decode' },
        false,
        /without sound.*a\.ogg/s,
      ],
      [{ kind: 'no-adapter', detail: 'requestDevice failed' }, true, /adapter or device/],
      [{ kind: 'gpu-error', message: 'WGSL: bad token' }, false, /WebGPU error: WGSL: bad token/],
      [
        { kind: 'script', file: 'scripts/a.ts', line: 3, message: 'import failed' },
        false,
        /scripts\/a\.ts:3: import failed/,
      ],
      [
        { kind: 'diagnostics', id: 'post.grade', message: 'bad token' },
        false,
        /post\.grade.*bad token/s,
      ],
    ] as const;
    for (const [row, fatal, re] of rows) {
      const f = row as PlayerFailure;
      const m = failureMessage(f);
      expect(m.fatal, f.kind).toBe(fatal);
      expect(m.text, f.kind).toMatch(re);
    }
  });
  it('a file:// page says it must be served over http(s)', () => {
    expect(failureMessage({ kind: 'fetch', path: 'export.json', fileProtocol: true }).text).toMatch(
      /file:\/\/.*http\(s\)/s,
    );
  });
});
