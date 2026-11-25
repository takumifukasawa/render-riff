import { describe, expect, it, vi } from 'vitest';
import { buildPipeline } from './build-pipeline';

interface FakeMessage {
  type: GPUCompilationMessageType;
  message: string;
  lineNum: number;
  linePos: number;
  offset: number;
  length: number;
}

function fakeDevice(opts: { messages?: FakeMessage[]; scopeErrors?: (GPUError | null)[] } = {}) {
  const scopeErrors = [...(opts.scopeErrors ?? [])];
  const module = {
    getCompilationInfo: vi.fn(async () => ({ messages: opts.messages ?? [] })),
  };
  const device = {
    createShaderModule: vi.fn(() => module),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => scopeErrors.shift() ?? null),
  };
  return { device: device as unknown as GPUDevice, raw: device, module };
}

/** Clock that advances 1 ms per call. */
function clock() {
  let t = 0;
  return () => (t += 1);
}

const err: FakeMessage = {
  type: 'error',
  message: "no definition in scope for identifier: 'nope'",
  lineNum: 3,
  linePos: 10,
  offset: 42,
  length: 4,
};

describe('buildPipeline', () => {
  it('creates a pipeline and returns timings', async () => {
    const { device, raw } = fakeDevice();
    const create = vi.fn(async () => 'pipeline');
    const r = await buildPipeline(device, 'wgsl', create, clock());
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('unreachable');
    expect(r.pipeline).toBe('pipeline');
    expect(raw.createShaderModule).toHaveBeenCalledWith({ code: 'wgsl' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.timings.moduleMs).toBeGreaterThan(0);
    expect(r.timings.compilationInfoMs).toBeGreaterThan(0);
    expect(r.timings.pipelineMs).toBeGreaterThan(0);
    // Error scopes are balanced.
    expect(raw.pushErrorScope).toHaveBeenCalledTimes(raw.popErrorScope.mock.calls.length);
    expect(raw.pushErrorScope).toHaveBeenCalledWith('validation');
  });

  it('returns compilation messages unchanged and skips the pipeline on errors', async () => {
    const warning: FakeMessage = { ...err, type: 'warning', message: 'w' };
    const { device } = fakeDevice({ messages: [warning, err] });
    const create = vi.fn(async () => 'pipeline');
    const r = await buildPipeline(device, 'wgsl', create, clock());
    expect(r.ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(r.messages).toEqual([warning, err]);
    expect(r.timings.pipelineMs).toBe(0);
  });

  it('keeps warnings on success', async () => {
    const warning: FakeMessage = { ...err, type: 'warning', message: 'w' };
    const { device } = fakeDevice({ messages: [warning] });
    const r = await buildPipeline(device, 'wgsl', async () => 'p', clock());
    expect(r.ok).toBe(true);
    expect(r.messages).toEqual([warning]);
  });

  it('turns a rejected createPipelineAsync (GPUPipelineError) into a pipeline error', async () => {
    const { device } = fakeDevice();
    const e = Object.assign(new Error('entry point "main" not found'), {
      name: 'GPUPipelineError',
      reason: 'validation',
    });
    const r = await buildPipeline(
      device,
      'wgsl',
      async () => {
        throw e;
      },
      clock(),
    );
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.pipelineError).toEqual({
      kind: 'pipeline',
      reason: 'validation',
      message: 'entry point "main" not found',
    });
  });

  it('reports a validation error captured by the error scope', async () => {
    // First scope: shader module (clean). Second: pipeline creation (error).
    const { device } = fakeDevice({
      scopeErrors: [null, { message: 'bind group layout mismatch' } as GPUError],
    });
    const r = await buildPipeline(device, 'wgsl', async () => 'p', clock());
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.pipelineError).toEqual({ kind: 'validation', message: 'bind group layout mismatch' });
  });

  it('reports a shader module validation error even without compilation messages', async () => {
    const { device } = fakeDevice({ scopeErrors: [{ message: 'invalid module' } as GPUError] });
    const create = vi.fn(async () => 'p');
    const r = await buildPipeline(device, 'wgsl', create, clock());
    expect(r.ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
    if (r.ok) throw new Error('unreachable');
    expect(r.pipelineError).toEqual({ kind: 'validation', message: 'invalid module' });
  });
});
