/**
 * The package's router (`app-mcp-bridge/host`) over render-riff's own catalogue, handlers and
 * effects. How the router and the window bridge work is tested in the package.
 */
import {
  apiMethodPolicyFromEnv,
  createApiRouter,
  methodList,
  registerMainApiHandler,
  routeApiCall,
} from 'app-mcp-bridge/host';
import { describe, expect, it, vi } from 'vitest';
import { API_METHODS } from '../../shared/api/methods';
import { API_INTERNAL } from '../../shared/api/methods-core';
import { API_METHOD_EFFECTS } from '../../shared/api/protocol';
import { RENDER_RIFF_API_IDENTITY } from './app-identity';
import { helloResult, readStatus, registerCoreHandlers } from './core-handlers';

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as { apiError?: { code: string } }).apiError?.code ?? String(e);
  }
};

describe('routing table (AI01, decision 0021 A1)', () => {
  it('internal window methods are not public', async () => {
    const r = createApiRouter({ methods: API_METHODS, callWindow: vi.fn() });
    for (const name of Object.values(API_INTERNAL))
      expect(await codeOf(routeApiCall(r, name, null))).toBe('unknownMethod');
  });
});

describe('core methods (AI01): rr.hello / rr.status', () => {
  const deps = { appVersion: '1.2.3', mode: 'dev' as const, projectRoot: () => '/work/my-proj' };

  it('rr.hello lists every public method with its hash', () => {
    const r = createApiRouter({ methods: API_METHODS, callWindow: vi.fn() });
    const hello = helloResult(r, deps);
    expect(hello.app).toEqual({ name: 'render-riff', version: '1.2.3', mode: 'dev' });
    expect(hello.apiVersion).toBe(1);
    // every catalogue entry, the core first (later modules add theirs)
    expect(hello.methods.map((m) => m.name)).toEqual(API_METHODS.map((m) => m.name));
    expect(hello.methods.map((m) => m.name).slice(0, 2)).toEqual(['rr.hello', 'rr.status']);
    expect(hello.methods).toEqual(methodList(r));
  });

  it('rr.status joins main, editor and output parts', async () => {
    const r = createApiRouter({
      methods: API_METHODS,
      callWindow: async (role) =>
        role === 'editor'
          ? { scene: 'main', playing: true, errors: 2 }
          : { engine: { state: 'running' }, playing: true, panic: 'off' },
    });
    registerCoreHandlers(r, deps);
    await expect(routeApiCall(r, 'rr.status', {})).resolves.toEqual({
      app: { version: '1.2.3', mode: 'dev' },
      project: { root: '/work/my-proj', name: 'my-proj' },
      scene: { name: 'main' },
      engine: { state: 'running' },
      playing: true,
      errors: 2,
      panic: 'off',
      windows: { editor: 'up', output: 'up' },
    });
  });

  it('rr.status with a window down: its fields are null', async () => {
    const r = createApiRouter({
      methods: API_METHODS,
      callWindow: async (role) => {
        if (role === 'editor') throw new Error('noEditor');
        return { engine: { state: 'error', message: 'x' }, playing: false, panic: 'blackout' };
      },
    });
    const s = await readStatus(r, deps);
    expect(s).toMatchObject({
      scene: null,
      errors: null,
      playing: false,
      panic: 'blackout',
      windows: { editor: 'down', output: 'up' },
    });
  });
});

describe('unknown params (R702 S5)', () => {
  const r = createApiRouter({
    methods: API_METHODS,
    callWindow: async () => 'window',
  });

  it('are rejected with invalid + path for every schema that says additionalProperties:false', async () => {
    await expect(
      routeApiCall(r, 'scene.get', { layer: 'authored', afterseq: 1 }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid', data: { path: ['afterseq'] } } });
    await expect(routeApiCall(r, 'console.read', { levl: 'error' })).rejects.toMatchObject({
      apiError: { code: 'invalid', data: { path: ['levl'] } },
    });
  });

  it('known keys and absent params pass', async () => {
    expect(await routeApiCall(r, 'console.read', { level: 'error' })).toBe('window');
    expect(await routeApiCall(r, 'console.read', undefined)).toBe('window');
  });

  it('every catalogue schema either lists its keys or is open on purpose', () => {
    for (const m of API_METHODS) {
      const sch = m.params as { additionalProperties?: unknown; properties?: unknown };
      if (sch.additionalProperties === false) expect(typeof sch.properties).toBe('object');
    }
  });
});

describe('method policy (F5-8, decision 0021 D / G for methods)', () => {
  it('modules.set is marked writesProject and live; read methods are not', () => {
    const set = API_METHODS.find((m) => m.name === 'modules.set');
    expect(set?.traits.effects).toEqual(['writesProject', 'live']);
    expect(API_METHODS.find((m) => m.name === 'modules.list')?.traits.effects ?? []).toEqual([]);
  });

  it('blocks the real modules.set the same way', async () => {
    const r = createApiRouter({
      methods: API_METHODS,
      callWindow: vi.fn(),
      policy: { refuse: ['writesProject'] },
    });
    const fn = vi.fn();
    registerMainApiHandler(r, 'modules.set', fn);
    expect(await codeOf(routeApiCall(r, 'modules.set', { name: 'a', enabled: true }))).toBe(
      'disabled',
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it('reads the policy from RENDER_RIFF_API_REFUSE (unknown names ignored)', () => {
    expect(apiMethodPolicyFromEnv(RENDER_RIFF_API_IDENTITY, {}, API_METHOD_EFFECTS)).toEqual({
      refuse: [],
    });
    expect(
      apiMethodPolicyFromEnv(
        RENDER_RIFF_API_IDENTITY,
        {
          RENDER_RIFF_API_REFUSE: 'writesProject, nope',
        },
        API_METHOD_EFFECTS,
      ),
    ).toEqual({
      refuse: ['writesProject'],
    });
    expect(
      apiMethodPolicyFromEnv(
        RENDER_RIFF_API_IDENTITY,
        {
          RENDER_RIFF_API_REFUSE: 'external,file, live',
        },
        API_METHOD_EFFECTS,
      ),
    ).toEqual({
      refuse: ['live', 'file', 'external'],
    });
  });

  it('S1a: refusing live stops scene.apply and params.set, not scene.get', async () => {
    const callWindow = vi.fn(async () => 'window');
    const r = createApiRouter({ methods: API_METHODS, callWindow, policy: { refuse: ['live'] } });
    registerMainApiHandler(r, 'scene.get', () => 'scene');
    expect(await codeOf(routeApiCall(r, 'scene.apply', { ops: [] }))).toBe('disabled');
    // dynamic: the worst case counts, whatever the param
    expect(await codeOf(routeApiCall(r, 'params.set', { id: 'a', value: 1 }))).toBe('disabled');
    expect(callWindow).not.toHaveBeenCalled();
    await expect(routeApiCall(r, 'scene.get', { layer: 'authored' })).resolves.toBe('scene');
  });

  it('S1a: the default policy refuses no method of the catalogue', async () => {
    const r = createApiRouter({ methods: API_METHODS, callWindow: vi.fn() });
    const codes = await Promise.all(API_METHODS.map((m) => codeOf(routeApiCall(r, m.name, {}))));
    expect(codes).toHaveLength(API_METHODS.length);
    expect(codes).not.toContain('disabled');
  });
});
