/**
 * MCP tools generated from the method catalogue (decision 0021 E1): one tool per method of
 * `rr.hello`'s list (so a method added in the app appears without editing the bridge). The
 * catalogue in the repo supplies the schema and summary when it knows the method; an unknown
 * (newer) method gets a pass-through tool. Tool names replace `.` with `_` (the model APIs'
 * tool-name charset has no dot): `scene.apply` -> `scene_apply`.
 */
import { readFileSync } from 'node:fs';
import { API_METHODS } from '../../../apps/desktop/src/shared/api/methods';
import type { ApiMethodTraits } from '../../../apps/desktop/src/shared/api/protocol';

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
};

export type ToolContent =
  { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** `rr.hello` is the bridge's own handshake, not a tool. */
const NOT_TOOLS = new Set(['rr.hello']);

/**
 * Notes appended to a method's catalogue summary for API / MCP users (decision 0036): the
 * catalogue lives under apps/, so this bridge adds what only tool users need to know.
 */
const TOOL_NOTES: Readonly<Record<string, string>> = {
  'timeline.apply':
    ' A property track with no clips ({kind: "property", binding, clips: []}) is valid: it is an entity bound with nothing animated yet (an empty row in the panel, no key targets); insert it to add an entity to the timeline (decision 0036).',
  'commands.run':
    ' timeline.addTrack and timeline.addTrackToRow only open the Timeline panel pickers (panel-only, no result); add tracks over the API with timeline.apply.' +
    ' Markers (decision 0037 §8): timeline.addEventTrack {binding, name?}, timeline.addMarker {track, tick, event?, arg?, name?}, timeline.copyMarkers {track, markers: [ids]} / timeline.pasteMarkers {track, tick}: one undo step each; a refusal answers {ok: false, reason, message}. timeline.editMarker opens the panel popover (panel-only).',
};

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

export function buildTools(
  methods: readonly string[],
  catalogue: readonly {
    name: string;
    summary: string;
    traits: ApiMethodTraits;
    params: { readonly [key: string]: unknown };
  }[] = API_METHODS,
): ToolDef[] {
  const known = new Map(catalogue.map((m) => [m.name, m]));
  return methods
    .filter((m) => !NOT_TOOLS.has(m))
    .map((method) => {
      const spec = known.get(method);
      const schema = spec?.params ?? { type: 'object', additionalProperties: true };
      return {
        name: toolName(method),
        method,
        description: spec
          ? `${method}: ${spec.summary}${TOOL_NOTES[method] ?? ''}`
          : `${method} (Render Riff API method)`,
        inputSchema: { ...schema, type: 'object' as const },
        ...(spec ? { annotations: annotationsOf(spec.traits) } : {}),
      };
    });
}

/** A tool as `tools/list` returns it (`method` is the bridge's own). */
export const listedTool = (t: ToolDef): Omit<ToolDef, 'method'> => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  ...(t.annotations ? { annotations: t.annotations } : {}),
});

/** The method behind a tool name (null when it is not one of `tools`). */
export function methodOfTool(tools: readonly ToolDef[], name: string): string | null {
  return tools.find((t) => t.name === name)?.method ?? null;
}

/**
 * The MCP content of a successful call. `capture` returns the PNG as an image (read from the path
 * main wrote) plus the JSON text with the path; a base64 `png` (inline) is not repeated in text.
 */
export function formatResult(
  method: string,
  result: unknown,
  readFile: (path: string) => Buffer = readFileSync,
): ToolContent[] {
  if (method === 'capture' && typeof result === 'object' && result !== null) {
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
 * The MCP text of a refused call: the code first, the data as JSON. Decision 0031 D24: a refusal
 * that names another method (`data.hint`, e.g. `timeline.apply` for a `timeline-driven` field)
 * ends with a line saying which tool to use instead; 0032 D13: a `data.command`
 * (`timeline.keyField`, run with `commands.run`) is named first.
 */
export function formatError(code: string, message: string, data: Record<string, unknown>): string {
  const extra = Object.keys(data).length > 0 ? `\n${JSON.stringify(data)}` : '';
  const hint = typeof data['hint'] === 'string' ? data['hint'] : null;
  const command = typeof data['command'] === 'string' ? data['command'] : null;
  const first =
    command === null
      ? ''
      : `the ${toolName('commands.run')} tool (${JSON.stringify({ id: command, args: data['commandArgs'] ?? {} })}; add "value" / "frame" as needed), or with `;
  const use =
    hint === null
      ? ''
      : data['refusal'] === 'timeline-driven'
        ? `\nhint: the timeline holds this field; key it with ${first}the ${toolName(hint)} tool (${hint}) on the timeline that drives it`
        : `\nhint: use the ${toolName(hint)} tool (${hint})`;
  return `error ${code}: ${message}${extra}${use}`;
}
