import { describe, expect, it } from 'vitest';
import { isApiError, type ApiErrorBody } from '../../../../shared/api/protocol';
import { parseDocOps } from './doc-params';

function refusal(ops: unknown): ApiErrorBody {
  try {
    parseDocOps(ops, 10);
  } catch (e) {
    expect(isApiError(e)).toBe(true);
    return (e as { apiError: ApiErrorBody }).apiError;
  }
  throw new Error('expected a refusal');
}

describe('parseDocOps (vfx.* / post.* / material.*): keys an op does not take (AF1)', () => {
  it.each([
    [{ op: 'insert', path: ['initialize'], value: {}, at: 0 }, 'at'],
    [{ op: 'test', path: ['id'], val: 'fx' }, 'val'],
    [{ op: 'set', path: ['id'], value: 1, index: 0 }, 'index'],
    [{ op: 'remove', path: ['id'], value: 1 }, 'value'],
  ])('refuses %j and names the key', (op, key) => {
    const e = refusal([{ op: 'remove', path: ['ok'] }, op]);
    expect(e).toMatchObject({ code: 'invalid', data: { path: ['ops', 1, key] } });
    expect(e.message).toContain(`${op.op} does not take "${key}"`);
  });

  it('a set without a value is told so, also with the key mistyped', () => {
    expect(refusal([{ op: 'set', path: ['id'] }]).message).toContain('set needs a value');
    expect(refusal([{ op: 'set', path: ['id'], val: 1 }]).message).toContain('"val"');
  });

  it('takes every documented key', () => {
    const ops = [
      { op: 'set', path: ['a'], value: null },
      { op: 'insert', path: ['a'], index: 0, value: 1 },
      { op: 'insert', path: ['a'], value: 1 },
      { op: 'remove', path: ['a', 0] },
      { op: 'test', path: ['a'], value: 1 },
      { op: 'test', path: ['a'] },
    ];
    expect(parseDocOps(ops, 10)).toEqual(ops);
  });
});
