/**
 * The output window's timeline methods of the external API (TL10, decision 0028 §6 / §11):
 * `timeline.state` / `play` / `pause` / `stop` / `seek` / `preview` over the engine service's
 * directors (TL17: optional `director`, default the main one), `timeline.list` / `get` over the files of its last snapshot (TL07). The transport
 * rules are api/timeline-transport.ts (shared with the palette commands).
 */
import type {
  TimelineGetResult,
  TimelineListEntry,
  TimelineListResult,
} from '../../../../shared/api/methods-timeline';
import { createApiError } from '../../../../shared/api/protocol';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import type { EngineService } from '../../host/engine-service';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';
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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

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

export function timelineListEntry(e: TimelineFileEntry): TimelineListEntry {
  if (e.status === 'ok')
    return {
      name: e.name,
      status: 'ok',
      tickResolution: e.timeline.tickResolution,
      duration: e.timeline.duration,
      tracks: e.timeline.tracks.length,
    };
  if (e.status === 'bad') return { name: e.name, status: 'bad', problems: [...e.problems] };
  return { name: e.name, status: 'unreadable', problem: e.problem };
}

export function timelineList(f: EngineService['timeline']): TimelineListResult {
  const { snapshot, entries } = f.files();
  return {
    snapshot,
    timelines: [...entries].sort((a, b) => a.name.localeCompare(b.name)).map(timelineListEntry),
  };
}

export function timelineGet(f: EngineService['timeline'], params: unknown): TimelineGetResult {
  if (!isRecord(params) || typeof params['name'] !== 'string' || params['name'] === '')
    throw createApiError('invalid', 'expected {name}', { path: ['name'] });
  const name = params['name'];
  const { entries } = f.files();
  const e = entries.find((x) => x.name === name);
  if (!e) {
    const names = entries.map((x) => x.name).sort();
    throw createApiError(
      'invalid',
      `no timeline "${name}" (timelines/${name}.timeline.json); timeline.list shows ${names.length === 0 ? 'none' : names.join(', ')}`,
      { path: ['name'], names },
    );
  }
  if (e.status === 'ok') return { name: e.name, status: 'ok', timeline: e.timeline };
  if (e.status === 'bad') return { name: e.name, status: 'bad', problems: [...e.problems] };
  return { name: e.name, status: 'unreadable', problem: e.problem };
}

/** Registers the eight `timeline.*` handlers on the output's registry. Returns unregister. */
export function registerOutputTimelineHandlers(
  api: ApiHandlerRegistry,
  src: OutputTimelineSources,
): () => void {
  const t = () => inProcessTransport(feature(src));
  const offs = [
    registerApiHandler(api, 'timeline.state', (p) => timelineState(t(), p)),
    registerApiHandler(api, 'timeline.list', () => timelineList(feature(src))),
    registerApiHandler(api, 'timeline.get', (p) => timelineGet(feature(src), p)),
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
