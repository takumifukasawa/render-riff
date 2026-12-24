/**
 * The external API's wire (decision 0021 B1): NDJSON framing (one JSON-RPC 2.0 message per line)
 * and one session per connection. A session refuses every request until the app's hello method
 * succeeded with `{token}` (0021 G: the token is the main defence); a wrong token is answered and the
 * connection closed. Batches are not supported (`invalidRequest`). Plain Node, no Electron.
 */
import { timingSafeEqual } from 'node:crypto';
import {
  rpcCodeFor,
  toApiErrorBody,
  createApiError,
  type ApiErrorBody,
} from '../../shared/api/contract';
import { shortMethodName } from './call-log';

/** Longest accepted line (a request; scene ops can be large, captures are answers, not requests). */
export const MAX_LINE_CHARS = 4 * 1024 * 1024;
/** Longest line before the hello succeeded (a hello is tiny; an unauthenticated peer buffers little). */
export const MAX_PREAUTH_LINE_CHARS = 4 * 1024;
/** Requests of one connection running at once (each `capture` allocates a frame). */
export const MAX_INFLIGHT_PER_CONNECTION = 8;

export type LineDecoder = { buf: string; maxLine: number };

export function createLineDecoder(maxLine = MAX_LINE_CHARS): LineDecoder {
  return { buf: '', maxLine };
}

/**
 * Feed a decoded text chunk; returns the complete lines (without `\n` / `\r\n`), or `'overflow'`
 * when a line grew beyond the limit (the caller closes the connection).
 */
export function feedLineDecoder(d: LineDecoder, chunk: string): string[] | 'overflow' {
  // linear: only the new chunk is searched for `\n` (the kept tail has none)
  const lines: string[] = [];
  let start = 0;
  for (;;) {
    const nl = chunk.indexOf('\n', start);
    if (nl < 0) break;
    const line = d.buf + chunk.slice(start, nl);
    d.buf = '';
    if (line.length > d.maxLine) return 'overflow';
    lines.push(line.endsWith('\r') ? line.slice(0, -1) : line);
    start = nl + 1;
  }
  d.buf += chunk.slice(start);
  if (d.buf.length > d.maxLine) return 'overflow';
  return lines;
}

/** One JSON-RPC message as a line. */
export function encodeLine(msg: unknown): string {
  return `${JSON.stringify(msg)}\n`;
}

export type RpcId = string | number | null;

export function rpcResult(id: RpcId, result: unknown): object {
  return { jsonrpc: '2.0', id, result: result === undefined ? null : result };
}

export function rpcError(id: RpcId, body: ApiErrorBody): object {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: rpcCodeFor(body.code),
      message: body.message,
      data: { ...body.data, code: body.code },
    },
  };
}

/** Constant-time token comparison. */
export function tokensEqual(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export type ApiSessionDeps = {
  token: string;
  /** The method that opens the session (`{token}`). */
  helloMethod: string;
  /** Its result once the token matched. */
  hello: () => unknown;
  /** Every other method (the routing table); throws ApiErrors. */
  dispatch: (method: string, params: unknown) => Promise<unknown>;
  send: (line: string) => void;
  close: () => void;
  /** One line per call (method + outcome; never params or the token). */
  log?: (line: string) => void;
  /**
   * Called for the calls `dispatch` never sees (the hello, refused unauthenticated calls), so the
   * editor Console can show them (0021 G). Never gets params or the token.
   */
  audit?: (method: string, outcome: string, ok: boolean) => void;
  /** Concurrent dispatches allowed (default MAX_INFLIGHT_PER_CONNECTION); beyond it: `busy`. */
  maxInFlight?: number;
};

export type ApiSession = ApiSessionDeps & { authed: boolean; closed: boolean; inFlight: number };

export function createApiSession(deps: ApiSessionDeps): ApiSession {
  return { ...deps, authed: false, closed: false, inFlight: 0 };
}

function isRpcId(v: unknown): v is RpcId {
  return v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

function reply(s: ApiSession, msg: object): void {
  if (!s.closed) s.send(encodeLine(msg));
}

/** Close the session's connection (after the last reply was written). */
export function closeApiSession(s: ApiSession): void {
  if (s.closed) return;
  s.closed = true;
  s.close();
}

/** Handle one line of the connection (answers are written through `send`, possibly later). */
export async function execLineApiSession(s: ApiSession, line: string): Promise<void> {
  if (s.closed || line.trim() === '') return;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    reply(s, rpcError(null, { code: 'parse', message: 'not JSON' }));
    return;
  }
  if (Array.isArray(msg)) {
    reply(s, rpcError(null, { code: 'invalidRequest', message: 'batches are not supported' }));
    return;
  }
  if (typeof msg !== 'object' || msg === null) {
    reply(s, rpcError(null, { code: 'invalidRequest', message: 'not a JSON-RPC request' }));
    return;
  }
  const m = msg as Record<string, unknown>;
  const hasId = 'id' in m;
  const id = hasId && isRpcId(m['id']) ? m['id'] : null;
  if (m['jsonrpc'] !== '2.0' || typeof m['method'] !== 'string' || (hasId && !isRpcId(m['id']))) {
    reply(s, rpcError(id, { code: 'invalidRequest', message: 'not a JSON-RPC 2.0 request' }));
    return;
  }
  const method = m['method'];
  const params = m['params'];
  // a notification (no id) gets no answer, whatever happens
  const answer = (msg: object) => {
    if (hasId) reply(s, msg);
  };

  if (method === s.helloMethod) {
    const token = (params as { token?: unknown } | undefined)?.token;
    if (!tokensEqual(s.token, token)) {
      s.log?.(`[api] ${method} refused (wrong token)`);
      s.audit?.(method, 'unauthorized', false);
      answer(rpcError(id, { code: 'unauthorized', message: 'wrong token' }));
      closeApiSession(s);
      return;
    }
    s.authed = true;
    s.log?.(`[api] ${method} ok`);
    s.audit?.(method, 'ok', true);
    try {
      answer(rpcResult(id, await s.hello()));
    } catch (e) {
      answer(rpcError(id, toApiErrorBody(e)));
    }
    return;
  }
  if (!s.authed) {
    s.audit?.(shortMethodName(method), 'unauthorized', false);
    answer(
      rpcError(id, {
        code: 'unauthorized',
        message: `call ${s.helloMethod} {token} first (the token is in the discovery file)`,
      }),
    );
    return;
  }
  if (s.inFlight >= (s.maxInFlight ?? MAX_INFLIGHT_PER_CONNECTION)) {
    s.log?.(`[api] ${method} refused (too many requests in flight)`);
    answer(
      rpcError(id, { code: 'busy', message: 'too many requests in flight on this connection' }),
    );
    return;
  }
  s.inFlight++;
  try {
    const result = await s.dispatch(method, params);
    s.log?.(`[api] ${method} ok`);
    answer(rpcResult(id, result));
  } catch (e) {
    const body = toApiErrorBody(e);
    s.log?.(`[api] ${method} failed (${body.code})`);
    answer(rpcError(id, body));
  } finally {
    s.inFlight--;
  }
}

/** The error a session's caller raises for a method nobody knows. */
export function unknownMethodError(method: string): Error {
  return createApiError('unknownMethod', `unknown method ${method}`);
}
