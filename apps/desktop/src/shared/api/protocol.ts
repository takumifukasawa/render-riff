/**
 * render-riff's side of the external control API contract (F7, decision 0021 A / B; S1b): its
 * windows as method targets, its own effects and error codes and its API version, over the contract
 * of the package `app-mcp-bridge` (decision 0047). The app's files import these names from here.
 * Pure TS: no Node, no DOM.
 */
import type { AppRole } from '../app-windows';
import {
  API_BASE_ERROR_CODES,
  API_BASE_METHOD_EFFECTS,
  createApiError as createError,
  isApiError as isError,
  isApiReply as isReply,
  toApiErrorBody as toErrorBody,
  type ApiError as Err,
  type ApiErrorBody as ErrorBody,
  type ApiMethodSpec as MethodSpec,
  type ApiMethodTraits as Traits,
  type ApiReply,
} from 'app-mcp-bridge/contract';

export {
  API_CALL_TIMEOUT_MS,
  isApiCall,
  rpcCodeFor,
  type ApiCall,
  type ApiMethodUndo,
  type ApiReply,
  type JsonSchema,
} from 'app-mcp-bridge/contract';

/** Bumped only when an existing method changes incompatibly (new methods never bump it: 0021 B1). */
export const API_VERSION = 1;

/** Which process answers a method (the routing table, 0021 A1). */
export type ApiTarget = AppRole | 'main';

/**
 * What a method does beyond answering (0021 D / G; RENDER_RIFF_API_REFUSE refuses the ones it
 * names): the package's `live`, `file` (here: files other than project.json) and `external`, and
 * `writesProject`, which rewrites the project's settings file (project.json). A policy lists them
 * in this order.
 */
export const API_METHOD_EFFECTS = ['writesProject', ...API_BASE_METHOD_EFFECTS] as const;
export type ApiMethodEffect = (typeof API_METHOD_EFFECTS)[number];
export type ApiMethodTraits = Traits<ApiMethodEffect>;

/** One method of render-riff's catalogue. */
export type ApiMethodSpec = MethodSpec<ApiTarget, ApiMethodEffect>;

/** Stable error codes (decision 0021 B): the contract's plus render-riff's own. */
export const API_ERROR_CODES = [
  ...API_BASE_ERROR_CODES,
  'unknownCommand',
  'noEditor',
  'noOutput',
  'relaunching',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export type ApiErrorBody = ErrorBody<ApiErrorCode>;
export type ApiError = Err<ApiErrorCode>;

/** An Error that carries a stable code; handlers throw it, the dispatcher turns it into the reply. */
export const createApiError: (
  code: ApiErrorCode,
  message: string,
  data?: Record<string, unknown>,
) => ApiError = createError;

export const isApiError = (e: unknown): e is ApiError => isError(e, API_ERROR_CODES);

/** Any thrown value -> the error body sent back (`internal` for anything without a known code). */
export const toApiErrorBody = (e: unknown): ApiErrorBody =>
  toErrorBody(e, API_ERROR_CODES) as ApiErrorBody;

export const isApiReply = (v: unknown): v is ApiReply => isReply(v, API_ERROR_CODES);
