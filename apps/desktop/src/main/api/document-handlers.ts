/**
 * Main's handlers of the document methods (AI03, decision 0021 C): `scene.get` asks the window
 * that owns the layer (authored: the editor's document; runtime: the output's scene mirror), and
 * `logApiCall` writes one Console line (source `api`) per external call, through the editor.
 * Plain Node, no Electron.
 */
import { DOCUMENT_INTERNAL, type SceneGetResult } from '../../shared/api/methods-document';
import { CAPTURE_WAIT_MS } from '../../shared/api/methods-capture';
import { createApiError, toApiErrorBody } from '../../shared/api/protocol';
import { registerMainApiHandler, type ApiRouter } from './router';

/** Calls that are not logged: the Console reader would flood the 500-line window with itself. */
export const UNLOGGED_API_METHODS: ReadonlySet<string> = new Set(['console.read']);

export function registerDocumentHandlers(r: ApiRouter): void {
  registerMainApiHandler(r, 'scene.get', async (params) => {
    const p = (params ?? {}) as { layer?: unknown; afterSeq?: unknown };
    const layer = p.layer;
    if (layer !== 'authored' && layer !== 'runtime' && layer !== 'live')
      throw createApiError('invalid', 'layer must be authored, runtime or live', {
        path: ['layer'],
      });
    const after = p.afterSeq;
    if (after !== undefined) {
      if (typeof after !== 'number' || !Number.isInteger(after) || after < 0)
        throw createApiError('invalid', 'afterSeq must be an integer >= 0', {
          path: ['afterSeq'],
        });
      if (layer === 'authored')
        throw createApiError('invalid', 'afterSeq applies to layers runtime and live only', {
          path: ['afterSeq'],
        });
    }
    if (layer === 'authored')
      return (await r.callWindow(
        'editor',
        DOCUMENT_INTERNAL.sceneGetAuthored,
        null,
      )) as SceneGetResult;
    // R703 (S1): the output waits for the revision; the bridge's wait covers it
    return (await r.callWindow(
      'output',
      layer === 'live' ? DOCUMENT_INTERNAL.sceneGetLive : DOCUMENT_INTERNAL.sceneGetRuntime,
      after === undefined ? null : { afterSeq: after, waitMs: CAPTURE_WAIT_MS },
      after === undefined ? undefined : CAPTURE_WAIT_MS + 5_000,
    )) as SceneGetResult;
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
