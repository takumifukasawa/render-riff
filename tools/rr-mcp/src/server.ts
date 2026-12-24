/** The MCP server: tools from the catalogue / the app's hello, calls forwarded to the app. */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { McpApp, McpConnection } from './mcp-app';
import { isRpcError } from './rpc-error';
import { buildTools, findTool, formatError, formatResult, listedTool, type ToolDef } from './tools';

/** The live app's method list; the known catalogue when no app is up (so the tools stay listed). */
async function currentTools(app: McpApp, conn: McpConnection): Promise<ToolDef[]> {
  let methods: readonly { name: string }[];
  try {
    methods = (await conn.hello()).methods;
  } catch {
    methods = app.catalogue;
  }
  return buildTools(
    app,
    methods.map((m) => m.name),
  );
}

/** The server without a transport (`serveMcp` connects it to stdio). */
export function createMcpServer(app: McpApp, conn: McpConnection): Server {
  const server = new Server(
    { name: app.serverName, version: app.serverVersion },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await currentTools(app, conn)).map(listedTool),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = findTool(await currentTools(app, conn), req.params.name);
    if (tool === null)
      return {
        isError: true,
        content: [
          { type: 'text' as const, text: `error unknownMethod: no tool ${req.params.name}` },
        ],
      };
    try {
      const result = await conn.call(tool.method, req.params.arguments ?? {});
      return { content: formatResult(tool.resultKind, result) };
    } catch (e) {
      const text = isRpcError(e)
        ? formatError(e.code, e.message, e.data, app.refusalHint)
        : formatError('internal', (e as Error).message, {});
      return { isError: true, content: [{ type: 'text' as const, text }] };
    }
  });
  return server;
}

/** Serve MCP over stdio until stdin closes. */
export async function serveMcp(app: McpApp, conn: McpConnection): Promise<void> {
  const transport = new StdioServerTransport();
  transport.onclose = () => conn.close();
  await createMcpServer(app, conn).connect(transport);
}
