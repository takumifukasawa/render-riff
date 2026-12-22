// @vitest-environment jsdom
// F6-R1: what the running player hears (engine events, the GPU device, uncaptured WebGPU errors)
// ends in a visible text, not only a console line (plan f6-export "失敗時の動き").
import { describe, expect, it, vi } from 'vitest';
import { wirePlayerFailures, type FailureSources } from './failure-wiring';
import { createStatusView } from './status-view';

function setup(device: Promise<unknown> = Promise.resolve({})) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const handlers = new Map<string, (e: unknown) => void>();
  let gpuError: ((m: string) => void) | null = null;
  const noDevice = vi.fn();
  const root = document.createElement('div');
  const view = createStatusView(root);
  const sources: FailureSources = {
    on: ((type: string, h: (e: unknown) => void) => {
      handlers.set(type, h);
      return () => {};
    }) as FailureSources['on'],
    onGpuError: (cb) => {
      gpuError = cb;
    },
    device,
    noDevice,
  };
  wirePlayerFailures(sources, view);
  const emit = (type: string, e: unknown) => handlers.get(type)!(e);
  return { view, emit, gpuError: (m: string) => gpuError!(m), noDevice };
}

describe('player failure wiring (F6-R1)', () => {
  it('a Pipeline diagnostic of a function is a corner line', () => {
    const { view, emit } = setup();
    emit('function.diagnostics', {
      id: 'post.grade',
      diagnostics: [{ stage: 'Pipeline', message: 'entry point fs not found', range: null }],
    });
    expect(view.lines()).toEqual(['post.grade: entry point fs not found']);
  });

  it('an uncaptured WebGPU error (the browser WGSL compiler / pipeline validation) is a corner line', () => {
    const { view, gpuError } = setup();
    gpuError('Error while parsing WGSL: :3:1 error: unresolved identifier');
    gpuError('Error while parsing WGSL: :3:1 error: unresolved identifier'); // every frame: once
    expect(view.lines()).toHaveLength(1);
    expect(view.lines()[0]).toMatch(/^WebGPU error: .*unresolved identifier/);
    expect(view.fatalText()).toBeNull();
  });

  it('a project script that fails to load in the browser is a corner line', () => {
    const { view, emit } = setup();
    emit('scripts.state', {
      diagnostics: [
        {
          file: 'scripts/spin.ts',
          line: 4,
          col: 2,
          message: 'Failed to fetch dynamically imported module',
        },
        {
          file: 'scripts',
          line: null,
          col: null,
          message: 'could not load the project scripts: 404',
        },
      ],
    });
    expect(view.lines()).toEqual([
      'Script scripts/spin.ts:4: Failed to fetch dynamically imported module',
      'Script scripts: could not load the project scripts: 404',
    ]);
  });

  it('the timeline audio warning stays a corner line; other warnings do not show', () => {
    const { view, emit } = setup();
    emit('script.warn', { message: '[timeline] audio/a.ogg: silent (cannot decode)' });
    emit('script.warn', { message: 'something else' });
    expect(view.lines()).toEqual([
      'Playing without sound: audio/a.ogg (cannot decode). This browser may not decode the format.',
    ]);
  });

  it('a GPU device that cannot be had after the adapter probe shows the no-adapter / device failure', async () => {
    const { noDevice } = setup(Promise.reject(new Error('OperationError: requestDevice failed')));
    await new Promise((r) => setTimeout(r, 0));
    expect(noDevice).toHaveBeenCalledWith({
      kind: 'no-adapter',
      detail: 'Error: OperationError: requestDevice failed',
    });
  });

  it('a device that comes is not a failure', async () => {
    const { noDevice, view } = setup();
    await new Promise((r) => setTimeout(r, 0));
    expect(noDevice).not.toHaveBeenCalled();
    expect(view.fatalText()).toBeNull();
  });
});
