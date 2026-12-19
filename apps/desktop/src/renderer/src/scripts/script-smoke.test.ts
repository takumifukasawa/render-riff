import { createBuiltinModuleRegistry, defineComponent, prop } from '@render-riff/scene';
import { describe, expect, it, vi } from 'vitest';
import { createScriptLoader } from './script-loader';
import { outputSmokeLine, outputSmokeProblem, runOutputScriptSmoke } from './script-smoke';

const spin = defineComponent({ id: 'smoke-spin', props: { speed: prop.number({ default: 1 }) } });

describe('PK1 output script smoke', () => {
  it('ok needs a file, a component and no diagnostics', () => {
    const load = {
      files: ['scripts/a.ts'],
      components: [{ def: spin, file: 'scripts/a.ts', exportName: 'S' }],
      diagnostics: [],
    };
    expect(outputSmokeProblem(load)).toBeNull();
    expect(outputSmokeProblem({ ...load, files: [] })).toBe('main served no script files');
    expect(outputSmokeProblem({ ...load, components: [] })).toBe(
      'no component definition was exported',
    );
    expect(
      outputSmokeProblem({
        ...load,
        diagnostics: [{ file: 'scripts/a.ts', line: 1, col: 2, message: 'Failed to fetch' }],
      }),
    ).toBe('scripts/a.ts:1:2 Failed to fetch');
    expect(
      outputSmokeProblem({
        ...load,
        diagnostics: [
          {
            file: 'scripts/a.ts',
            line: null,
            col: null,
            message: 'could not load scripts/a.ts: x',
          },
        ],
      }),
    ).toBe('could not load scripts/a.ts: x');
  });

  it('the line main parses', () => {
    expect(outputSmokeLine(null, { gen: 1, files: 2, components: 1 })).toBe(
      '[smoke-output] ok gen=1 files=2 components=1',
    );
    expect(outputSmokeLine('Failed to\nfetch')).toBe('[smoke-output] failed(Failed to fetch)');
  });

  it('runs the real loader and logs one line (import over the scheme stubbed)', async () => {
    const log = vi.fn();
    const loader = createScriptLoader({
      registry: createBuiltinModuleRegistry(),
      global: {},
      api: {
        begin: () =>
          Promise.resolve({ gen: 2, files: ['scripts/a.ts'], edits: {}, diagnostics: [] }),
      },
      importUrl: (url) =>
        url === 'rr-script://g2/scripts/a.ts'
          ? Promise.resolve({ S: spin })
          : Promise.reject(new Error(`unexpected ${url}`)),
    });
    await runOutputScriptSmoke(loader, log);
    expect(log).toHaveBeenCalledWith('[smoke-output] ok gen=2 files=1 components=1');
  });

  it('a failed import or a failed begin is reported, never thrown', async () => {
    const log = vi.fn();
    const failing = (begin: () => Promise<never> | ReturnType<typeof Promise.resolve>) =>
      createScriptLoader({
        registry: createBuiltinModuleRegistry(),
        global: {},
        api: { begin: begin as never },
        importUrl: () =>
          Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
      });
    await runOutputScriptSmoke(
      failing(() =>
        Promise.resolve({ gen: 1, files: ['scripts/a.ts'], edits: {}, diagnostics: [] }),
      ),
      log,
    );
    expect(String(log.mock.calls[0]?.[0])).toMatch(
      /^\[smoke-output\] failed\(could not load scripts\/a\.ts.*Failed to fetch/,
    );
    await runOutputScriptSmoke(
      failing(() => Promise.reject(new Error('no ipc'))),
      log,
    );
    expect(log.mock.calls[1]?.[0]).toBe('[smoke-output] failed(Error: no ipc)');
  });
});
