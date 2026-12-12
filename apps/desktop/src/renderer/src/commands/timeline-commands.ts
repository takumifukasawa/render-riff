/**
 * TL10 commands (decision 0028 §6 / §9): `timeline.play`, `timeline.pause`, `timeline.stop`,
 * `timeline.seek {tick | frame | seconds}` and `timeline.preview {on?}`: a director's transport
 * (TL17: optional `director {entity, component}`, default the main director) from the palette and
 * `commands.run`, independent of Play / Stop (`timeline.stop` =
 * pause + seek to tick 0; the editor's Play Stop stays `play.stop`). Registered at window level in
 * both windows; each reaches the engine service through its engine client (the editor over the
 * MessagePort, the output in-process). Results are the `timeline.state` after the call.
 */
import {
  TIMELINE_DIRECTOR_PARAM_SCHEMA,
  type ApiTimelineState,
} from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';
import { getEngineClient } from '../host/engine-client';
import type { EngineClient } from '../host/transport';
import {
  directorProblem,
  playTimeline,
  previewTimeline,
  seekProblem,
  seekTimeline,
  stopTimeline,
  type TimelineTransport,
} from '../api/timeline-transport';
import { registerCommands, type Command, type CommandRegistry } from './registry';

/** `send` answers false while the link to the output is down. */
function sent(ok: boolean): Promise<void> {
  if (ok) return Promise.resolve();
  return Promise.reject(createApiError('noOutput', 'the output window is not linked'));
}

/** The transport over an engine client. */
export function clientTransport(client: Pick<EngineClient, 'send' | 'request'>): TimelineTransport {
  return {
    state: (director) => client.request('timeline.state', director ? { director } : {}),
    transport: (playing, director) =>
      sent(
        client.send({
          type: 'timeline.transport',
          action: playing ? 'play' : 'pause',
          ...(director ? { director } : {}),
        }),
      ),
    setPreview: (on) => sent(client.send({ type: 'timeline.preview', on })),
    seek: (to) => client.request('timeline.seek', to),
  };
}

const SEEK_ARGS_SCHEMA = {
  type: 'object',
  properties: {
    tick: { type: 'number', minimum: 0 },
    frame: { type: 'number', minimum: 0 },
    seconds: { type: 'number', minimum: 0 },
    director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
  },
  additionalProperties: false,
} as const;

/** TL17: `{director?}` of play / pause / stop (no args: the main director). */
const DIRECTOR_ARGS = {
  schema: {
    type: 'object',
    properties: { director: TIMELINE_DIRECTOR_PARAM_SCHEMA },
    additionalProperties: false,
  },
  optional: true,
  check: (a: unknown) => {
    const d = (a as { director?: unknown } | null | undefined)?.director;
    return d === undefined ? null : directorProblem(d);
  },
} as const;

/** The five commands over `transport()` (resolved per run: the client may be replaced). */
export function timelineCommands(transport: () => TimelineTransport): Command[] {
  const run = (f: (t: TimelineTransport, args: unknown) => Promise<ApiTimelineState>) => {
    return (args?: unknown) => f(transport(), args);
  };
  return [
    {
      id: 'timeline.play',
      title: "Timeline: Play (a director's clock; default the main one)",
      run: run((t, a) => playTimeline(t, true, a)),
      args: DIRECTOR_ARGS,
    },
    {
      id: 'timeline.pause',
      title: "Timeline: Pause (a director's clock; default the main one)",
      run: run((t, a) => playTimeline(t, false, a)),
      args: DIRECTOR_ARGS,
    },
    {
      id: 'timeline.stop',
      title: 'Timeline: Stop (pause and back to the start; Play / Stop is play.stop)',
      run: run((t, a) => stopTimeline(t, a)),
      args: DIRECTOR_ARGS,
    },
    {
      id: 'timeline.seek',
      title: 'Timeline: Seek to a tick, frame or second',
      run: run((t, a) => seekTimeline(t, a)),
      args: { schema: SEEK_ARGS_SCHEMA, check: seekProblem },
    },
    {
      id: 'timeline.preview',
      title: 'Timeline: Edit Preview on / off (no argument toggles)',
      run: run((t, a) => previewTimeline(t, a)),
      args: {
        schema: {
          type: 'object',
          properties: { on: { type: 'boolean' }, director: TIMELINE_DIRECTOR_PARAM_SCHEMA },
          additionalProperties: false,
        },
        optional: true,
      },
    },
  ];
}

/** Both windows: the commands over this window's engine client. Returns the unregister function. */
export function registerTimelineCommands(reg: CommandRegistry): () => void {
  return registerCommands(
    reg,
    timelineCommands(() => clientTransport(getEngineClient())),
  );
}
