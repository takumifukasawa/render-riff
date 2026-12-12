/**
 * TL10 commands (decision 0028 §6 / §9): `timeline.play`, `timeline.pause`, `timeline.stop`,
 * `timeline.seek {tick | frame | seconds}` and `timeline.preview {on?}`: the main director's
 * transport from the palette and `commands.run`, independent of Play / Stop (`timeline.stop` =
 * pause + seek to tick 0; the editor's Play Stop stays `play.stop`). Registered at window level in
 * both windows; each reaches the engine service through its engine client (the editor over the
 * MessagePort, the output in-process). Results are the `timeline.state` after the call.
 */
import type { ApiTimelineState } from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';
import { getEngineClient } from '../host/engine-client';
import type { EngineClient } from '../host/transport';
import {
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
    state: () => client.request('timeline.state', {}),
    transport: (playing) =>
      sent(client.send({ type: 'timeline.transport', action: playing ? 'play' : 'pause' })),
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
  },
  additionalProperties: false,
} as const;

/** The five commands over `transport()` (resolved per run: the client may be replaced). */
export function timelineCommands(transport: () => TimelineTransport): Command[] {
  const run = (f: (t: TimelineTransport, args: unknown) => Promise<ApiTimelineState>) => {
    return (args?: unknown) => f(transport(), args);
  };
  return [
    {
      id: 'timeline.play',
      title: "Timeline: Play (the main director's clock)",
      run: run((t) => playTimeline(t, true)),
    },
    {
      id: 'timeline.pause',
      title: "Timeline: Pause (the main director's clock)",
      run: run((t) => playTimeline(t, false)),
    },
    {
      id: 'timeline.stop',
      title: 'Timeline: Stop (pause and back to the start; Play / Stop is play.stop)',
      run: run((t) => stopTimeline(t)),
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
          properties: { on: { type: 'boolean' } },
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
