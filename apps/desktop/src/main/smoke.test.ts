import { describe, expect, it, vi } from 'vitest';
import { isSmokeMode, runSmoke, smokeReason } from './smoke';
import type { CompileResponse } from '../shared/compiler-protocol';

function resp(over: Partial<CompileResponse>): CompileResponse {
  return {
    sketchPath: 's',
    fragmentId: 'acceleration',
    revision: 1,
    result: { ok: true, wgsl: 'fn x(){}' } as CompileResponse['result'],
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
    ...over,
  };
}

describe('smoke', () => {
  it('reports whether the API endpoint would open (R702 S6)', async () => {
    const run = async (apiEndpoint: boolean) => {
      const log = vi.fn();
      await runSmoke({
        compile: () => Promise.resolve(resp({})),
        loadDefaultSketch: () => Promise.resolve(''),
        wasmEntry: 'x',
        isPackaged: true,
        log,
        apiEndpoint,
      });
      return String(log.mock.calls[0]?.[0]);
    };
    expect(await run(false)).toContain(' api=off');
    expect(await run(true)).toContain(' api=on');
  });

  it('SB02: reports the project script check and fails on a problem', async () => {
    const run = async (problem: string | null) => {
      const log = vi.fn();
      const code = await runSmoke({
        compile: () => Promise.resolve(resp({})),
        loadDefaultSketch: () => Promise.resolve(''),
        wasmEntry: 'x',
        isPackaged: true,
        log,
        checkScript: () => Promise.resolve(problem),
      });
      return { code, line: String(log.mock.calls[0]?.[0]) };
    };
    expect(await run(null)).toMatchObject({ code: 0, line: expect.stringContaining(' script=ok') });
    expect(await run('no lexer')).toMatchObject({
      code: 1,
      line: expect.stringContaining(' script=failed(no lexer)'),
    });
  });

  it('SB04: reports the type definitions check and fails on a problem', async () => {
    const run = async (problem: string | null) => {
      const log = vi.fn();
      const code = await runSmoke({
        compile: () => Promise.resolve(resp({})),
        loadDefaultSketch: () => Promise.resolve(''),
        wasmEntry: 'x',
        isPackaged: true,
        log,
        checkTypes: () => Promise.resolve(problem),
      });
      return { code, line: String(log.mock.calls[0]?.[0]) };
    };
    expect(await run(null)).toMatchObject({ code: 0, line: expect.stringContaining(' types=ok') });
    expect(await run('missing')).toMatchObject({
      code: 1,
      line: expect.stringContaining(' types=failed(missing)'),
    });
  });

  it('is opt-in via env', () => {
    expect(isSmokeMode({ RENDER_RIFF_SMOKE: '1' })).toBe(true);
    expect(isSmokeMode({})).toBe(false);
  });

  it('prints ok=true and exits 0 on a successful compile', async () => {
    const log = vi.fn();
    const code = await runSmoke({
      compile: () => Promise.resolve(resp({})),
      loadDefaultSketch: () => Promise.resolve('vec3 acceleration(){}'),
      wasmEntry: '/R/shader.js',
      isPackaged: true,
      log,
    });
    expect(code).toBe(0);
    expect(log.mock.calls[0]?.[0]).toContain('ok=true wgslLen=8');
  });

  it('exits 1 on host error', async () => {
    const code = await runSmoke({
      compile: () => Promise.resolve(resp({ result: null, hostError: 'boom' })),
      loadDefaultSketch: () => Promise.resolve(''),
      wasmEntry: 'x',
      isPackaged: false,
      log: () => {},
    });
    expect(code).toBe(1);
  });

  it('also compiles the default surface() and SDF map(p) templates (R413, review 4b F7)', async () => {
    const seen: string[] = [];
    const log = vi.fn();
    const code = await runSmoke({
      compile: (req) => {
        seen.push(`${req.fragmentId}:${req.code.length > 0}`);
        return Promise.resolve(resp({ fragmentId: req.fragmentId }));
      },
      loadDefaultSketch: () => Promise.resolve('vec3 acceleration(){}'),
      wasmEntry: '/R/shader.js',
      isPackaged: true,
      log,
    });
    expect(code).toBe(0);
    expect(seen).toEqual(['acceleration:true', 'material.default:true', 'map:true']);
    expect(log.mock.calls[0]?.[0]).toContain('surface=ok map=ok');
  });

  it('fails when a stage-4 template does not compile', async () => {
    const log = vi.fn();
    const code = await runSmoke({
      compile: (req) =>
        Promise.resolve(
          req.fragmentId === 'map'
            ? resp({ result: { ok: false } as CompileResponse['result'] })
            : resp({}),
        ),
      loadDefaultSketch: () => Promise.resolve('vec3 acceleration(){}'),
      wasmEntry: 'x',
      isPackaged: true,
      log,
    });
    expect(code).toBe(1);
    expect(log.mock.calls[0]?.[0]).toContain('ok=false');
    expect(log.mock.calls[0]?.[0]).toContain('surface=ok map=failed');
  });

  it('RV01: checks the sample project New Project copies; a missing one fails', async () => {
    const run = (problem: string | null) => {
      const log = vi.fn();
      return runSmoke({
        compile: () => Promise.resolve(resp({})),
        loadDefaultSketch: () => Promise.resolve('vec3 acceleration(){}'),
        wasmEntry: 'x',
        isPackaged: true,
        log,
        checkSampleProject: () => Promise.resolve(problem),
      }).then((code) => ({ code, line: String(log.mock.calls[0]?.[0]) }));
    };
    const good = await run(null);
    expect(good.code).toBe(0);
    expect(good.line).toContain('sample=ok');
    const bad = await run('no project.json');
    expect(bad.code).toBe(1);
    expect(bad.line).toContain('sample=missing(no project.json)');
  });

  it('PK1: reports the output window import of a project script and fails on a problem', async () => {
    const run = async (check: () => Promise<string | null>) => {
      const log = vi.fn();
      const code = await runSmoke({
        compile: () => Promise.resolve(resp({})),
        loadDefaultSketch: () => Promise.resolve(''),
        wasmEntry: 'x',
        isPackaged: true,
        log,
        checkOutputScript: check,
      });
      return { code, line: String(log.mock.calls[0]?.[0]) };
    };
    expect(await run(() => Promise.resolve(null))).toMatchObject({
      code: 0,
      line: expect.stringContaining(' outputScript=ok'),
    });
    expect(await run(() => Promise.resolve('Failed to fetch\n  at x'))).toMatchObject({
      code: 1,
      line: expect.stringContaining(' outputScript=failed(Failed to fetch at x)'),
    });
    expect(await run(() => Promise.reject(new Error('boom')))).toMatchObject({
      code: 1,
      line: expect.stringContaining(' outputScript=failed(Error: boom)'),
    });
  });

  it('PK1: a failure reason stays on the one [smoke] line, bounded', () => {
    expect(smokeReason('a\n\tb   c')).toBe('a b c');
    expect(smokeReason('x'.repeat(500))).toHaveLength(200);
  });
});
