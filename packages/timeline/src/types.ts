/**
 * Timeline asset types (decision 0028 §1-3, §8, §10, §13). The asset is plain JSON, exactly the
 * shape of `timelines/<name>.timeline.json`: parsing does not fill defaults or reorder anything, so
 * a valid file serializes back to the same JSON (`file.ts`). Every time is an integer tick in
 * int32 (`ticks.ts`); key ticks are relative to their clip's start, every other tick is absolute.
 */

export const TIMELINE_FILE_FORMAT = 'render-riff.timeline';
export const TIMELINE_FILE_VERSION = 1;

/** Ticks per second a new timeline gets (0028 §1). */
export const DEFAULT_TICK_RESOLUTION = 24_000;
/** Display rate a new timeline gets (0028 §1): 60 fps. */
export const DEFAULT_DISPLAY_RATE: Readonly<FrameRate> = Object.freeze({ num: 60, den: 1 });

// ---- limits (0028 §13) ---------------------------------------------------------------------------

export const MAX_TIMELINE_TRACKS = 1000;
export const MAX_CURVE_KEYS = 100_000;
/** Largest timeline file read, in UTF-8 bytes. */
export const MAX_TIMELINE_FILE_BYTES = 16 * 1024 * 1024;
/** Largest marker `arg`, in UTF-8 bytes of its JSON text. */
export const MAX_MARKER_ARG_BYTES = 4 * 1024;

// ---- time ---------------------------------------------------------------------------------------

/** A rational frame rate `num / den` frames per second (UE `FFrameRate`). */
export type FrameRate = { num: number; den: number };

/** `subFrame`: evaluate at the continuous playhead; `frameLocked`: at its display frame start. */
export type TimelineEvaluation = 'subFrame' | 'frameLocked';

// ---- easing (0028 §3) ---------------------------------------------------------------------------

export const EASING_FAMILIES = ['sine', 'quad', 'cubic', 'quart', 'quint', 'expo', 'circ'] as const;
export type EasingFamily = (typeof EASING_FAMILIES)[number];
export type EasingDirection = 'In' | 'Out' | 'InOut';
/** `linear` or `<family><In|Out|InOut>`, e.g. `quadInOut`, `sineIn`. */
export type NamedEasing = 'linear' | `${EasingFamily}${EasingDirection}`;
/** A named easing or `custom:<name>` (a key of the asset's `easings`). */
export type EasingRef = NamedEasing | `custom:${string}`;

export const NAMED_EASINGS: readonly NamedEasing[] = [
  'linear',
  ...EASING_FAMILIES.flatMap((f) =>
    (['In', 'Out', 'InOut'] as const).map((d) => `${f}${d}` as const),
  ),
];

export const CUSTOM_EASING_PREFIX = 'custom:';

// ---- keys ---------------------------------------------------------------------------------------

/** Mode of the segment from this key to the next (the LEFT key decides, 0028 §3). */
export type Interpolation = 'constant' | 'linear' | 'cubic' | 'ease';
/**
 * `auto` (default when absent): computed at bind time, no numbers stored. `user`: one `tangent`
 * for in and out. `break`: separate `inTangent` / `outTangent` (missing = 0).
 */
export type TangentMode = 'auto' | 'user' | 'break';

/** Tangent fields shared by curve keys and custom easing keys (numeric values only). */
export type KeyTangents = {
  tangentMode?: TangentMode;
  /** `user` only. Value per second (curve keys) or dy/dx (easing keys). */
  tangent?: number;
  /** `break` only. */
  inTangent?: number;
  /** `break` only. */
  outTangent?: number;
};

/** A value that names an entity, resolved through the timeline bindings (0028 §2). */
export type BindingValue = { binding: string };
export type KeyValue = number | string | boolean | BindingValue;

/**
 * One key. `tick` is relative to the clip start. Non-number values allow `constant` only and no
 * tangents. `ease` is present exactly when `interpolation` is `ease`.
 */
export type TimelineKey = KeyTangents & {
  tick: number;
  value: KeyValue;
  interpolation: Interpolation;
  ease?: EasingRef;
};

// ---- curves -------------------------------------------------------------------------------------

export type TransformProperty = 'transform.t' | 'transform.r' | 'transform.s';

/** A transform channel of the bound entity: channel 0..2 (x, y, z; rotation in Euler degrees). */
export type TransformCurve = { property: TransformProperty; channel: number; keys: TimelineKey[] };
/**
 * A component prop of the bound entity: `component` = `<type id>[#n]` (n-th component of that
 * type in list order, 0-based), `property` = `<prop>[.<key>...]`, `channel` for tuple props.
 */
export type ComponentCurve = {
  component: string;
  property: string;
  channel?: number;
  keys: TimelineKey[];
};
export type PropertyCurve = TransformCurve | ComponentCurve;
/** A curve of a param track (the track names the param); `channel` for vector params. */
export type ParamCurve = { channel?: number; keys: TimelineKey[] };

// ---- clips --------------------------------------------------------------------------------------

export type Extrapolation = 'hold' | 'none';

/** Clip ease in / out (UE section easing): `ticks` >= 0, `ease` default `linear`. */
export type ClipEase = { ticks: number; ease?: EasingRef };

/** What every clip has: a stable id and the half-open range `[start, start + duration)`. */
export type ClipBase = {
  id: string;
  start: number;
  duration: number;
  /** Default `none` on activation and param tracks, `hold` on property tracks. Must be (effectively) `none` when the clip eases in. */
  preExtrapolation?: Extrapolation;
  /** Default `none` on activation and param tracks, `hold` on property tracks. Must be (effectively) `none` when the clip eases out. */
  postExtrapolation?: Extrapolation;
};

/** A clip's loop (LS1): `ticks` > 0 = cycle length in clip-local ticks; loops fill the clip. */
export type ClipLoop = { ticks: number };

export type CurveClip<C> = ClipBase & {
  easeIn?: ClipEase;
  easeOut?: ClipEase;
  /**
   * Playback speed (LS1): clip-local tick `u = r·speed` (`r` = clip-relative timeline tick).
   * 0.01..100 with at most 3 decimals (`speed·1000` is an integer), default 1.
   */
  speed?: number;
  /** Repeat the first `loop.ticks` clip-local ticks over the clip (LS1). Absent = no loop. */
  loop?: ClipLoop;
  curves: C[];
};
export type PropertyClip = CurveClip<PropertyCurve>;
export type ParamClip = CurveClip<ParamCurve>;
/** Inside the clip every component of the bound entity is enabled, outside disabled (0028 §7). */
export type ActivationClip = ClipBase;

// ---- markers ------------------------------------------------------------------------------------

/** An event marker (0028 §10): `tick` absolute, `arg` plain JSON of at most 4 KB. */
export type TimelineMarker = { id: string; tick: number; event: string; arg?: unknown };

// ---- tracks -------------------------------------------------------------------------------------

export const TRACK_KINDS = ['property', 'param', 'activation', 'event'] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];

/** Clips of one track are in start order and do not overlap. */
export type PropertyTrack = {
  id: string;
  kind: 'property';
  binding: string;
  clips: PropertyClip[];
};
export type ParamTrack = {
  id: string;
  kind: 'param';
  /** Global param id (`<namespace>.<id>`). */
  param: string;
  /** Default off: a MIDI move on the param pauses the track only when on (0028 §5). */
  liveOverride?: boolean;
  clips: ParamClip[];
};
export type ActivationTrack = {
  id: string;
  kind: 'activation';
  binding: string;
  clips: ActivationClip[];
};
export type EventTrack = {
  id: string;
  kind: 'event';
  binding: string;
  /** In tick order. */
  markers: TimelineMarker[];
};
export type TimelineTrack = PropertyTrack | ParamTrack | ActivationTrack | EventTrack;

// ---- custom easings -----------------------------------------------------------------------------

/**
 * A custom easing key: `x` strictly increasing over 0..1, first `(0, 0)`, last `(1, 1)`; `y` may
 * leave 0..1. Tangents in dy/dx. `ease` (when `interpolation` is `ease`) is a named easing only.
 */
export type EasingKey = KeyTangents & {
  x: number;
  y: number;
  interpolation: Interpolation;
  ease?: NamedEasing;
};
export type CustomEasing = { keys: EasingKey[] };

// ---- audio --------------------------------------------------------------------------------------

/** Volume of the timeline's audio when `audio.volume` is absent (0037 §1). */
export const DEFAULT_AUDIO_VOLUME = 1;

/**
 * The one audio file of a timeline (0037 §1): a project path under `audio/`. `offset` = the
 * timeline tick where the audio's second 0 plays (may be negative: skips an intro); `volume`
 * 0..1, default 1.
 */
export type TimelineAudio = { file: string; offset?: number; volume?: number };

// ---- tempo (0037 §1, §4) ------------------------------------------------------------------------

export const MIN_TEMPO_BPM = 20;
export const MAX_TEMPO_BPM = 999;
export const DEFAULT_BEATS_PER_BAR = 4;
export const MAX_BEATS_PER_BAR = 32;

/**
 * One tempo per timeline (0037 §1): `bpm` finite in [20, 999] (non-integer allowed),
 * `beatsPerBar` int 1..32 (default 4; beats per bar, not a time-signature denominator), `offset`
 * the int tick of bar 1 beat 1 (default 0). Grid helpers: `ticks.ts`.
 */
export type TimelineTempo = { bpm: number; beatsPerBar?: number; offset?: number };

// ---- the asset ----------------------------------------------------------------------------------

export type TimelineAsset = {
  format: typeof TIMELINE_FILE_FORMAT;
  version: typeof TIMELINE_FILE_VERSION;
  /** Ticks per second (positive int32). */
  tickResolution: number;
  displayRate: FrameRate;
  evaluation: TimelineEvaluation;
  /** Length in ticks (> 0). */
  duration: number;
  easings?: Record<string, CustomEasing>;
  audio?: TimelineAudio;
  tempo?: TimelineTempo;
  tracks: TimelineTrack[];
};

// ---- director (0028 §8; the scene component type itself is TL05) ------------------------------

export type DirectorWrap = 'loop' | 'hold' | 'stop';

/** The data of a `timelineDirector` component. */
export type TimelineDirectorData = {
  /** Timeline name (`timelines/<name>.timeline.json`). */
  timeline: string;
  /** Binding name -> entity id (scene side). */
  bindings?: Record<string, string>;
  playOnAwake: boolean;
  wrap: DirectorWrap;
  enabled: boolean;
};

export const DEFAULT_DIRECTOR_DATA: Readonly<Omit<TimelineDirectorData, 'timeline'>> =
  Object.freeze({ playOnAwake: true, wrap: 'hold', enabled: true });

/** A new, empty timeline with the default time model. */
export function createTimelineAsset(duration: number): TimelineAsset {
  return {
    format: TIMELINE_FILE_FORMAT,
    version: TIMELINE_FILE_VERSION,
    tickResolution: DEFAULT_TICK_RESOLUTION,
    displayRate: { ...DEFAULT_DISPLAY_RATE },
    evaluation: 'subFrame',
    duration,
    tracks: [],
  };
}
