/**
 * Main <-> window request / response for the external API (decision 0021 A1): main sends an
 * `ApiCall` to the editor or output window over IPC and waits (bounded) for the `ApiReply`.
 *
 * A window counts as reachable only between its `ready` (the page booted its handler registry) and
 * the next reload / crash / close (`gone`): a call meanwhile is refused at once with `noEditor` /
 * `noOutput`, and the calls in flight when it goes are rejected the same way, marked `data.inFlight` (the command may
 * have run: callers must not retry it elsewhere). Pure (IPC and timers
 * injected).
 */
import type { AppRole } from '../../shared/app-windows';
import {
  API_CALL_TIMEOUT_MS,
  createApiError,
  type ApiCall,
  type ApiReply,
} from '../../shared/api/protocol';

type Pending = {
  role: AppRole;
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: unknown;
};

export type WindowBridgeDeps = {
  /** Post the call to the window; false when it does not exist. */
  send: (role: AppRole, call: ApiCall) => boolean;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

export type WindowBridge = {
  readonly deps: WindowBridgeDeps;
  nextId: number;
  readonly pending: Map<number, Pending>;
  readonly ready: Record<AppRole, boolean>;
};

export function createWindowBridge(deps: WindowBridgeDeps): WindowBridge {
  return { deps, nextId: 1, pending: new Map(), ready: { editor: false, output: false } };
}

const downError = (role: AppRole, why: string, data?: Record<string, unknown>) =>
  role === 'editor'
    ? createApiError('noEditor', `editor window ${why}`, data)
    : createApiError('noOutput', `output window ${why}`, data);

const setT = (b: WindowBridge, cb: () => void, ms: number) =>
  (b.deps.setTimer ?? ((f, t) => setTimeout(f, t)))(cb, ms);
const clearT = (b: WindowBridge, t: unknown) =>
  (b.deps.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(t);

/** Call `method` in the `role` window; rejects with an ApiError (noEditor / noOutput / timeout). */
export function callWindowBridge(
  b: WindowBridge,
  role: AppRole,
  method: string,
  params: unknown,
  timeoutMs = API_CALL_TIMEOUT_MS,
): Promise<unknown> {
  if (!b.ready[role]) return Promise.reject(downError(role, 'is reloading or missing'));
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
      reject(downError(role, 'is missing'));
    }
  });
}

/** A reply from the `role` window (a reply to another window's call is ignored). */
export function replyWindowBridge(b: WindowBridge, role: AppRole, reply: ApiReply): void {
  const p = b.pending.get(reply.id);
  if (!p || p.role !== role) return;
  b.pending.delete(reply.id);
  clearT(b, p.timer);
  if (reply.ok) p.resolve(reply.result);
  else p.reject(createApiError(reply.error.code, reply.error.message, reply.error.data));
}

/** The `role` page booted its handler registry: calls go through from now on. */
export function readyWindowBridge(b: WindowBridge, role: AppRole): void {
  b.ready[role] = true;
}

/** The `role` window is reloading / crashed / closed: refuse calls, fail the ones in flight. */
export function goneWindowBridge(b: WindowBridge, role: AppRole): void {
  b.ready[role] = false;
  for (const [id, p] of [...b.pending]) {
    if (p.role !== role) continue;
    b.pending.delete(id);
    clearT(b, p.timer);
    p.reject(downError(role, `went away during ${p.method}`, { inFlight: true }));
  }
}
