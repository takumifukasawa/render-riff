/**
 * External control API (F7, decision 0021 A / B): the types shared by main (endpoint, routing
 * table) and both renderers (handler registries). Pure TS: no Node, no DOM.
 *
 * Wire: JSON-RPC 2.0, one JSON value per line (NDJSON), over a local socket main owns. The stable
 * error code is `error.data.code` (0021 B); `error.code` is the JSON-RPC number (`rpcCodeFor`).
 * Between main and a window the call travels as an `ApiCall` / `ApiReply` pair over IPC.
 */

/** Bumped only when an existing method changes incompatibly (new methods never bump it: 0021 B1). */
export const API_VERSION = 1;

/**
 * Stable error codes (decision 0021 B), plus the transport-level ones the wire needs: `parse` (not
 * JSON), `invalidRequest` (not a JSON-RPC request), `unauthorized` (no successful `rr.hello`, or a
 * wrong token) and `internal` (a handler failed in an unexpected way).
 */
export const API_ERROR_CODES = [
  'busy',
  'invalid',
  'disabled',
  'unknownMethod',
  'unknownCommand',
  'noEditor',
  'noOutput',
  'timeout',
  'relaunching',
  'unauthorized',
  'parse',
  'invalidRequest',
  'internal',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export function isApiErrorCode(v: unknown): v is ApiErrorCode {
  return (API_ERROR_CODES as readonly unknown[]).includes(v);
}

/** Which process answers a method (the routing table, 0021 A1). */
export type ApiTarget = 'editor' | 'output' | 'main';

/**
 * What a method does beyond answering (decision 0021 D / G for methods, F5-8, S1a): main's method
 * policy (main/api/router.ts) refuses the effects it lists.
 * - `writesProject`: rewrites the project's settings file (project.json).
 * - `live`: changes what the output shows, or its playback, at once.
 * - `file`: the call writes or exports files other than project.json. Not temp files (capture
 *   PNGs), and not the autosave that later stores an edited document (scene, timeline).
 * - `external`: sends data to an outside service or costs money.
 */
export const API_METHOD_EFFECTS = ['writesProject', 'live', 'file', 'external'] as const;
export type ApiMethodEffect = (typeof API_METHOD_EFFECTS)[number];

/**
 * What takes a write back: `app` = one step of the editor's own (scene) undo; `own` = a separate
 * history with its own undo (`vfx.undo`, the command `timeline.undo`); `none` = nothing does.
 */
export type ApiMethodUndo = 'app' | 'own' | 'none';

/**
 * What a method does (S1a), declared from what its handler really does. `dynamic`: it depends on
 * the arguments; the declaration is then the worst case, and the handler keeps its own refusals.
 */
export type ApiMethodTraits =
  | {
      readonly access: 'read';
      /** Only `external` makes sense on a read. */
      readonly effects?: readonly ApiMethodEffect[];
    }
  | {
      readonly access: 'write';
      readonly undo: ApiMethodUndo;
      readonly effects: readonly ApiMethodEffect[];
      readonly dynamic?: true;
    };

/** A JSON Schema object (descriptive: handlers validate their own params). */
export type JsonSchema = { readonly [key: string]: unknown };

/**
 * One method of the public catalogue: its route and the schemas of params / result. `rr.hello`
 * lists `name` + a hash of the schemas, so clients notice a changed method without a version bump.
 */
export type ApiMethodSpec = {
  readonly name: string;
  readonly target: ApiTarget;
  /** What it does (S1a): the method policy and the MCP annotations read it. */
  readonly traits: ApiMethodTraits;
  readonly summary: string;
  readonly params: JsonSchema;
  readonly result: JsonSchema;
  /** How long main waits for the window's answer (default `API_CALL_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
};

/** Default wait for a window's answer to one call. */
export const API_CALL_TIMEOUT_MS = 10_000;

export type ApiErrorBody = {
  code: ApiErrorCode;
  message: string;
  /** Extra fields beside `code` in `error.data` (`path` for `invalid`, `reason` for `disabled`). */
  data?: Record<string, unknown>;
};

/** main -> window: run `method` (a window handler); answered by an `ApiReply` with the same id. */
export type ApiCall = { id: number; method: string; params: unknown };

/** window -> main: the answer to one `ApiCall`. */
export type ApiReply =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: ApiErrorBody };

export type ApiError = Error & { readonly apiError: ApiErrorBody };

/** An Error that carries a stable code; handlers throw it, the dispatcher turns it into the reply. */
export function createApiError(
  code: ApiErrorCode,
  message: string,
  data?: Record<string, unknown>,
): ApiError {
  const body: ApiErrorBody = data ? { code, message, data } : { code, message };
  return Object.assign(new Error(message), { apiError: body });
}

export function isApiError(e: unknown): e is ApiError {
  if (typeof e !== 'object' || e === null || !('apiError' in e)) return false;
  return isApiErrorBody((e as { apiError: unknown }).apiError);
}

function isApiErrorBody(v: unknown): v is ApiErrorBody {
  if (typeof v !== 'object' || v === null) return false;
  const b = v as Record<string, unknown>;
  return (
    isApiErrorCode(b['code']) &&
    typeof b['message'] === 'string' &&
    (b['data'] === undefined || (typeof b['data'] === 'object' && b['data'] !== null))
  );
}

/** Any thrown value -> the error body sent back (`internal` for anything without a code). */
export function toApiErrorBody(e: unknown): ApiErrorBody {
  if (isApiError(e)) return e.apiError;
  const message = e instanceof Error ? e.message : String(e);
  return { code: 'internal', message };
}

export function isApiCall(v: unknown): v is ApiCall {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return Number.isSafeInteger(c['id']) && typeof c['method'] === 'string';
}

export function isApiReply(v: unknown): v is ApiReply {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (!Number.isSafeInteger(r['id'])) return false;
  if (r['ok'] === true) return true;
  return r['ok'] === false && isApiErrorBody(r['error']);
}

/** The JSON-RPC 2.0 `error.code` number for a stable code. */
export function rpcCodeFor(code: ApiErrorCode): number {
  switch (code) {
    case 'parse':
      return -32700;
    case 'invalidRequest':
      return -32600;
    case 'unknownMethod':
      return -32601;
    case 'invalid':
      return -32602;
    case 'internal':
      return -32603;
    case 'unauthorized':
      return -32001;
    default:
      return -32000;
  }
}
