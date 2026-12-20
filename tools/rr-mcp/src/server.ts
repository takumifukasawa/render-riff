/** The MCP stdio server: tools from the catalogue / `rr.hello`, calls forwarded to the app. */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { API_METHODS } from '../../../apps/desktop/src/shared/api/methods';
import { bridgeCall, bridgeHello, closeBridge, type Bridge } from './bridge';
import { isRpcError } from './client';
import { buildTools, formatError, formatResult, methodOfTool, type ToolDef } from './tools';

/** The live app's method list; the repo catalogue when no app is up (so the tools stay listed). */
async function currentTools(b: Bridge): Promise<ToolDef[]> {
  try {
    const hello = await bridgeHello(b);
    return buildTools(hello.methods.map((m) => m.name));
  } catch {
    return buildTools(API_METHODS.map((m) => m.name));
  }
}

export async function serveMcp(b: Bridge): Promise<void> {
  const server = new Server(
    { name: 'render-riff', version: '0.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await currentTools(b)).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const method = methodOfTool(await currentTools(b), req.params.name);
    if (method === null)
      return {
        isError: true,
        content: [
          { type: 'text' as const, text: `error unknownMethod: no tool ${req.params.name}` },
        ],
      };
    try {
      const result = await bridgeCall(b, method, req.params.arguments ?? {});
      return { content: formatResult(method, result) };
    } catch (e) {
      const text = isRpcError(e)
        ? formatError(e.code, e.message, e.data)
        : formatError('internal', (e as Error).message, {});
      return { isError: true, content: [{ type: 'text' as const, text }] };
    }
  });
  const transport = new StdioServerTransport();
  transport.onclose = () => closeBridge(b);
  await server.connect(transport);
}
