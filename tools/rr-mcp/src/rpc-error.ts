/**
 * An app's refusal as the MCP side sees it: the stable code and the rest of `error.data`. Every
 * `McpConnection` rejects with these, whatever carries the call.
 */
export type RpcError = Error & { code: string; data: Record<string, unknown> };

export function createRpcError(code: string, message: string, data: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), { code, data }) as RpcError;
}

export function isRpcError(e: unknown): e is RpcError {
  // Node system errors also carry a string `code` (ENOENT, ECONNREFUSED): RPC errors carry `data`
  return (
    e instanceof Error &&
    typeof (e as { code?: unknown }).code === 'string' &&
    typeof (e as { data?: unknown }).data === 'object'
  );
}
