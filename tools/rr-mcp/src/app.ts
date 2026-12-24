/**
 * render-riff's composition of the MCP side (S1b): the only file here that knows its catalogue,
 * notes and names. cli.ts runs it.
 */
import { RENDER_RIFF_API_IDENTITY } from '../../../apps/desktop/src/main/api/app-identity';
import { API_METHODS } from '../../../apps/desktop/src/shared/api/methods';
import type { McpApp } from './mcp-app';
import { toolName } from './tools';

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

/**
 * Decision 0031 D24: a `timeline-driven` refusal says which tool keys the field; 0032 D13: a
 * `data.command` (`timeline.keyField`, run with `commands.run`) is named first.
 */
export function timelineDrivenHint(data: Readonly<Record<string, unknown>>): string | null {
  const hint = data['hint'];
  if (data['refusal'] !== 'timeline-driven' || typeof hint !== 'string') return null;
  const command = typeof data['command'] === 'string' ? data['command'] : null;
  const first =
    command === null
      ? ''
      : `the ${toolName('commands.run')} tool (${JSON.stringify({ id: command, args: data['commandArgs'] ?? {} })}; add "value" / "frame" as needed), or with `;
  return `the timeline holds this field; key it with ${first}the ${toolName(hint)} tool (${hint}) on the timeline that drives it`;
}

export const RENDER_RIFF_MCP: McpApp = {
  serverName: RENDER_RIFF_API_IDENTITY.id,
  serverVersion: '0.0.0',
  displayName: RENDER_RIFF_API_IDENTITY.displayName,
  catalogue: API_METHODS,
  notTools: [RENDER_RIFF_API_IDENTITY.helloMethod],
  toolNotes: TOOL_NOTES,
  refusalHint: timelineDrivenHint,
  rereadMethod: 'scene.get',
};
