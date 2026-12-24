/**
 * render-riff's side of the external control API contract (F7, decision 0021 A / B; S1b): its
 * windows as method targets, its own error codes and its API version, over the reusable
 * contract.ts. The app's files import from here, the reusable ones from contract.ts.
 * Pure TS: no Node, no DOM.
 */
import type { AppRole } from '../app-windows';
import {
  API_BASE_ERROR_CODES,
  createApiError as createError,
  isApiError as isError,
  isApiReply as isReply,
  toApiErrorBody as toErrorBody,
  type ApiError as Err,
  type ApiErrorBody as ErrorBody,
  type ApiMethodSpec as MethodSpec,
  type ApiReply,
} from './contract';

export {
  API_CALL_TIMEOUT_MS,
  API_METHOD_EFFECTS,
  isApiCall,
  rpcCodeFor,
  type ApiCall,
  type ApiMethodEffect,
  type ApiMethodTraits,
  type ApiMethodUndo,
  type ApiReply,
  type JsonSchema,
} from './contract';

/** Bumped only when an existing method changes incompatibly (new methods never bump it: 0021 B1). */
export const API_VERSION = 1;

/** Which process answers a method (the routing table, 0021 A1). */
export type ApiTarget = AppRole | 'main';

/** One method of render-riff's catalogue. */
export type ApiMethodSpec = MethodSpec<ApiTarget>;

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
