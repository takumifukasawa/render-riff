import { describe, expect, it, vi } from 'vitest';
import { createApiError, type ApiCall, type ApiReply } from '../../../shared/api/protocol';
import type { ControlApi } from '../../../shared/preload-api';
import {
  connectApiHandlerRegistry,
  createApiHandlerRegistry,
  dispatchApiCall,
  registerApiHandler,
} from './registry';

describe('window handler registry (AI01)', () => {
  it('runs the registered handler (sync or async); unknown -> unknownMethod', async () => {
    const reg = createApiHandlerRegistry('editor');
    registerApiHandler(reg, 'a', (p) => ({ got: p }));
    registerApiHandler(reg, 'b', async () => undefined);
    expect(await dispatchApiCall(reg, { id: 1, method: 'a', params: 3 })).toEqual({
      id: 1,
      ok: true,
      result: { got: 3 },
    });
    expect(await dispatchApiCall(reg, { id: 2, method: 'b', params: null })).toEqual({
      id: 2,
      ok: true,
      result: null,
    });
    expect(await dispatchApiCall(reg, { id: 3, method: 'zz', params: null })).toMatchObject({
      ok: false,
      error: { code: 'unknownMethod' },
    });
  });

  it('refusals keep their stable code; other throws are internal', async () => {
    const reg = createApiHandlerRegistry('output');
    registerApiHandler(reg, 'busy', () => {
      throw createApiError('busy', 'drag', { what: 'move' });
    });
    registerApiHandler(reg, 'boom', async () => {
      throw new Error('kaput');
    });
    expect(await dispatchApiCall(reg, { id: 1, method: 'busy', params: null })).toEqual({
      id: 1,
      ok: false,
      error: { code: 'busy', message: 'drag', data: { what: 'move' } },
    });
    expect(await dispatchApiCall(reg, { id: 2, method: 'boom', params: null })).toEqual({
      id: 2,
      ok: false,
      error: { code: 'internal', message: 'kaput' },
    });
  });

  it('modules register per name, once; unregister removes only their own', () => {
    const reg = createApiHandlerRegistry('editor');
    const off = registerApiHandler(reg, 'x', () => 1);
    expect(() => registerApiHandler(reg, 'x', () => 2)).toThrow(/twice/);
    off();
    expect(reg.handlers.has('x')).toBe(false);
  });

  it('connects to main: answers calls, says ready', async () => {
    const reg = createApiHandlerRegistry('editor');
    registerApiHandler(reg, 'ping', () => 'pong');
    let onCall: ((c: ApiCall) => void) | null = null;
    const replies: ApiReply[] = [];
    const control: ControlApi = {
      onCall: (cb) => {
        onCall = cb;
        return () => (onCall = null);
      },
      reply: (r) => replies.push(r),
      ready: vi.fn(),
    };
    const off = connectApiHandlerRegistry(reg, control);
    expect(control.ready).toHaveBeenCalledTimes(1);
    onCall!({ id: 9, method: 'ping', params: null });
    await vi.waitFor(() => expect(replies).toEqual([{ id: 9, ok: true, result: 'pong' }]));
    off();
    expect(onCall).toBe(null);
    expect(connectApiHandlerRegistry(reg, undefined)).toBeTypeOf('function');
  });
});
