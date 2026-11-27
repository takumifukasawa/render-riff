import { describe, expect, it, vi } from 'vitest';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { ApplyResult } from '../engine/engine';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { createApplyController, type ApplyControllerDeps } from './apply-controller';
import { createApplyMetrics, samplesApplyMetrics } from './apply-metrics';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

const WGSL = 'fn acceleration() { let a = velocity_1; }\n@compute fn main() {}\n';
const okResult = (wgsl = WGSL): CompileResult => ({
  ok: true,
  wgsl,
  map: [
    {
      wgslBytes: { start: 28, end: 38 },
      wgslUtf16: { start: 28, end: 38 },
      kind: 'expr',
      glsl: {
        fragmentId: 'acceleration',
        bytes: { start: 5, end: 13 },
        utf16: { start: 5, end: 13 },
        assembledBytes: { start: 105, end: 113 },
      },
    },
  ],
  diagnostics: [],
  assembledGlsl: '',
  fragments: [],
});
const nagaFail = (): CompileResult => ({
  ok: false,
  wgsl: null,
  map: [],
  diagnostics: [
    {
      stage: 'parse',
      message: 'Unknown variable: vel',
      location: {
        fragmentId: 'acceleration',
        bytes: { start: 3, end: 6 },
        utf16: { start: 3, end: 6 },
        assembledBytes: { start: 103, end: 106 },
      },
    },
  ],
  assembledGlsl: '',
  fragments: [],
});
const response = (req: CompileRequest, result: CompileResult): CompileResponse => ({
  sketchPath: req.sketchPath,
  fragmentId: req.fragmentId,
  revision: req.revision,
  result,
  hostError: null,
  timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
  wasmLoads: 1,
});
const engineResult = (
  revision: number,
  status: ApplyResult['status'],
  extra: Partial<ApplyResult> = {},
): ApplyResult => ({
  kind: 'compute',
  revision,
  status,
  messages: [],
  pipelineError: null,
  timings: {
    moduleMs: 1,
    compilationInfoMs: 1,
    pipelineMs: 1,
    firstFrameAt: status === 'applied' ? 50 : null,
  },
  deviceLost: null,
  ...extra,
});

function setup() {
  const compiles: { req: CompileRequest; d: ReturnType<typeof deferred<CompileResponse>> }[] = [];
  const applies: { wgsl: string; revision: number; d: ReturnType<typeof deferred<ApplyResult>> }[] =
    [];
  const shown: (readonly EditorDiagnostic[])[] = [];
  const metrics = createApplyMetrics();
  const deps: ApplyControllerDeps = {
    compile: (req) => {
      const d = deferred<CompileResponse>();
      compiles.push({ req, d });
      return d.promise;
    },
    applyCompute: vi.fn((wgsl: string, revision: number) => {
      const d = deferred<ApplyResult>();
      applies.push({ wgsl, revision, d });
      return d.promise;
    }),
    supersede: vi.fn(),
    onDiagnostics: (list) => shown.push(list),
    sketchPath: 'default',
    displayPath: 'sketches/default/acceleration.glsl',
    metrics,
    log: { info: () => {}, warn: () => {} },
  };
  return { ctl: createApplyController(deps), deps, compiles, applies, shown, metrics };
}

describe('apply controller', () => {
  it('success: compile -> engine -> clears diagnostics', async () => {
    const { ctl, compiles, applies, shown, metrics } = setup();
    const p = ctl.apply('code');
    await tick();
    expect(compiles[0]!.req).toMatchObject({
      fragmentId: 'acceleration',
      code: 'code',
      revision: 1,
    });
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    expect(applies[0]).toMatchObject({ wgsl: WGSL, revision: 1 });
    applies[0]!.d.resolve(engineResult(1, 'applied'));
    const out = await p;
    expect(out.status).toBe('applied');
    expect(shown.at(-1)).toEqual([]);
    expect(samplesApplyMetrics(metrics)[0]).toMatchObject({
      revision: 1,
      outcome: 'applied',
      convertMs: 1,
    });
  });

  it('Naga failure: shows diagnostics, engine is never called (previous pipeline keeps running)', async () => {
    const { ctl, deps, compiles, shown } = setup();
    const p = ctl.apply('bad');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, nagaFail()));
    const out = await p;
    expect(out.status).toBe('compile-failed');
    expect(deps.applyCompute).not.toHaveBeenCalled();
    expect(shown.at(-1)).toEqual([
      {
        path: 'sketches/default/acceleration.glsl',
        stage: 'Parse',
        message: 'Unknown variable: vel',
        range: { from: 3, to: 6 },
      },
    ]);
  });

  it('WebGPU failure: shows back-mapped diagnostics; engine reported failed (not swapped)', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p = ctl.apply('code');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    applies[0]!.d.resolve(
      engineResult(1, 'failed', {
        messages: [
          {
            type: 'error',
            message: "unresolved value 'velocity_1'",
            offset: 28,
            length: 10,
            lineNum: 1,
            linePos: 29,
          },
        ],
        // Dawn also reports the module validation error restating the message.
        pipelineError: { kind: 'validation', message: 'Error while parsing WGSL: ...' },
      }),
    );
    const out = await p;
    expect(out.status).toBe('gpu-failed');
    const d = shown.at(-1)!;
    expect(d).toHaveLength(1); // the restated validation error is not duplicated
    expect(d[0]).toMatchObject({
      stage: 'WebGPU',
      range: { from: 5, to: 13 },
      wgsl: { text: WGSL, range: { from: 28, to: 38 }, position: { line: 1, column: 29 } },
    });
  });

  it('pipeline error: panel only (no range), stage Pipeline', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p = ctl.apply('code');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    applies[0]!.d.resolve(
      engineResult(1, 'failed', {
        pipelineError: { kind: 'pipeline', message: 'no entry point main' },
      }),
    );
    await p;
    expect(shown.at(-1)).toEqual([
      {
        path: 'sketches/default/acceleration.glsl',
        stage: 'Pipeline',
        message: 'no entry point main',
        range: null,
        wgsl: { text: WGSL },
      },
    ]);
  });

  it('out-of-order compile responses: only the latest revision surfaces', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p1 = ctl.apply('old');
    const p2 = ctl.apply('new');
    await tick();
    // rev 2 fails in Naga first, then rev 1 (valid) returns late.
    compiles[1]!.d.resolve(response(compiles[1]!.req, nagaFail()));
    expect((await p2).status).toBe('compile-failed');
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    expect((await p1).status).toBe('stale');
    expect(applies).toHaveLength(0); // the stale rev 1 never reaches the engine
    expect(shown).toHaveLength(1);
    expect(shown[0]![0]!.message).toBe('Unknown variable: vel');
  });

  it('out-of-order engine responses: a late failure of an older revision is dropped', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p1 = ctl.apply('a');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    const p2 = ctl.apply('b');
    await tick();
    compiles[1]!.d.resolve(response(compiles[1]!.req, okResult()));
    await tick();
    expect(applies.map((a) => a.revision)).toEqual([1, 2]);
    applies[1]!.d.resolve(engineResult(2, 'applied'));
    expect((await p2).status).toBe('applied');
    applies[0]!.d.resolve(
      engineResult(1, 'failed', { pipelineError: { kind: 'pipeline', message: 'late' } }),
    );
    expect((await p1).status).toBe('stale');
    expect(shown).toEqual([[]]);
  });

  it('tells the engine about every issued revision before compiling (supersede)', async () => {
    const { ctl, deps, compiles } = setup();
    void ctl.apply('a');
    void ctl.apply('b');
    // Synchronous, in issue order, before any compile response exists.
    expect(deps.supersede).toHaveBeenNthCalledWith(1, 1);
    expect(deps.supersede).toHaveBeenNthCalledWith(2, 2);
    await tick();
    expect(compiles).toHaveLength(2);
  });

  it('a newer revision in flight hides an older success result too', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p1 = ctl.apply('a');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    void ctl.apply('b'); // still compiling
    applies[0]!.d.resolve(engineResult(1, 'applied'));
    expect((await p1).status).toBe('stale');
    expect(shown).toEqual([]);
  });

  it('host error is shown as a positionless diagnostic', async () => {
    const { ctl, compiles, shown } = setup();
    const p = ctl.apply('a');
    await tick();
    compiles[0]!.d.resolve({
      ...response(compiles[0]!.req, okResult()),
      result: null,
      hostError: 'utility crashed',
    });
    expect((await p).status).toBe('host-error');
    expect(shown.at(-1)![0]).toMatchObject({ stage: 'Host', range: null });
    expect(shown.at(-1)![0]!.message).toContain('utility crashed');
  });

  it('compile IPC rejection: host-error with a positionless Host diagnostic and a sample', async () => {
    const deps0 = setup();
    const { metrics, shown } = deps0;
    const ctl = createApplyController({
      ...deps0.deps,
      compile: () => Promise.reject(new Error('ipc channel closed')),
    });
    const out = await ctl.apply('a');
    expect(out.status).toBe('host-error');
    expect(out.diagnostics).toEqual([
      {
        path: 'sketches/default/acceleration.glsl',
        stage: 'Host',
        message: 'compiler host: ipc channel closed',
        range: null,
      },
    ]);
    expect(shown.at(-1)).toEqual(out.diagnostics);
    expect(samplesApplyMetrics(metrics).at(-1)).toMatchObject({
      revision: 1,
      outcome: 'host-error',
    });
    expect(samplesApplyMetrics(metrics).at(-1)!.compileReturnedAt).not.toBeNull();
  });

  it('compile IPC rejection of a superseded revision is stale (nothing shown)', async () => {
    const deps0 = setup();
    let reject!: (e: unknown) => void;
    let n = 0;
    const ctl = createApplyController({
      ...deps0.deps,
      compile: (req) =>
        n++ === 0
          ? new Promise<CompileResponse>((_, r) => (reject = r))
          : Promise.resolve(response(req, nagaFail())),
    });
    const p1 = ctl.apply('a');
    expect((await ctl.apply('b')).status).toBe('compile-failed');
    reject(new Error('late'));
    const o1 = await p1;
    expect(o1.status).toBe('stale');
    expect(o1.diagnostics).toBeNull();
    expect(deps0.shown).toHaveLength(1);
  });

  it('device lost: replaces stale diagnostics with a positionless restart hint', async () => {
    const { ctl, compiles, applies, shown, metrics } = setup();
    const p1 = ctl.apply('bad');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, nagaFail()));
    await p1;
    const p2 = ctl.apply('code');
    await tick();
    compiles[1]!.d.resolve(response(compiles[1]!.req, okResult()));
    await tick();
    applies[0]!.d.resolve(
      engineResult(2, 'disposed', { deviceLost: { reason: 'unknown', message: 'gone' } }),
    );
    const out = await p2;
    expect(out.status).toBe('disposed');
    expect(out.diagnostics).toEqual([
      {
        path: 'sketches/default/acceleration.glsl',
        stage: 'WebGPU',
        message: 'GPU device lost: unknown (gone) — restart the app',
        range: null,
      },
    ]);
    expect(shown.at(-1)).toEqual(out.diagnostics); // the Naga error is gone
    expect(samplesApplyMetrics(metrics).at(-1)).toMatchObject({ revision: 2, outcome: 'disposed' });
  });

  it('engine disposed (no device loss): nothing shown', async () => {
    const { ctl, compiles, applies, shown } = setup();
    const p = ctl.apply('code');
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    applies[0]!.d.resolve(engineResult(1, 'disposed'));
    expect((await p).diagnostics).toBeNull();
    expect(shown).toEqual([]);
  });

  it('substitution test: engine gets the mutated WGSL, diagnostics are labelled', async () => {
    const { ctl, compiles, applies, shown, metrics } = setup();
    const p = ctl.apply('code', { substitution: 'no-entry-point' });
    await tick();
    compiles[0]!.d.resolve(response(compiles[0]!.req, okResult()));
    await tick();
    expect(applies[0]!.wgsl).toContain('fn nain(');
    applies[0]!.d.resolve(
      engineResult(1, 'failed', {
        pipelineError: { kind: 'pipeline', message: 'entry point not found' },
      }),
    );
    const out = await p;
    expect(out.substitution).toBe('no-entry-point');
    expect(shown.at(-1)![0]!.message).toMatch(/^\[substitution test\] /);
    expect(samplesApplyMetrics(metrics)[0]!.substitution).toBe('no-entry-point');
  });
});
