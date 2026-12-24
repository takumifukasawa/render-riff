import { describe, expect, it, vi } from 'vitest';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import { DOCUMENT_INTERNAL } from '../../shared/api/methods-document';
import { createApiError } from '../../shared/api/protocol';
import { apiOutcome, registerDocumentHandlers, withApiCallLog } from './document-handlers';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

type Call = { role: AppRole; method: string; params: unknown };

function setup(answer: (c: Call) => unknown = () => ({ ok: true })) {
  const calls: Call[] = [];
  const router = createApiRouter({
    methods: API_METHODS,
    callWindow: async (role, method, params) => {
      calls.push({ role, method, params });
      return answer({ role, method, params });
    },
  });
  registerDocumentHandlers(router);
  return { router, calls };
}

describe('document methods in the catalogue (AI03)', () => {
  it('names them, routes scene.get through main and the rest to the editor', () => {
    const by = new Map(API_METHODS.map((m) => [m.name, m.target]));
    expect(by.get('scene.get')).toBe('main');
    for (const n of [
      'scene.apply',
      'scene.keep',
      'selection.get',
      'console.read',
      'diagnostics.get',
    ])
      expect(by.get(n)).toBe('editor');
    // the internal window methods are not public
    for (const n of Object.values(DOCUMENT_INTERNAL)) expect(by.has(n)).toBe(false);
  });
});

describe('scene.get routing (AI03)', () => {
  it('authored goes to the editor, runtime to the output', async () => {
    const { router, calls } = setup(({ role }) => ({ layer: role }));
    expect(await routeApiCall(router, 'scene.get', { layer: 'authored' })).toEqual({
      layer: 'editor',
    });
    expect(await routeApiCall(router, 'scene.get', { layer: 'runtime' })).toEqual({
      layer: 'output',
    });
    expect(await routeApiCall(router, 'scene.get', { layer: 'live' })).toEqual({
      layer: 'output',
    });
    expect(calls.map((c) => [c.role, c.method])).toEqual([
      ['editor', DOCUMENT_INTERNAL.sceneGetAuthored],
      ['output', DOCUMENT_INTERNAL.sceneGetRuntime],
      ['output', DOCUMENT_INTERNAL.sceneGetLive],
    ]);
  });

  it('afterSeq: live waits like runtime; authored refuses it', async () => {
    const { router, calls } = setup(({ role }) => ({ layer: role }));
    await routeApiCall(router, 'scene.get', { layer: 'live', afterSeq: 3 });
    expect(calls.map((c) => [c.role, c.method])).toEqual([
      ['output', DOCUMENT_INTERNAL.sceneGetLive],
    ]);
    await expect(
      routeApiCall(router, 'scene.get', { layer: 'authored', afterSeq: 3 }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid', data: { path: ['afterSeq'] } } });
  });

  it('a bad layer is invalid + path, nothing is asked', async () => {
    const { router, calls } = setup();
    await expect(routeApiCall(router, 'scene.get', { layer: 'x' })).rejects.toMatchObject({
      apiError: { code: 'invalid', data: { path: ['layer'] } },
    });
    await expect(routeApiCall(router, 'scene.get', null)).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    expect(calls).toEqual([]);
  });

  it('a window that is down answers noEditor / noOutput through the bridge error', async () => {
    const { router } = setup(({ role }) => {
      throw createApiError(role === 'editor' ? 'noEditor' : 'noOutput', 'down');
    });
    await expect(routeApiCall(router, 'scene.get', { layer: 'runtime' })).rejects.toMatchObject({
      apiError: { code: 'noOutput' },
    });
  });
});

describe('Console log of external calls (AI03)', () => {
  const logs = (calls: Call[]) =>
    calls.filter((c) => c.method === DOCUMENT_INTERNAL.apiLog).map((c) => c.params);
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('logs one line per call: ok, or the error code (+ path)', async () => {
    const { router, calls } = setup();
    const dispatch = withApiCallLog(router, async (m) => {
      if (m === 'scene.apply') throw createApiError('invalid', 'x', { path: ['ops', 1] });
      return null;
    });
    await dispatch('scene.get', {}).catch(() => undefined);
    await dispatch('scene.apply', {}).catch(() => undefined);
    await dispatch('nope.method', {}).catch(() => undefined);
    await flush();
    expect(logs(calls)).toEqual([
      { method: 'scene.get', outcome: 'ok', ok: true },
      { method: 'scene.apply', outcome: 'invalid at ops[1]', ok: false },
      { method: 'nope.method', outcome: 'ok', ok: true },
    ]);
  });

  it('does not log console.read (it would flood its own window), keeps the call result', async () => {
    const { router, calls } = setup();
    const dispatch = withApiCallLog(router, async () => 42);
    expect(await dispatch('console.read', {})).toBe(42);
    await flush();
    expect(logs(calls)).toEqual([]);
  });

  it('a down editor or a failing log never changes the answer', async () => {
    const { router } = setup(() => {
      throw createApiError('noEditor', 'down');
    });
    const dispatch = withApiCallLog(router, async () => 'result');
    expect(await dispatch('rr.status', {})).toBe('result');
    const failing = withApiCallLog(router, async () => {
      throw createApiError('busy', 'b');
    });
    await expect(failing('scene.apply', {})).rejects.toMatchObject({ apiError: { code: 'busy' } });
    await flush();
  });

  it('shortens a long method name from outside', async () => {
    const { router, calls } = setup();
    await withApiCallLog(router, async () => null)('x'.repeat(200), {});
    await flush();
    expect((logs(calls)[0] as { method: string }).method.length).toBeLessThanOrEqual(60);
  });

  it('apiOutcome: the error code, with the path when there is one', () => {
    expect(apiOutcome(createApiError('busy', 'm'))).toBe('busy');
    expect(apiOutcome(new Error('boom'))).toBe('internal');
    vi.fn();
  });
});
