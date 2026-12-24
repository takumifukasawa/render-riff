/**
 * Main <-> window request / response for the external API (decision 0021 A1): main sends an
 * `ApiCall` to one of the app's windows over IPC and waits (bounded) for the `ApiReply`.
 *
 * A window counts as reachable only between its `ready` (the page booted its handler registry) and
 * the next reload / crash / close (`gone`): a call meanwhile is refused at once with the
 * error code the app gives for that window, and the calls in flight when it goes are rejected the same way, marked `data.inFlight` (the command may
 * have run: callers must not retry it elsewhere). Pure (IPC and timers
 * injected).
 */
import {
  API_CALL_TIMEOUT_MS,
  createApiError,
  type ApiCall,
  type ApiReply,
} from '../../shared/api/contract';

type Pending = {
  role: string;
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: unknown;
};

export type WindowBridgeDeps<Role extends string> = {
  /** Every window of the app -> the error code of a call it cannot answer (down, reloading). */
  gone: Readonly<Record<Role, string>>;
  /** Post the call to the window; false when it does not exist. */
  send: (role: Role, call: ApiCall) => boolean;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

export type WindowBridge<Role extends string> = {
  readonly deps: WindowBridgeDeps<Role>;
  nextId: number;
  readonly pending: Map<number, Pending>;
  readonly ready: Record<Role, boolean>;
};

export function createWindowBridge<Role extends string>(
  deps: WindowBridgeDeps<Role>,
): WindowBridge<Role> {
  const ready = Object.fromEntries(Object.keys(deps.gone).map((role) => [role, false]));
  return { deps, nextId: 1, pending: new Map(), ready: ready as Record<Role, boolean> };
}

const downError = <Role extends string>(
  b: WindowBridge<Role>,
  role: Role,
  why: string,
  data?: Record<string, unknown>,
) => createApiError<string>(b.deps.gone[role], `${role} window ${why}`, data);

type Timers = { readonly deps: Pick<WindowBridgeDeps<string>, 'setTimer' | 'clearTimer'> };
const setT = (b: Timers, cb: () => void, ms: number) =>
  (b.deps.setTimer ?? ((f, t) => setTimeout(f, t)))(cb, ms);
const clearT = (b: Timers, t: unknown) =>
  (b.deps.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(t);

/** Call `method` in the `role` window; rejects with an ApiError (the `gone` code / timeout). */
export function callWindowBridge<Role extends string>(
  b: WindowBridge<Role>,
  role: Role,
  method: string,
  params: unknown,
  timeoutMs = API_CALL_TIMEOUT_MS,
): Promise<unknown> {
  if (!b.ready[role]) return Promise.reject(downError(b, role, 'is reloading or missing'));
  const id = b.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setT(
      b,
      () => {
        if (!b.pending.delete(id)) return;
        reject(
          createApiError('timeout', `${role} window did not answer ${method} in ${timeoutMs} ms`),
        );
      },
      timeoutMs,
    );
    b.pending.set(id, { role, method, resolve, reject, timer });
    if (!b.deps.send(role, { id, method, params: params ?? null })) {
      b.pending.delete(id);
      clearT(b, timer);
      b.ready[role] = false;
      reject(downError(b, role, 'is missing'));
    }
  });
}

/** A reply from the `role` window (a reply to another window's call is ignored). */
export function replyWindowBridge<Role extends string>(
  b: WindowBridge<Role>,
  role: Role,
  reply: ApiReply,
): void {
  const p = b.pending.get(reply.id);
  if (!p || p.role !== role) return;
  b.pending.delete(reply.id);
  clearT(b, p.timer);
  if (reply.ok) p.resolve(reply.result);
  else p.reject(createApiError(reply.error.code, reply.error.message, reply.error.data));
}

/** The `role` page booted its handler registry: calls go through from now on. */
export function readyWindowBridge<Role extends string>(b: WindowBridge<Role>, role: Role): void {
  b.ready[role] = true;
}

/** The `role` window is reloading / crashed / closed: refuse calls, fail the ones in flight. */
export function goneWindowBridge<Role extends string>(b: WindowBridge<Role>, role: Role): void {
  b.ready[role] = false;
  for (const [id, p] of [...b.pending]) {
    if (p.role !== role) continue;
    b.pending.delete(id);
    clearT(b, p.timer);
    p.reject(downError(b, role, `went away during ${p.method}`, { inFlight: true }));
  }
}
