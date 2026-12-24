/**
 * The output window's timeline methods of the external API (TL10, decision 0028 §6 / §11):
 * `timeline.state` / `play` / `pause` / `stop` / `seek` / `preview` over the engine service's
 * directors (TL17: optional `director`, default the main one). TB3: `timeline.list` / `get` moved
 * to the editor (api/editor/timeline.ts). The transport rules are api/timeline-transport.ts
 * (shared with the palette commands).
 */
import { createApiError } from '../../../../shared/api/protocol';
import type { EngineService } from '../../host/engine-service';
import type { RemoteTimelineOp } from '../../remote/exec';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';
import {
  playTimeline,
  previewTimeline,
  seekTimeline,
  stopTimeline,
  timelineState,
  type TimelineTransport,
} from '../timeline-transport';

/** What the handlers read: the engine service's timeline feature (null: the service is not up). */
export type OutputTimelineSources = () => EngineService['timeline'] | null;

function feature(src: OutputTimelineSources): EngineService['timeline'] {
  const f = src();
  if (!f) throw createApiError('noOutput', 'the output has no engine service yet');
  return f;
}

/** The in-process transport over the service's feature. */
export function inProcessTransport(f: EngineService['timeline']): TimelineTransport {
  return {
    state: (director) => Promise.resolve(f.state(director)),
    // TL13: answer after the frame that evaluated the change (its seq is the state's `seq`)
    transport: (playing, director) => {
      f.setTransport(playing, director);
      return f.whenEvaluated();
    },
    setPreview: (on) => {
      f.setPreview(on);
      return f.whenEvaluated();
    },
    seek: (to) => f.seek(to),
  };
}

/**
 * Registers the six transport `timeline.*` handlers on the output's registry (TB3: `list` / `get`
 * answer from the editor, api/editor/timeline.ts). Returns unregister.
 */
export function registerOutputTimelineHandlers(
  api: ApiHandlerRegistry,
  src: OutputTimelineSources,
): () => void {
  const t = () => inProcessTransport(feature(src));
  const offs = [
    registerApiHandler(api, 'timeline.state', (p) => timelineState(t(), p)),
    registerApiHandler(api, 'timeline.seek', (p) => seekTimeline(t(), p)),
    registerApiHandler(api, 'timeline.play', (p) => playTimeline(t(), true, p)),
    registerApiHandler(api, 'timeline.pause', (p) => playTimeline(t(), false, p)),
    registerApiHandler(api, 'timeline.stop', (p) => stopTimeline(t(), p)),
    registerApiHandler(api, 'timeline.preview', (p) => previewTimeline(t(), p)),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/**
 * F5-3b: the iPhone remote's timeline buttons on the main director, with the API's rules (no
 * director = nothing runs). `rewind` = seek to tick 0 (the clock keeps playing or not); `stop` =
 * pause + tick 0. A failure is a Console line (`warn`), never a throw.
 */
export async function runRemoteTimelineOp(
  f: EngineService['timeline'],
  op: RemoteTimelineOp,
  warn: (line: string) => void,
): Promise<void> {
  const t = inProcessTransport(f);
  try {
    if (op === 'play' || op === 'pause') await playTimeline(t, op === 'play');
    else if (op === 'stop') await stopTimeline(t);
    else await seekTimeline(t, { tick: 0 });
  } catch (e) {
    warn(`[remote] timeline.${op}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
