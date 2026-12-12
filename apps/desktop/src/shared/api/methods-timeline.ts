/**
 * The timeline methods of the external API (TL10, decision 0028 §6 / §9 / §11): the main
 * director's transport and the project's timeline files. Answered by the output window (the engine
 * service owns the clock and the files' last snapshot). The palette commands `timeline.play` /
 * `pause` / `stop` / `seek` / `preview` do the same through `commands.run`.
 *
 * `timeline.seek` and every transport call answer `TimelineState`; its `seq` is the scene seq of
 * the frame that evaluated the call, usable as `afterSeq` of `scene.get` / `capture`. Pure TS.
 */
import type { ApiMethodSpec } from './protocol';

/** `timeline.state` (the same shape as the engine protocol's). */
export type ApiTimelineState = {
  /** The main director (null: none in the scene). */
  director: { entity: string; component: string; timeline: string } | null;
  /** The playhead (ticks). */
  tick: number;
  /** Display frames (unrounded). */
  frame: number;
  seconds: number;
  playing: boolean;
  /** Edit Preview is on (it shows only in Edit). */
  previewing: boolean;
  /** Scene seq of the last frame that evaluated (null: none yet). */
  seq: number | null;
};

/** One of `tick` / `frame` / `seconds` (exactly one, a finite number >= 0). */
export type TimelineSeekParams = { tick?: number; frame?: number; seconds?: number };

export type TimelinePreviewParams = { on?: boolean };

/** One row of `timeline.list`. */
export type TimelineListEntry =
  | {
      name: string;
      status: 'ok';
      tickResolution: number;
      duration: number;
      tracks: number;
    }
  | { name: string; status: 'bad'; problems: string[] }
  | { name: string; status: 'unreadable'; problem: string };

export type TimelineListResult = {
  /** Snapshot seq of main's scan (0: the files are not known yet). */
  snapshot: number;
  timelines: TimelineListEntry[];
};

/** `timeline.get`: the entry's file (`timeline` is the asset, JSON as on disk). */
export type TimelineGetResult =
  | { name: string; status: 'ok'; timeline: unknown }
  | { name: string; status: 'bad'; problems: string[] }
  | { name: string; status: 'unreadable'; problem: string };

const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false } as const;

const STATE_SCHEMA = {
  type: 'object',
  required: ['director', 'tick', 'frame', 'seconds', 'playing', 'previewing', 'seq'],
  properties: {
    director: {
      type: ['object', 'null'],
      properties: {
        entity: { type: 'string' },
        component: { type: 'string' },
        timeline: { type: 'string' },
      },
    },
    tick: { type: 'number' },
    frame: { type: 'number' },
    seconds: { type: 'number' },
    playing: { type: 'boolean' },
    previewing: { type: 'boolean' },
    seq: { type: ['integer', 'null'] },
  },
} as const;

export const TIMELINE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'timeline.state',
    target: 'output',
    summary:
      'The main director now: {director {entity, component, timeline} | null, tick, frame, seconds, playing, previewing, seq}. seq = the scene seq of the last frame that evaluated it (afterSeq of scene.get / capture).',
    params: NO_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.list',
    target: 'output',
    summary:
      'The project timelines/<name>.timeline.json files: name, status (ok / bad / unreadable) and for ok the tickResolution, duration (ticks) and track count.',
    params: NO_PARAMS,
    result: {
      type: 'object',
      required: ['snapshot', 'timelines'],
      properties: {
        snapshot: { type: 'integer' },
        timelines: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'status'],
            properties: {
              name: { type: 'string' },
              status: { enum: ['ok', 'bad', 'unreadable'] },
              tickResolution: { type: 'integer' },
              duration: { type: 'number' },
              tracks: { type: 'integer' },
              problems: { type: 'array', items: { type: 'string' } },
              problem: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'timeline.get',
    target: 'output',
    summary:
      'One timeline file by name (as timeline.list shows it): the validated asset for status ok, the problems for bad / unreadable. An unknown name is invalid.',
    params: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string', minLength: 1 } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'status'],
      properties: {
        name: { type: 'string' },
        status: { enum: ['ok', 'bad', 'unreadable'] },
        timeline: { type: 'object' },
        problems: { type: 'array', items: { type: 'string' } },
        problem: { type: 'string' },
      },
    },
  },
  {
    name: 'timeline.seek',
    target: 'output',
    summary:
      'Move the main director to one of tick / frame / seconds (exactly one, >= 0; in Edit the playhead moves even without Preview). Answers timeline.state after the frame that evaluated it: wait scene.get / capture on its seq. Refused with disabled while the scene has no director.',
    params: {
      type: 'object',
      properties: {
        tick: { type: 'number', minimum: 0 },
        frame: { type: 'number', minimum: 0 },
        seconds: { type: 'number', minimum: 0 },
      },
      minProperties: 1,
      maxProperties: 1,
      additionalProperties: false,
    },
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.play',
    target: 'output',
    summary:
      "Start the main director's clock (independent of the editor's Play / Stop). Answers timeline.state. Refused with disabled while the scene has no director.",
    params: NO_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.pause',
    target: 'output',
    summary:
      "Pause the main director's clock (evaluation continues at the playhead). Answers timeline.state. Refused with disabled while the scene has no director.",
    params: NO_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.stop',
    target: 'output',
    summary:
      "Transport stop of the timeline: pause and seek to tick 0 (not the editor's Play Stop: Play / Stop is play.stop). Answers timeline.state after the frame that evaluated it.",
    params: NO_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.preview',
    target: 'output',
    summary:
      'Edit Preview on / off (omit on to toggle): Edit shows the timeline values instead of the authored scene. Answers timeline.state.',
    params: {
      type: 'object',
      properties: { on: { type: 'boolean' } },
      additionalProperties: false,
    },
    result: STATE_SCHEMA,
  },
];
