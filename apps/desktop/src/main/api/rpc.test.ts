import { describe, expect, it } from 'vitest';
import { createApiError } from '../../shared/api/protocol';
import {
  createApiSession,
  createLineDecoder,
  execLineApiSession,
  feedLineDecoder,
  tokensEqual,
  type ApiSession,
} from './rpc';

describe('NDJSON framing (AI01)', () => {
  it('splits lines across chunks, keeps the partial tail, strips \\r', () => {
    const d = createLineDecoder();
    expect(feedLineDecoder(d, '{"a":')).toEqual([]);
    expect(feedLineDecoder(d, '1}\n{"b":2}\r\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
    expect(feedLineDecoder(d, ':3}\n')).toEqual(['{"c":3}']);
  });

  it('reports overflow when a line grows past the limit', () => {
    const d = createLineDecoder(8);
    expect(feedLineDecoder(d, '123456789')).toBe('overflow');
    expect(feedLineDecoder(createLineDecoder(8), '123456789\n')).toBe('overflow');
  });
});

describe('NDJSON framing: linear splitting (R702 C7 / A4)', () => {
  it('a dribbled long line is checked without re-splitting the buffer', () => {
    const d = createLineDecoder(1_000_000);
    const t0 = performance.now();
    for (let i = 0; i < 20_000; i++) expect(feedLineDecoder(d, 'x'.repeat(40))).toEqual([]);
    expect(d.buf.length).toBe(800_000);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(feedLineDecoder(d, '\nnext')).toHaveLength(1);
    expect(d.buf).toBe('next');
  });

  it('several lines in one chunk, a CRLF split across chunks', () => {
    const d = createLineDecoder();
    expect(feedLineDecoder(d, 'a\r')).toEqual([]);
    expect(feedLineDecoder(d, '\nb\nc\n')).toEqual(['a', 'b', 'c']);
  });
});

type Sent = { session: ApiSession; out: unknown[]; closed: () => boolean };

function session(dispatch = async (m: string, p: unknown): Promise<unknown> => ({ m, p })): Sent {
  const out: unknown[] = [];
  let closed = false;
  const s = createApiSession({
    token: 'tok',
    helloMethod: 'rr.hello',
    hello: () => ({ hi: true }),
    dispatch,
    send: (line) => {
      expect(line.endsWith('\n')).toBe(true);
      out.push(JSON.parse(line));
    },
    close: () => {
      closed = true;
    },
  });
  return { session: s, out, closed: () => closed };
}

const req = (id: unknown, method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params });

describe('API session: token (AI01, decision 0021 G)', () => {
  it('refuses every request before rr.hello', async () => {
    const t = session();
    await execLineApiSession(t.session, req(1, 'rr.status'));
    expect(t.out).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        error: expect.objectContaining({ code: -32001, data: { code: 'unauthorized' } }),
      },
    ]);
    expect(t.closed()).toBe(false);
  });

  it('a wrong token is refused and closes the connection', async () => {
    const t = session();
    await execLineApiSession(t.session, req(1, 'rr.hello', { token: 'nope' }));
    expect((t.out[0] as { error: { data: unknown } }).error.data).toEqual({ code: 'unauthorized' });
    expect(t.closed()).toBe(true);
    await execLineApiSession(t.session, req(2, 'rr.hello', { token: 'tok' }));
    expect(t.out).toHaveLength(1);
  });

  it('the right token authenticates; later calls are dispatched', async () => {
    const t = session();
    await execLineApiSession(t.session, req(1, 'rr.hello', { token: 'tok' }));
    await execLineApiSession(t.session, req('x', 'rr.status', { a: 1 }));
    expect(t.out).toEqual([
      { jsonrpc: '2.0', id: 1, result: { hi: true } },
      { jsonrpc: '2.0', id: 'x', result: { m: 'rr.status', p: { a: 1 } } },
    ]);
  });

  it('compares tokens in constant time and only as strings', () => {
    expect(tokensEqual('abc', 'abc')).toBe(true);
    expect(tokensEqual('abc', 'abd')).toBe(false);
    expect(tokensEqual('abc', 'ab')).toBe(false);
    expect(tokensEqual('abc', 123)).toBe(false);
  });
});

describe('API session: JSON-RPC errors (AI01, decision 0021 B)', () => {
  const authed = async (dispatch?: Parameters<typeof session>[0]) => {
    const t = session(dispatch);
    await execLineApiSession(t.session, req(0, 'rr.hello', { token: 'tok' }));
    t.out.length = 0;
    return t;
  };

  it('parse / invalid request / batch', async () => {
    const t = await authed();
    await execLineApiSession(t.session, '{oops');
    await execLineApiSession(t.session, JSON.stringify({ id: 3, method: 'x' }));
    await execLineApiSession(t.session, '[]');
    await execLineApiSession(t.session, '   ');
    expect(t.out.map((o) => (o as { error: { code: number; data: unknown } }).error)).toEqual([
      expect.objectContaining({ code: -32700, data: { code: 'parse' } }),
      expect.objectContaining({ code: -32600, data: { code: 'invalidRequest' } }),
      expect.objectContaining({ code: -32600, data: { code: 'invalidRequest' } }),
    ]);
    expect((t.out[1] as { id: unknown }).id).toBe(3);
  });

  it('stable codes travel in error.data.code with their extra fields', async () => {
    const t = await authed(async () => {
      throw createApiError('invalid', 'bad op', { path: ['ops', 0] });
    });
    await execLineApiSession(t.session, req(5, 'scene.apply'));
    expect(t.out).toEqual([
      {
        jsonrpc: '2.0',
        id: 5,
        error: { code: -32602, message: 'bad op', data: { code: 'invalid', path: ['ops', 0] } },
      },
    ]);
  });

  it('notifications get no answer', async () => {
    const calls: string[] = [];
    const t = await authed(async (m) => {
      calls.push(m);
      return 1;
    });
    await execLineApiSession(t.session, JSON.stringify({ jsonrpc: '2.0', method: 'rr.status' }));
    expect(calls).toEqual(['rr.status']);
    expect(t.out).toEqual([]);
  });
});

describe('API session: limits and audit (R702 C7 / S3)', () => {
  it('refuses requests beyond the in-flight cap with busy, and frees the slot afterwards', async () => {
    const gates: (() => void)[] = [];
    const out: unknown[] = [];
    const s = createApiSession({
      token: 'tok',
      helloMethod: 'rr.hello',
      hello: () => 1,
      dispatch: () => new Promise((r) => gates.push(() => r('done'))),
      send: (l) => out.push(JSON.parse(l)),
      close: () => {},
      maxInFlight: 2,
    });
    await execLineApiSession(s, req(0, 'rr.hello', { token: 'tok' }));
    const a = execLineApiSession(s, req(1, 'm'));
    const b = execLineApiSession(s, req(2, 'm'));
    await execLineApiSession(s, req(3, 'm'));
    expect(out.at(-1)).toMatchObject({ id: 3, error: { data: { code: 'busy' } } });
    gates.forEach((g) => g());
    await Promise.all([a, b]);
    const c = execLineApiSession(s, req(4, 'm'));
    expect(s.inFlight).toBe(1);
    gates.at(-1)!();
    await c;
    expect(out.at(-1)).toMatchObject({ id: 4, result: 'done' });
  });

  it('audits rr.hello (ok and refused) and unauthenticated calls, never the token', async () => {
    const calls: string[] = [];
    const mk = () =>
      createApiSession({
        token: 'secret-token',
        helloMethod: 'rr.hello',
        hello: () => 1,
        dispatch: async () => 1,
        send: () => {},
        close: () => {},
        audit: (m, o, ok) => calls.push(`${m}:${o}:${ok}`),
      });
    await execLineApiSession(mk(), req(1, 'rr.hello', { token: 'secret-token' }));
    await execLineApiSession(mk(), req(1, 'rr.hello', { token: 'wrong' }));
    await execLineApiSession(mk(), req(1, 'scene.get', { layer: 'authored' }));
    expect(calls).toEqual([
      'rr.hello:ok:true',
      'rr.hello:unauthorized:false',
      'scene.get:unauthorized:false',
    ]);
    expect(calls.join()).not.toContain('secret-token');
  });
});
