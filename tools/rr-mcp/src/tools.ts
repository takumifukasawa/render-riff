/**
 * MCP tools generated from the method catalogue (decision 0021 E1): one tool per method of
 * the hello's list (so a method added in the app appears without editing the bridge). The
 * catalogue this build knows supplies the schema and summary when it knows the method; an unknown
 * (newer) method gets a pass-through tool. Tool names replace `.` with `_` (the model APIs'
 * tool-name charset has no dot): `scene.apply` -> `scene_apply`.
 */
import { readFileSync } from 'node:fs';
import type { ApiMethodSpec, ApiMethodTraits } from '../../../apps/desktop/src/shared/api/contract';
import type { McpApp } from './mcp-app';

/** The MCP tool annotations the bridge fills in (hints for the client, S1a). */
export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
};

export type ToolDef = {
  name: string;
  method: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  /** Absent for a method the catalogue does not know. */
  annotations?: ToolAnnotations;
  /** What the result is, when the catalogue says so (not listed to clients). */
  resultKind?: ApiMethodSpec['resultKind'];
};

export type ToolContent =
  { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export const toolName = (method: string): string => method.replace(/\./g, '_');

/**
 * A method's traits as MCP hints. All three are always given: a missing `destructiveHint` or
 * `openWorldHint` means true to an MCP client.
 */
export const annotationsOf = (t: ApiMethodTraits): ToolAnnotations => ({
  readOnlyHint: t.access === 'read',
  destructiveHint: t.access === 'write' && t.undo === 'none',
  openWorldHint: t.effects?.includes('external') === true,
});

/** One tool per method of the list (the app's `notTools` left out). */
export function buildTools(
  app: Pick<McpApp, 'displayName' | 'catalogue' | 'notTools' | 'toolNotes'>,
  methods: readonly string[],
): ToolDef[] {
  const known = new Map(app.catalogue.map((m) => [m.name, m]));
  return methods
    .filter((m) => !app.notTools?.includes(m))
    .map((method) => {
      const spec = known.get(method);
      const schema = spec?.params ?? { type: 'object', additionalProperties: true };
      return {
        name: toolName(method),
        method,
        description: spec
          ? `${method}: ${spec.summary}${app.toolNotes?.[method] ?? ''}`
          : `${method} (${app.displayName} API method)`,
        inputSchema: { ...schema, type: 'object' as const },
        ...(spec ? { annotations: annotationsOf(spec.traits) } : {}),
        ...(spec?.resultKind ? { resultKind: spec.resultKind } : {}),
      };
    });
}

/** A tool as `tools/list` returns it (`method` and `resultKind` are the bridge's own). */
export const listedTool = (t: ToolDef): Omit<ToolDef, 'method' | 'resultKind'> => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  ...(t.annotations ? { annotations: t.annotations } : {}),
});

/** The tool of that name (null when it is not one of `tools`). */
export const findTool = (tools: readonly ToolDef[], name: string): ToolDef | null =>
  tools.find((t) => t.name === name) ?? null;

/** The method behind a tool name (null when it is not one of `tools`). */
export const methodOfTool = (tools: readonly ToolDef[], name: string): string | null =>
  findTool(tools, name)?.method ?? null;

/**
 * The MCP content of a successful call. A method that declares `resultKind: 'image'` returns the
 * PNG as an image (read from the `path` the app wrote) plus the JSON text with the path; a base64
 * `png` (inline) is not repeated in text.
 */
export function formatResult(
  resultKind: ApiMethodSpec['resultKind'],
  result: unknown,
  readFile: (path: string) => Buffer = readFileSync,
): ToolContent[] {
  if (resultKind === 'image' && typeof result === 'object' && result !== null) {
    const { png, ...rest } = result as { path?: unknown; png?: unknown };
    const out: ToolContent[] = [];
    let data: string | null = typeof png === 'string' ? png : null;
    if (data === null && typeof rest.path === 'string') {
      try {
        data = readFile(rest.path).toString('base64');
      } catch {
        data = null;
      }
    }
    if (data !== null) out.push({ type: 'image', data, mimeType: 'image/png' });
    out.push({ type: 'text', text: JSON.stringify(rest, null, 2) });
    return out;
  }
  return [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }];
}

/**
 * The MCP text of a refused call: the code first, the data as JSON. A refusal that names another
 * method (`data.hint`) ends with a line saying which tool to use instead; the app may word that
 * line itself (`refusalHint`).
 */
export function formatError(
  code: string,
  message: string,
  data: Record<string, unknown>,
  refusalHint?: McpApp['refusalHint'],
): string {
  const extra = Object.keys(data).length > 0 ? `\n${JSON.stringify(data)}` : '';
  const method = typeof data['hint'] === 'string' ? data['hint'] : null;
  const hint =
    refusalHint?.(data) ??
    (method === null ? null : `use the ${toolName(method)} tool (${method})`);
  return `error ${code}: ${message}${extra}${hint === null ? '' : `\nhint: ${hint}`}`;
}
