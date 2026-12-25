/**
 * The timeline methods of the external API (TL10, decision 0028 §6 / §9 / §11): the directors'
 * transport and the project's timeline files. TL17: every transport method and `timeline.state`
 * take an optional `director` ({entity, component}, the shape of `timeline.state.director`;
 * default: the main director = the first enabled one in scene order; unknown = `invalid`). The
 * transport is answered by the output window (the engine service owns the clocks); TB3 (decision
 * 0029 §3): `timeline.list` / `get` by the editor window (it owns the timeline documents and is the
 * output's only source of them). TB5 (0029 §4): `timeline.apply` / `timeline.create` on the editor
 * (the editor owns the documents, undo and the files). The palette commands `timeline.play` /
 * `pause` / `stop` / `seek` / `preview` do the same through `commands.run`.
 *
 * `timeline.seek` and every transport call answer `TimelineState`; its `seq` is the scene seq of
 * the frame that evaluated the call, usable as `afterSeq` of `scene.get` / `capture`. Pure TS.
 */
import { OP_COUNT } from './doc-schemas';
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
  /**
   * CA4 (0037 §3.14): what drives the clock: `audio` (the timeline's audio on the output's audio
   * context) or `accumulated` (host time).
   */
  clock?: 'audio' | 'accumulated';
  /** CA4 (0037 §3.9): the timeline audio's state; `reason` for `silent` / `fallback`. */
  audio?: {
    state: 'none' | 'loading' | 'ready' | 'silent' | 'fallback';
    reason?: string;
    muted?: boolean;
  };
  /** CA4: wall clock (ms) of the director's last evaluation (ahead by the audio hold; 0: never). */
  evalAt?: number;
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
  /**
   * CA4 (0037 §3.8): a scrub step (`true` per step while dragging, `false` on release). While
   * scrubbing the director holds: paused, no audio, no events; the release resumes the playing
   * state from before, armed at the release tick. Absent: a one-shot seek.
   */
  scrub?: boolean;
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
  /**
   * The editor's rev of the timelines (0029 §3): grows with every change of the documents, the
   * files or their saved state, editor / API edits included (0: the files are not known yet).
   */
  snapshot: number;
  timelines: TimelineListEntry[];
};

/** `timeline.get`: the entry's file (`timeline` is the asset, JSON as on disk). */
export type TimelineGetResult =
  | { name: string; status: 'ok'; timeline: unknown; unsaved?: boolean }
  | { name: string; status: 'bad'; problems: string[] }
  | { name: string; status: 'unreadable'; problem: string };

/** One generic document op (packages/timeline doc-ops: set / insert / remove with id paths). */
export type TimelineApiOp =
  | { op: 'set'; path: (string | number)[]; value: unknown }
  | { op: 'insert'; path: (string | number)[]; index?: number; value: unknown }
  | { op: 'remove'; path: (string | number)[] };

export type TimelineApplyParams = { name: string; ops: TimelineApiOp[]; label?: string };

/** `timeline.apply` answer: `seq` is the scene seq (afterSeq of scene.get / capture); `opCount` = ops that changed something. */
export type TimelineApplyResult = { seq: number; opCount: number };

export type TimelineCreateParams = {
  name: string;
  /** Display frames (default 600). */
  duration?: number;
  displayRate?: { num: number; den: number };
};

export type TimelineCreateResult = { seq: number; name: string };

/** Limits of one `timeline.apply` (shape check; decision 0029 §4). */
export const TIMELINE_APPLY_MAX_OPS = 5000;
export const TIMELINE_APPLY_MAX_BYTES = 8 * 1024 * 1024;
/** `timeline.apply`'s `label` (the undo step name), in characters. */
export const TIMELINE_APPLY_MAX_LABEL = 200;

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
    clock: { enum: ['audio', 'accumulated'] },
    audio: {
      type: 'object',
      properties: {
        state: { enum: ['none', 'loading', 'ready', 'silent', 'fallback'] },
        reason: { type: 'string' },
        muted: { type: 'boolean' },
      },
    },
    evalAt: { type: 'number' },
  },
} as const;

export const TIMELINE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'timeline.state',
    target: 'output',
    traits: { access: 'read' },
    summary:
      "A director now (several directors each have their own clock and stack in scene order, the later on top): {director {entity, component, timeline} | null, tick, frame, seconds, playing, previewing, seq, clock, audio, evalAt}. seq = the scene seq of the last frame that evaluated it (afterSeq of scene.get / capture). clock: audio = a timeline with audio runs on the output's audio context (the picture follows the heard sound; after Play / resume / seek it holds the start tick for the output latency, about 10-250 ms, and evalAt = the wall time (ms) of the evaluation lies ahead by that hold), accumulated = host time. audio.state: none | loading (Play waits up to 2 s at the start tick) | ready | silent (background mode: nothing sounds) | fallback (cannot sound: reason; the clock runs on host time from the current tick); muted = the editor muted it." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.list',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      "The project timelines/<name>.timeline.json files as the editor holds them: name, status (ok / bad / unreadable) and for ok the tickResolution, duration (ticks), track count and unsaved (the editor's document differs from the file). snapshot is the editor's rev: it grows with every change (edits included), so a changed snapshot means re-read.",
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
    traits: { access: 'read' },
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
    name: 'timeline.apply',
    target: 'editor',
    // one history per timeline file (command timeline.undo), not the scene's
    traits: { access: 'write', undo: 'own', effects: ['live'] },
    summary:
      "Edit a project timeline (timelines/<name>.timeline.json) with generic ops as ONE undo step: set {path, value} / insert {path, index?, value} / remove {path}. A path starts at the file root (timeline.get shows it); a string segment addresses an array item by its id (tracks, clips, keys...), a number by index. The whole result is validated; nothing applies when an op does not apply or the result is invalid (invalid + data.path: ['ops', i] for an op, ['ops'] + data.problems [{path, message}] for validation). busy while a drag is open on that file. Replacing the root (path []) is refused. Param tracks on panic.mode / play.standalone change the live output (decision 0021 G): a call whose result adds, removes or changes such a track, or a custom easing it uses, is refused with disabled + data.reason and nothing applies; edits of the rest of that timeline pass, and it may be played. The timeline.* commands of commands.run (undo / redo too) follow the same rule. Returns {seq, opCount}: wait timeline.seek / scene.get / capture afterSeq on seq. While the editor runs use timeline.apply / timeline.create, not direct file writes (unsaved edits in the editor win over the file). Number keys of a property / param clip also take tangents (cubic segments): tangentMode auto (default; no tangent fields; the slope follows the neighbours, end keys 0) | user (tangent) | break (inTangent, outTangent; a missing side is 0); tangents are in value per SECOND (not per tick or frame), only with the matching mode, finite numbers; the segment to the next key is decided by THIS key's interpolation (constant | linear | cubic | ease, ease = a named easing such as cubicInOut or custom:<name> of the file's `easings`, present exactly with interpolation ease), and tangents act only on cubic segments. Non-number keys: interpolation constant, no tangent fields. To switch a mode without changing the curve's shape (auto -> user keeps the resolved slope), prefer the commands timeline.setTangentMode {mode: auto | user | break | flat, keys: [{track, clip, curve, tick}], name?} / timeline.setInterpolation {interpolation, ease?, keys, name?} (commands.run; ONE undo step; answer {seq, file, keys, skipped}; skipped = keys left alone). Tempo (optional `tempo` key of the file): set path ['tempo'] to {bpm 20..999 (decimals allowed), beatsPerBar? whole 1..32 (default 4; beats per bar, not a time-signature denominator), offset? whole tick of bar 1 beat 1 (default 0, negative allowed)}; remove path ['tempo']. Beat n (any whole n, also negative: the grid continues before offset) lies at tick round(offset + n * 60 / bpm * tickResolution); bar b starts at beat (b - 1) * beatsPerBar; bars and beats count from 1 (17.3), bars before offset are 0, -1, .... The editor snaps to a quarter beat in its Beats unit; the file stores ticks only. Commands (commands.run; ONE undo step, answer {ok, file, tempo, unit} or {ok: false, reason, message}): timeline.setTempo {bpm | null, beatsPerBar?, offset?, name?} (null removes), timeline.tempoAtPlayhead {tick?, name?}, timeline.setTimeUnit {unit: frames | beats | toggle}. Event tracks and markers (decision 0037 §5, §6): {kind: \"event\", binding, markers: []}, one per binding; a marker is {id, tick (absolute, >= 0), event, arg?} in tick order (same-tick markers keep list order), arg plain JSON of at most 4 KB. In Play a passed marker calls events[event](self, ctx, arg, info) on every enabled component of the bound entity that declares it (arg cloned per call; info {tick, time, director}), after onSeek and before onTimeline. Markers never fire on seek or scrub (a seek or scrub release arms the landing tick, so a marker there fires once when Play advances), nor in Edit Preview; a marker at duration fires with wrap hold / stop, never with loop; a marker after duration is kept but never fires. Marker commands (commands.run; ONE undo step; a refusal answers {ok: false, reason, message}): timeline.addEventTrack {binding, name?}, timeline.addMarker {track, tick, event?, arg?, name?}, timeline.copyMarkers {track, markers: [ids]} / timeline.pasteMarkers {track, tick}; timeline.editMarker opens the panel popover (panel-only). Key clipboard commands (commands.run; ONE undo step; answer {ok, file, track, clip?, keys: [{clip, curve, tick}]} or {ok: false, reason, message}; the clipboard lives in the editor, never the system clipboard; copying keys, clips or markers clears the other two): timeline.copyKeys {track, keys: [{clip, curve, tick (relative to the clip start; for a clip with speed or loop the clip-local tick u, not a timeline tick)}], name?} copies keys of ONE track, timeline.pasteKeys {track?, tick?, name?} puts the earliest key on `tick` (default: the playhead at the edit snap) in the clip under it on the track (default: the copied keys' track), keeping the spacing; a pasted key replaces an existing key on its tick, other keys stay, a missing curve is created, keys past the clip end grow the clip (refused as overlap past the next clip); timeline.duplicateKeys {track, keys, name?} pastes a copy one display frame after the latest key. Refusals: empty-clipboard, multi-track, no-clip, no-track, kind-mismatch, value-type, not-keyable, too-many-keys, overlap. Audio (optional `audio` key): set path ['audio'] to {file: a project path under audio/ (wav / flac / ogg recommended: mp3 / m4a add an encoder delay of tens of ms), offset? whole tick where the audio's second 0 plays (negative skips an intro), volume? 0..1 (default 1)}; remove path ['audio']. Commands (commands.run; ONE undo step): timeline.setAudio {file | null, name?}, timeline.setAudioOffset {tick, name?}, timeline.setAudioVolume {volume, name?}, timeline.toggleMute {muted?, name?} (Mute is per editor session, not in the file; timeline.state shows audio {state, reason?, muted?}). Clip speed / loop (optional fields of a property / param clip; activation clips refuse them): speed 0.01..100 with at most 3 decimals (default 1): the clip's keys are read at clip-local tick u = r * speed (r = ticks since the clip start); loop {ticks} (whole, > 0): u wraps every loop.ticks, the loop fills the clip (at an exact cycle end with post hold the end value holds). Key ticks stay clip-local (u); ease in / out stay on timeline ticks; tangents stay per clip-local second. A clip with speed != 1 or a loop is not split and its start is not trimmed (refusal retimed); its end trims, duplicate and paste keep the fields. Commands (commands.run; ONE undo step; answer {ok, file, track, clipId, speed, loop: ticks | null, duration} or {ok: false, reason, message}): timeline.setClipSpeed {track?, clip, speed, name?} keeps the content, so the length becomes duration * old / new (refused: overlap, too-short, bad-speed); timeline.setClipLoop {track?, clip, ticks?, name?} (ticks null turns the loop off; absent: the last key tick, at least one frame; refused: bad-loop, not-curve-clip). Custom easings (optional `easings` key of the file: {<name>: {keys: [{x, y, interpolation, ease?, tangentMode?, tangent?, inTangent?, outTangent?}]}}; name 1..64 of A-Z a-z 0-9 _ -, not a reserved name; first x 0, last x 1, x strictly increasing; an `ease` segment inside one uses a named easing only; a clip easeIn / easeOut `ease` and a key `ease` may be custom:<name>): the commands (commands.run; ONE undo step each; `easing` is the easing's name, `name` the timeline file; answer {ok, file, easing, ...} or {ok: false, reason, message} with the reasons no-easing, bad-name, reserved-name, name-exists, bad-keys, too-many-keys (64), no-key, end-key, key-exists, x-out-of-range, no-room, bad-value, bad-interpolation, bad-ease, bad-replacement, bad-target, bad-args, busy) are timeline.createEasing {easing?, keys?, assign?: {track, clip, curve, tick | side}, name?} (default a smooth S named ease, ease-2, ...; assign points a key ease or a clip ease in / out at it in the same step), timeline.renameEasing {from, to, name?} (every reference follows), timeline.deleteEasing {easing, replaceWith?, name?} (the references become replaceWith: a named easing or custom:<other>, default sineInOut), timeline.addEasingKey {easing, x, y?, name?}, timeline.deleteEasingKey {easing, index, name?} (inner keys only), timeline.setEasingKey {easing, index, x?, y?, interpolation?, ease?, tangentMode?: auto | user | break | flat, tangent?, inTangent?, outTangent?, name?} (slopes are dy/dx; inner x snaps to 0.001 between the neighbours; end keys keep x), timeline.assignEasing {ease: named | custom:<name>, track, clip, curve + tick | side, name?}. Flow: timeline.get -> timeline.apply -> timeline.seek {frame} -> scene.get {layer: live, afterSeq} / capture.",
    params: {
      type: 'object',
      required: ['name', 'ops'],
      properties: {
        name: { type: 'string', minLength: 1, description: 'timeline.list name.' },
        ops: {
          type: 'array',
          minItems: 1,
          maxItems: TIMELINE_APPLY_MAX_OPS,
          items: {
            type: 'object',
            required: ['op', 'path'],
            properties: {
              op: { enum: ['set', 'insert', 'remove'] },
              path: { type: 'array', minItems: 1, items: { type: ['string', 'integer'] } },
              index: { type: 'integer', minimum: 0, description: 'insert only (default: append).' },
              value: { description: 'set / insert only.' },
            },
            additionalProperties: false,
          },
        },
        label: {
          type: 'string',
          minLength: 1,
          maxLength: TIMELINE_APPLY_MAX_LABEL,
          description: 'The undo step name.',
        },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['seq', 'opCount'],
      properties: { seq: { type: 'integer' }, opCount: OP_COUNT },
    },
  },
  {
    name: 'timeline.create',
    target: 'editor',
    traits: { access: 'write', undo: 'none', effects: ['file'] },
    summary:
      'Create timelines/<name>.timeline.json (an existing file is refused with invalid): duration in display frames (default 600), displayRate {num, den} (default 60/1), 24000 ticks/s. Not undoable. Returns {seq, name}; the file is then in timeline.list / get and a timeline.apply target. While the editor runs use timeline.apply / timeline.create, not direct file writes (unsaved edits in the editor win over the file).',
    params: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 1 },
        duration: { type: 'integer', minimum: 1, description: 'Display frames.' },
        displayRate: {
          type: 'object',
          required: ['num', 'den'],
          properties: {
            num: { type: 'integer', minimum: 1 },
            den: { type: 'integer', minimum: 1 },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['seq', 'name'],
      properties: { seq: { type: 'integer' }, name: { type: 'string' } },
    },
  },
  {
    name: 'timeline.seek',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live'] },
    summary:
      'Move a director to one of tick / frame / seconds (exactly one, >= 0; in Edit the playhead moves even without Preview). Answers timeline.state after the frame that evaluated it: wait scene.get / capture on its seq. Refused with disabled while the scene has no director. A seek fires no event markers; a playing director keeps playing from the new tick (its audio restarts there) and a marker exactly at it fires once when played. scrub: true = one step of a drag: the director holds there (paused, silent, no events) until a seek without scrub: true (scrub: false on release) resumes the state from before the drag.' +
      DIRECTOR_NOTE,
    params: {
      type: 'object',
      properties: {
        tick: { type: 'number', minimum: 0 },
        frame: { type: 'number', minimum: 0 },
        seconds: { type: 'number', minimum: 0 },
        director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
        scrub: { type: 'boolean' },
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
    traits: { access: 'write', undo: 'none', effects: ['live'] },
    summary:
      "Start a director's clock (independent of the editor's Play / Stop). Answers timeline.state. Refused with disabled while the scene has no director." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.pause',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live'] },
    summary:
      "Pause a director's clock (evaluation continues at the playhead). Answers timeline.state. Refused with disabled while the scene has no director." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.stop',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live'] },
    summary:
      "Transport stop of a director: pause and seek to tick 0 (not the editor's Play Stop: Play / Stop is play.stop). Answers timeline.state after the frame that evaluated it." +
      DIRECTOR_NOTE,
    params: DIRECTOR_PARAMS,
    result: STATE_SCHEMA,
  },
  {
    name: 'timeline.preview',
    target: 'output',
    traits: { access: 'write', undo: 'none', effects: ['live'] },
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
