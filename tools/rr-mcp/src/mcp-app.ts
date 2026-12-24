/**
 * What the MCP side needs from an app (S1b): plain data, and a connection it can call. How the
 * connection reaches the app (a local socket: bridge.ts; HTTP; in-process) is not its business.
 */
import type { ApiHello, ApiMethodSpec } from '../../../apps/desktop/src/shared/api/contract';

/** What the MCP side reads of a method (its route is the app's business). */
export type McpMethod = Pick<
  ApiMethodSpec,
  'name' | 'summary' | 'traits' | 'params' | 'resultKind'
>;

export type McpApp = {
  /** The MCP server's name. */
  readonly serverName: string;
  readonly serverVersion: string;
  /** The app's name in texts. */
  readonly displayName: string;
  /** The methods this build knows (a newer app may list more). */
  readonly catalogue: readonly McpMethod[];
  /** Methods that are not tools, such as the connection's hello. */
  readonly notTools?: readonly string[];
  /** Notes for tool users, appended to a method's summary. */
  readonly toolNotes?: Readonly<Record<string, string>>;
  /** The app's own closing line for a refusal, by its data; null = the general one. */
  readonly refusalHint?: (data: Readonly<Record<string, unknown>>) => string | null;
  /** A method that reads the state again, named when a write may or may not have run. */
  readonly rereadMethod?: string;
};

/** Rejects with `createRpcError` errors (rpc-error.ts) for the app's refusals. */
export type McpConnection = {
  /** The app's method list; rejects when no app answers. */
  hello(): Promise<ApiHello>;
  call(method: string, params?: unknown): Promise<unknown>;
  close(): void;
};
