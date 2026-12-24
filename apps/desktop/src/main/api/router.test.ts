import { describe, expect, it, vi } from 'vitest';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import { API_INTERNAL } from '../../shared/api/methods-core';
import type { ApiCall, ApiMethodSpec } from '../../shared/api/protocol';
import { RENDER_RIFF_API_IDENTITY } from './app-identity';
import { helloResult, readStatus, registerCoreHandlers } from './core-handlers';
import {
  apiMethodPolicyFromEnv,
  createApiRouter,
  methodList,
  methodRefusal,
  registerMainApiHandler,
  routeApiCall,
  schemaHash,
  stableJson,
} from './router';
import {
  callWindowBridge,
  createWindowBridge,
  goneWindowBridge,
  readyWindowBridge,
  replyWindowBridge,
} from './window-bridge';

const spec = (name: string, target: ApiMethodSpec['target']): ApiMethodSpec => ({
  name,
  target,
  traits: { access: 'read' },
  summary: name,
  params: { type: 'object' },
  result: { type: 'object' },
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return (e as { apiError?: { code: string } }).apiError?.code ?? String(e);
  }
};

const GONE = { editor: 'noEditor', output: 'noOutput' };

function bridgeWithLog() {
  const sent: { role: AppRole; call: ApiCall }[] = [];
  const timers: (() => void)[] = [];
  const b = createWindowBridge({
    gone: GONE,
    send: (role, call) => {
      sent.push({ role, call });
      return true;
    },
    setTimer: (cb) => timers.push(cb),
    clearTimer: () => {},
  });
  return { b, sent, timers };
}

describe('window bridge (AI01): IPC request / response with timeout', () => {
  it('refuses a window that is not ready: noEditor / noOutput', async () => {
    const { b, sent } = bridgeWithLog();
    expect(await codeOf(callWindowBridge(b, 'editor', 'x', {}))).toBe('noEditor');
    expect(await codeOf(callWindowBridge(b, 'output', 'x', {}))).toBe('noOutput');
    expect(sent).toEqual([]);
  });

  it('resolves with the reply of the same window', async () => {
    const { b, sent } = bridgeWithLog();
    readyWindowBridge(b, 'editor');
    const p = callWindowBridge(b, 'editor', 'm', { a: 1 });
    const { id } = sent[0]!.call;
    expect(sent[0]).toEqual({ role: 'editor', call: { id, method: 'm', params: { a: 1 } } });
    replyWindowBridge(b, 'output', { id, ok: true, result: 'wrong window' }); // ignored
    replyWindowBridge(b, 'editor', { id, ok: true, result: 42 });
    await expect(p).resolves.toBe(42);
  });

  it('error replies keep their code and data', async () => {
    const { b, sent } = bridgeWithLog();
    readyWindowBridge(b, 'output');
    const p = callWindowBridge(b, 'output', 'm', null);
    replyWindowBridge(b, 'output', {
      id: sent[0]!.call.id,
      ok: false,
      error: { code: 'busy', message: 'drag', data: { why: 'x' } },
    });
    await expect(p).rejects.toMatchObject({ apiError: { code: 'busy', data: { why: 'x' } } });
  });

  it('times out', async () => {
    const { b, timers } = bridgeWithLog();
    readyWindowBridge(b, 'editor');
    const p = callWindowBridge(b, 'editor', 'slow', null, 5);
    timers[0]!();
    expect(await codeOf(p)).toBe('timeout');
    expect(b.pending.size).toBe(0);
  });

  it('a window reloading fails its calls in flight and refuses new ones until ready again', async () => {
    const { b } = bridgeWithLog();
    readyWindowBridge(b, 'editor');
    readyWindowBridge(b, 'output');
    const e = callWindowBridge(b, 'editor', 'm', null);
    const o = callWindowBridge(b, 'output', 'm', null);
    goneWindowBridge(b, 'editor');
    expect(await codeOf(e)).toBe('noEditor');
    expect(b.pending.size).toBe(1); // the output call is still waiting
    expect(await codeOf(callWindowBridge(b, 'editor', 'm', null))).toBe('noEditor');
    readyWindowBridge(b, 'editor');
    void o;
  });

  it('the in-flight loss is marked, the pre-call refusal is not (R702 C6)', async () => {
    const { b } = bridgeWithLog();
    readyWindowBridge(b, 'editor');
    const e = callWindowBridge(b, 'editor', 'm', null);
    goneWindowBridge(b, 'editor');
    await expect(e).rejects.toMatchObject({ apiError: { data: { inFlight: true } } });
    const pre = await callWindowBridge(b, 'editor', 'm', null).catch((x: unknown) => x);
    expect((pre as { apiError: { data?: unknown } }).apiError.data).toBeUndefined();
  });

  it('a send that fails (no window) is noEditor at once', async () => {
    const b = createWindowBridge({ gone: GONE, send: () => false });
    readyWindowBridge(b, 'editor');
    expect(await codeOf(callWindowBridge(b, 'editor', 'm', null))).toBe('noEditor');
    expect(b.ready.editor).toBe(false);
  });
});

describe('routing table (AI01, decision 0021 A1)', () => {
  it('sends each method to its target', async () => {
    const callWindow = vi.fn(async (role: AppRole, m: string) => `${role}:${m}`);
    const r = createApiRouter({
      methods: [spec('a.editor', 'editor'), spec('a.output', 'output'), spec('a.main', 'main')],
      callWindow,
    });
    registerMainApiHandler(r, 'a.main', (p) => ({ main: p }));
    await expect(routeApiCall(r, 'a.editor', 1)).resolves.toBe('editor:a.editor');
    await expect(routeApiCall(r, 'a.output', 1)).resolves.toBe('output:a.output');
    await expect(routeApiCall(r, 'a.main', 7)).resolves.toEqual({ main: 7 });
    expect(await codeOf(routeApiCall(r, 'nope', null))).toBe('unknownMethod');
    // internal window methods are not public
    expect(await codeOf(routeApiCall(r, API_INTERNAL.editorStatus, null))).toBe('unknownMethod');
  });

  it('main handlers only for catalogue methods routed to main, once', () => {
    const r = createApiRouter({
      methods: [spec('e', 'editor'), spec('m', 'main')],
      callWindow: vi.fn(),
    });
    expect(() => registerMainApiHandler(r, 'x', () => 0)).toThrow(/catalogue/);
    expect(() => registerMainApiHandler(r, 'e', () => 0)).toThrow(/routed to editor/);
    registerMainApiHandler(r, 'm', () => 0);
    expect(() => registerMainApiHandler(r, 'm', () => 0)).toThrow(/twice/);
  });

  it('schema hashes are stable across key order and change with the schema', () => {
    expect(stableJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
    const a = spec('x', 'main');
    const b = { ...a, params: { type: 'object' } };
    expect(schemaHash(a)).toBe(schemaHash(b));
    expect(schemaHash({ ...a, result: { type: 'string' } })).not.toBe(schemaHash(a));
    expect(schemaHash(a)).toMatch(/^[0-9a-f]{16}$/);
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
  const writer: ApiMethodSpec = {
    ...spec('x.set', 'main'),
    traits: { access: 'write', undo: 'none', effects: ['writesProject'] },
  };

  it('modules.set is marked writesProject and live; read methods are not', () => {
    const set = API_METHODS.find((m) => m.name === 'modules.set');
    expect(set?.traits.effects).toEqual(['writesProject', 'live']);
    expect(API_METHODS.find((m) => m.name === 'modules.list')?.traits.effects ?? []).toEqual([]);
  });

  it('the default policy allows a project-writing method', async () => {
    const r = createApiRouter({ methods: [writer], callWindow: vi.fn() });
    registerMainApiHandler(r, 'x.set', () => 'ran');
    expect(methodRefusal(writer, r.policy)).toBeNull();
    await expect(routeApiCall(r, 'x.set', {})).resolves.toBe('ran');
  });

  it('a refusing policy blocks it with disabled (the handler never runs)', async () => {
    const fn = vi.fn(() => 'ran');
    const r = createApiRouter({
      methods: [writer, spec('x.get', 'main')],
      callWindow: vi.fn(),
      policy: { refuse: ['writesProject'] },
    });
    registerMainApiHandler(r, 'x.set', fn);
    registerMainApiHandler(r, 'x.get', () => 'read');
    expect(await codeOf(routeApiCall(r, 'x.set', {}))).toBe('disabled');
    expect(fn).not.toHaveBeenCalled();
    await expect(routeApiCall(r, 'x.get', {})).resolves.toBe('read');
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
    expect(apiMethodPolicyFromEnv(RENDER_RIFF_API_IDENTITY, {})).toEqual({ refuse: [] });
    expect(
      apiMethodPolicyFromEnv(RENDER_RIFF_API_IDENTITY, {
        RENDER_RIFF_API_REFUSE: 'writesProject, nope',
      }),
    ).toEqual({
      refuse: ['writesProject'],
    });
    expect(
      apiMethodPolicyFromEnv(RENDER_RIFF_API_IDENTITY, {
        RENDER_RIFF_API_REFUSE: 'external,file, live',
      }),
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

  it('S1a: the default policy refuses no method of the catalogue', () => {
    const r = createApiRouter({ methods: API_METHODS, callWindow: vi.fn() });
    expect(API_METHODS.filter((m) => methodRefusal(m, r.policy) !== null)).toEqual([]);
  });

  it('S1a: traits are not part of the schema hash rr.hello lists', () => {
    const read = spec('x', 'main');
    const write: ApiMethodSpec = {
      ...read,
      traits: { access: 'write', undo: 'none', effects: ['live'] },
    };
    expect(schemaHash(write)).toBe(schemaHash(read));
  });
});
