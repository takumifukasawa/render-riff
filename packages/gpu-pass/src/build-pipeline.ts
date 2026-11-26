// "WGSL -> shader module -> getCompilationInfo() -> create*PipelineAsync()" with
// diagnostics and timings. Shared by the compute and render apply paths.

/** A `GPUCompilationMessage` copied field by field (offset/length are UTF-16 units). */
export interface ShaderMessage {
  type: GPUCompilationMessageType;
  message: string;
  lineNum: number;
  linePos: number;
  offset: number;
  length: number;
}

export interface PipelineError {
  /** `validation`: captured by an error scope; `pipeline`: createPipelineAsync rejected. */
  kind: 'validation' | 'pipeline';
  message: string;
  /** `GPUPipelineError.reason` when present. */
  reason?: string;
}

export interface BuildTimings {
  /** createShaderModule() call. */
  moduleMs: number;
  /** await getCompilationInfo(). */
  compilationInfoMs: number;
  /** await create*PipelineAsync(); 0 when skipped because compilation failed. */
  pipelineMs: number;
}

export type BuildResult<P> =
  | { ok: true; pipeline: P; messages: ShaderMessage[]; timings: BuildTimings }
  | {
      ok: false;
      messages: ShaderMessage[];
      pipelineError: PipelineError | null;
      timings: BuildTimings;
    };

type BuildDevice = Pick<GPUDevice, 'createShaderModule' | 'pushErrorScope' | 'popErrorScope'>;

function toMessage(m: GPUCompilationMessage): ShaderMessage {
  return {
    type: m.type,
    message: m.message,
    lineNum: m.lineNum,
    linePos: m.linePos,
    offset: m.offset,
    length: m.length,
  };
}

function toPipelineError(e: unknown): PipelineError {
  if (e instanceof Error) {
    const reason = (e as { reason?: unknown }).reason;
    return typeof reason === 'string'
      ? { kind: 'pipeline', reason, message: e.message }
      : { kind: 'pipeline', message: e.message };
  }
  return { kind: 'pipeline', message: String(e) };
}

/**
 * Build a pipeline from WGSL. Never throws for shader problems: they come back
 * as `messages` (compilation info, unchanged) and/or `pipelineError`.
 *
 * Error scopes are pushed and popped synchronously around each GPU call (not
 * across an await), so concurrent builds cannot interleave scopes.
 */
export async function buildPipeline<P>(
  device: BuildDevice,
  code: string,
  create: (module: GPUShaderModule) => Promise<P>,
  now: () => number = () => performance.now(),
): Promise<BuildResult<P>> {
  const t0 = now();
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code });
  const moduleScope = device.popErrorScope();
  const t1 = now();
  const info = await module.getCompilationInfo();
  const messages = info.messages.map(toMessage);
  const moduleError = await moduleScope;
  const t2 = now();
  const timings: BuildTimings = { moduleMs: t1 - t0, compilationInfoMs: t2 - t1, pipelineMs: 0 };

  if (moduleError || messages.some((m) => m.type === 'error')) {
    return {
      ok: false,
      messages,
      pipelineError: moduleError ? { kind: 'validation', message: moduleError.message } : null,
      timings,
    };
  }

  device.pushErrorScope('validation');
  const creating = create(module);
  const pipelineScope = device.popErrorScope();
  let pipeline: P | undefined;
  let pipelineError: PipelineError | null = null;
  try {
    pipeline = await creating;
  } catch (e) {
    pipelineError = toPipelineError(e);
  }
  const scopeError = await pipelineScope;
  if (!pipelineError && scopeError) {
    pipelineError = { kind: 'validation', message: scopeError.message };
  }
  timings.pipelineMs = now() - t2;
  if (pipelineError || pipeline === undefined) {
    return {
      ok: false,
      messages,
      pipelineError: pipelineError ?? { kind: 'pipeline', message: 'no pipeline' },
      timings,
    };
  }
  return { ok: true, pipeline, messages, timings };
}
