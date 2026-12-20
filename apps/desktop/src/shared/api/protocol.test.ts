import { describe, expect, it } from 'vitest';
import { API_METHODS, methodTable } from './methods';
import {
  createApiError,
  isApiCall,
  isApiError,
  isApiReply,
  rpcCodeFor,
  toApiErrorBody,
} from './protocol';

describe('external API protocol (AI01)', () => {
  it('an ApiError carries its stable code through toApiErrorBody', () => {
    const e = createApiError('invalid', 'bad op', { path: ['ops', 0] });
    expect(isApiError(e)).toBe(true);
    expect(toApiErrorBody(e)).toEqual({
      code: 'invalid',
      message: 'bad op',
      data: { path: ['ops', 0] },
    });
  });

  it('anything else becomes internal', () => {
    expect(toApiErrorBody(new Error('boom'))).toEqual({ code: 'internal', message: 'boom' });
    expect(toApiErrorBody('x')).toEqual({ code: 'internal', message: 'x' });
    expect(isApiError({ apiError: { code: 'nope', message: '' } })).toBe(false);
  });

  it('guards calls and replies', () => {
    expect(isApiCall({ id: 1, method: 'rr.status', params: {} })).toBe(true);
    expect(isApiCall({ id: 1.5, method: 'x' })).toBe(false);
    expect(isApiReply({ id: 1, ok: true, result: null })).toBe(true);
    expect(isApiReply({ id: 1, ok: false, error: { code: 'busy', message: 'drag' } })).toBe(true);
    expect(isApiReply({ id: 1, ok: false, error: { code: 'weird', message: '' } })).toBe(false);
  });

  it('maps codes to JSON-RPC numbers', () => {
    expect(rpcCodeFor('parse')).toBe(-32700);
    expect(rpcCodeFor('unknownMethod')).toBe(-32601);
    expect(rpcCodeFor('invalid')).toBe(-32602);
    expect(rpcCodeFor('busy')).toBe(-32000);
  });

  it('the catalogue has the core methods once each', () => {
    const t = methodTable(API_METHODS);
    expect(t.get('rr.hello')?.target).toBe('main');
    expect(t.get('rr.status')?.target).toBe('main');
    expect(() => methodTable([...API_METHODS, API_METHODS[0]!])).toThrow(/twice/);
  });
});
