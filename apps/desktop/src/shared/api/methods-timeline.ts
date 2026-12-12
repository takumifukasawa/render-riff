/**
 * The timeline methods of the external API (TL10, decision 0028 §6 / §9 / §11): the directors'
 * transport and the project's timeline files. TL17: every transport method and `timeline.state`
 * take an optional `director` ({entity, component}, the shape of `timeline.state.director`;
 * default: the main director = the first enabled one in scene order; unknown = `invalid`). The
 * transport is answered by the output window (the engine service owns the clocks); TB3 (decision
 * 0029 §3): `timeline.list` / `get` by the editor window (it owns the timeline documents and is the
 * output's only source of them). The palette commands `timeline.play` /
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

/**
 * TL17: a director (a `timelineDirector` component). `timeline` is accepted and ignored, so a
 * `timeline.state.director` can be passed back as it is.
 */
export type TimelineDirectorParam = { entity: string; component: string; timeline?: string };

/** One of `tick` / `frame` / `seconds` (exactly one, a finite number >= 0), on `director`. */
export type TimelineSeekParams = {
  tick?: number;
  frame?: number;
  seconds?: number;
  director?: TimelineDirectorParam;
};

export type TimelinePreviewParams = { on?: boolean; director?: TimelineDirectorParam };

/** `timeline.state` / `play` / `pause` / `stop`. */
export type TimelineDirectorParams = { director?: TimelineDirectorParam };

/** One row of `timeline.list`. */
export type TimelineListEntry =
  | {
      name: string;
      status: 'ok';
      tickResolution: number;
      duration: number;
      tracks: number;
      /** TB3: the editor's document differs from the file (edits not saved yet). */
      unsaved: boolean;
    }
  | { name: string; status: 'bad'; problems: string[] }
  | { name: string; status: 'unreadable'; problem: string };

export type TimelineListResult = {
  /** The newest snapshot of main's scan the editor applied (0: the files are not known yet). */
  snapshot: number;
  timelines: TimelineListEntry[];
};

/** `timeline.get`: the entry's file (`timeline` is the asset, JSON as on disk). */
export type TimelineGetResult =
  | { name: string; status: 'ok'; timeline: unknown; unsaved?: boolean }
  | { name: string; status: 'bad'; problems: string[] }
  | { name: string; status: 'unreadable'; problem: string };

const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false } as const;

/** TL17: the `director` param (the shape of `timeline.state.director`; `timeline` is ignored). */
export const TIMELINE_DIRECTOR_PARAM_SCHEMA = {
  type: 'object',
  required: ['entity', 'component'],
  properties: {
    entity: { type: 'string', minLength: 1 },
    component: { type: 'string', minLength: 1 },
    timeline: { type: 'string' },
  },
  additionalProperties: false,
} as const;

const DIRECTOR_PARAMS = {
  type: 'object',
  properties: { director: TIMELINE_DIRECTOR_PARAM_SCHEMA },
  additionalProperties: false,
} as const;

const DIRECTOR_NOTE =
  ' Optional director {entity, component} (as timeline.state.director; default the main director = the first enabled in scene order; unknown is invalid).';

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
      'A director now (several directors each have their own clock and stack in scene order, the later on top): {director {entity, component, timeline} | null, tick, frame, seconds, playing, previewing, seq}. seq = the scene seq of the last frame that evaluated it (afterSeq of scene.get / capture).' +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.list',
    target: 'editor',
    summary:
      "The project timelines/<name>.timeline.json files as the editor holds them: name, status (ok / bad / unreadable) and for ok the tickResolution, duration (ticks), track count and unsaved (the editor's document differs from the file).",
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
              unsaved: { type: 'boolean' },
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
    target: 'editor',
    summary:
      "One timeline by name (as timeline.list shows it): the editor's document for status ok (with unsaved edits; also while the file on disk became bad), the problems for bad / unreadable. An unknown name is invalid.",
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
        unsaved: { type: 'boolean' },
        problems: { type: 'array', items: { type: 'string' } },
        problem: { type: 'string' },
      },
    },
  },
  {
    name: 'timeline.seek',
    target: 'output',
    summary:
      'Move a director to one of tick / frame / seconds (exactly one, >= 0; in Edit the playhead moves even without Preview). Answers timeline.state after the frame that evaluated it: wait scene.get / capture on its seq. Refused with disabled while the scene has no director.' +
      DIRECTOR_NOTE,
    params: {
      type: 'object',
      properties: {
        tick: { type: 'number', minimum: 0 },
        frame: { type: 'number', minimum: 0 },
        seconds: { type: 'number', minimum: 0 },
        director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
      },
      // Exactly one of tick / frame / seconds (the optional director is free).
      oneOf: [{ required: ['tick'] }, { required: ['frame'] }, { required: ['seconds'] }],
      additionalProperties: false,
    },
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.play',
    target: 'output',
    summary:
      "Start a director's clock (independent of the editor's Play / Stop). Answers timeline.state. Refused with disabled while the scene has no director." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.pause',
    target: 'output',
    summary:
      "Pause a director's clock (evaluation continues at the playhead). Answers timeline.state. Refused with disabled while the scene has no director." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.stop',
    target: 'output',
    summary:
      "Transport stop of a director: pause and seek to tick 0 (not the editor's Play Stop: Play / Stop is play.stop). Answers timeline.state after the frame that evaluated it." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.preview',
    target: 'output',
    summary:
      'Edit Preview on / off (omit on to toggle): Edit shows the timeline values instead of the authored scene. Preview always applies to every director; director only selects whose timeline.state is answered (unknown: invalid).' +
      DIRECTOR_NOTE,
    params: {
      type: 'object',
      properties: { on: { type: 'boolean' }, director: TIMELINE_DIRECTOR_PARAM_SCHEMA },
      additionalProperties: false,
    },
    result: STATE_SCHEMA,
  },
];
