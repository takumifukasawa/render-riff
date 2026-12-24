/**
 * One line per external call, for a log the user can see (decision 0021 G; S1b): the method and
 * its outcome, never the params or the token. The app says where the line goes. Plain Node.
 */
import { toApiErrorBody } from '../../shared/api/contract';

export type ApiCallLog = (method: string, outcome: string, ok: boolean) => void;

/** `['ops', 1, 'path']` -> `ops[1].path`. */
function formatApiPath(segments: readonly unknown[]): string {
  return segments
    .map((s, i) => (typeof s === 'number' ? `[${s}]` : i === 0 ? String(s) : `.${String(s)}`))
    .join('');
}

/** The short outcome of a failed call: the error code (+ path). */
export function apiOutcome(e: unknown): string {
  const b = toApiErrorBody(e);
  const segments = b.data?.['path'];
  const path =
    Array.isArray(segments) && segments.length > 0 ? ` at ${formatApiPath(segments)}` : '';
  return `${b.code}${path}`;
}

/** A method name that comes from outside, short enough for one line. */
export const shortMethodName = (method: string): string =>
  method.length > 60 ? `${method.slice(0, 57)}...` : method;

/**
 * The logger over the app's `write` (best effort: a failed write never changes the call's answer).
 * `unlogged`: methods that stay out of the log, such as the one that reads it.
 */
export function createCallLog(o: {
  write: (line: { method: string; outcome: string; ok: boolean }) => Promise<unknown>;
  unlogged?: ReadonlySet<string>;
}): ApiCallLog {
  return (method, outcome, ok) => {
    if (o.unlogged?.has(method)) return;
    void o.write({ method: shortMethodName(method), outcome, ok }).catch(() => undefined);
  };
}

/** Wrap the endpoint's dispatch: log each call once it is answered. */
export function withCallLog(
  log: ApiCallLog,
  dispatch: (method: string, params: unknown) => Promise<unknown>,
): (method: string, params: unknown) => Promise<unknown> {
  return async (method, params) => {
    try {
      const result = await dispatch(method, params);
      log(method, 'ok', true);
      return result;
    } catch (e) {
      log(method, apiOutcome(e), false);
      throw e;
    }
  };
}
