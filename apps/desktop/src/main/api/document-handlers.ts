/**
 * Main's handlers of the document methods (AI03, decision 0021 C): `scene.get` asks the window
 * that owns the layer (authored: the editor's document; runtime: the output's scene mirror), and
 * `logApiCall` writes one Console line (source `api`) per external call, through the editor.
 * Plain Node, no Electron.
 */
import { DOCUMENT_INTERNAL, type SceneGetResult } from '../../shared/api/methods-document';
import { createApiError, toApiErrorBody } from '../../shared/api/protocol';
import { registerMainApiHandler, type ApiRouter } from './router';

/** Calls that are not logged: the Console reader would flood the 500-line window with itself. */
export const UNLOGGED_API_METHODS: ReadonlySet<string> = new Set(['console.read']);

export function registerDocumentHandlers(r: ApiRouter): void {
  registerMainApiHandler(r, 'scene.get', async (params) => {
    const layer = (params as { layer?: unknown } | null)?.layer;
    if (layer !== 'authored' && layer !== 'runtime')
      throw createApiError('invalid', 'layer must be authored or runtime', { path: ['layer'] });
    return (await (layer === 'authored'
      ? r.callWindow('editor', DOCUMENT_INTERNAL.sceneGetAuthored, null)
      : r.callWindow('output', DOCUMENT_INTERNAL.sceneGetRuntime, null))) as SceneGetResult;
  });
}

/** `['ops', 1, 'path']` -> `ops[1].path` (the Console line's wording). */
function formatApiPath(segments: readonly unknown[]): string {
  return segments
    .map((s, i) => (typeof s === 'number' ? `[${s}]` : i === 0 ? String(s) : `.${String(s)}`))
    .join('');
}

/** The short outcome of one call for the Console line: `ok` or the error code (+ path). */
export function apiOutcome(e: unknown): string {
  const b = toApiErrorBody(e);
  const segments = b.data?.['path'];
  const path =
    Array.isArray(segments) && segments.length > 0 ? ` at ${formatApiPath(segments)}` : '';
  return `${b.code}${path}`;
}

/**
 * The Console logger: tells the editor to log one call (source `api`). Best effort: a down editor
 * or a failed log never changes the call's answer. Never gets params or the token.
 */
export function createApiCallLog(
  r: ApiRouter,
): (method: string, outcome: string, ok: boolean) => void {
  return (method, outcome, ok) => {
    if (UNLOGGED_API_METHODS.has(method)) return;
    // the name comes from outside: keep the line short
    const shown = method.length > 60 ? `${method.slice(0, 57)}...` : method;
    void r
      .callWindow('editor', DOCUMENT_INTERNAL.apiLog, { method: shown, outcome, ok })
      .catch(() => undefined);
  };
}

/** Wrap the endpoint's dispatch: after each call (not `UNLOGGED_API_METHODS`), log it. */
export function withApiCallLog(
  r: ApiRouter,
  dispatch: (method: string, params: unknown) => Promise<unknown>,
): (method: string, params: unknown) => Promise<unknown> {
  const log = createApiCallLog(r);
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
