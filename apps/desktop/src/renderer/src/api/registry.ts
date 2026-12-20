/**
 * A window's handler registry of the external API (AI01, decision 0021 A1): main routes a public
 * method to the window its catalogue entry names (shared/api/methods.ts); the window runs the
 * handler registered here under that name. One registry per page (editor/boot.ts,
 * output/boot.ts). Plain data + functions; used by both pages (no engine / editor imports).
 *
 * Modules add methods by registering on the page's registry (`registerApiHandler(
 * getEditorApiRegistry(), 'commands.list', fn)`); a call that arrives before its module registered
 * is answered `unknownMethod`.
 */
import type { AppRole } from '../../../shared/app-windows';
import {
  createApiError,
  toApiErrorBody,
  type ApiCall,
  type ApiReply,
} from '../../../shared/api/protocol';
import type { ControlApi } from '../../../shared/preload-api';

/** Throws ApiErrors (`createApiError`) for refusals; may be async. */
export type ApiHandler = (params: unknown) => unknown;

export type ApiHandlerRegistry = {
  readonly role: AppRole;
  readonly handlers: Map<string, ApiHandler>;
};

export function createApiHandlerRegistry(role: AppRole): ApiHandlerRegistry {
  return { role, handlers: new Map() };
}

/** Register `name`'s handler (a second registration is a programming error). Returns unregister. */
export function registerApiHandler(
  reg: ApiHandlerRegistry,
  name: string,
  fn: ApiHandler,
): () => void {
  if (reg.handlers.has(name)) throw new Error(`API handler ${name} registered twice (${reg.role})`);
  reg.handlers.set(name, fn);
  return () => {
    if (reg.handlers.get(name) === fn) reg.handlers.delete(name);
  };
}

/** Run one call; never throws (failures become error replies). */
export async function dispatchApiCall(reg: ApiHandlerRegistry, call: ApiCall): Promise<ApiReply> {
  const fn = reg.handlers.get(call.method);
  try {
    if (!fn)
      throw createApiError('unknownMethod', `${reg.role} window has no method ${call.method}`);
    const result = await fn(call.params);
    return { id: call.id, ok: true, result: result === undefined ? null : result };
  } catch (e) {
    return { id: call.id, ok: false, error: toApiErrorBody(e) };
  }
}

/** Answer main's calls with this registry and tell main the page is ready. Returns disconnect. */
export function connectApiHandlerRegistry(
  reg: ApiHandlerRegistry,
  control: ControlApi | undefined,
): () => void {
  if (!control) return () => {};
  const off = control.onCall((call) => {
    void dispatchApiCall(reg, call).then((reply) => control.reply(reply));
  });
  control.ready();
  return off;
}
