/**
 * Inspector key markers and click-to-key, the pure model (decision 0032, task TBK1). Plain data +
 * functions, no React / DOM / IPC: the marker hook (TBK3) reads `markerState` per row, the session
 * (TBK2) applies `keyFieldOps` through the timeline document as one undo step. A click never
 * writes the scene (U1 a).
 *
 * - `markerField` once per row (D3 / U4 b): a recordable field path or a param id, else no slot.
 * - `fieldTrackIndex` once per document (D5): field -> winning track (D15 (1) / D23 part 2), the
 *   binding a new track would use (D15 (2)-(4) / D22), later directors holding a field (D23) and
 *   earlier ones (D8). Memoised by the asset object (plus the other inputs' identities).
 * - `markerState(index, field, tick, env)` per row: `untracked` / `animated` / `partial` / `keyed`
 *   plus a `blocked` flag with its reason; O(log clips + channels x log keys).
 * - `keyFieldOps(input)`: the ops of a click, `add` (U2 b channels, curve value else the shown
 *   value; U7 extension with the M2 ease removal; a new track for an untracked field) or `remove`
 *   (U3 a: the keys only; emptied curves go, clips and tracks stay).
 *
 * One rule for "the clip at a tick": `clipAtTick`, half-open `[start, start + duration)` as
 * `planTrackClip` (a tick at a clip's end is outside it).
 */
import type { Entity, SceneRegistry, ScenePath } from '@render-riff/scene';
import {
  evalCurve,
  localTickAt,
  localWriteTickAt,
  resolveBinding,
  type BindingResolver,
  type DocOp,
  type ParamTrack,
  type PropertyClip,
  type PropertyTrack,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import { assetCurve } from './curve-view';
import { newPropertyTrack } from './edit-tracks';
import { deleteSelectionOps, keyInClipOps } from './gesture-keys';
import {
  assetTicksPerFrame,
  clipPath,
  curveIdOf,
  findKeyIndex,
  type AnyCurve,
  type ClipRef,
  type CurveSpec,
  type KeyRef,
} from './gesture-refs';
import {
  fieldCurveSpec,
  planTrackClip,
  plannedClip,
  recordableField,
  type RecordBinding,
  type RecordClipPlan,
  type RecordDirector,
  type RecordField,
} from './record';
import { keyFrameTick } from './view-model-time';

// ---- the clip at a tick -------------------------------------------------------------------------

/** The clip holding `tick` (`[start, start + duration)`; clips in start order, no overlap). */
export function clipAtTick<C extends { readonly start: number; readonly duration: number }>(
  clips: readonly C[],
  tick: number,
): C | undefined {
  let a = 0;
  let b = clips.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (clips[m]!.start <= tick) a = m + 1;
    else b = m;
  }
  const c = clips[a - 1];
  return c && tick < c.start + c.duration ? c : undefined;
}

// ---- the row's field ----------------------------------------------------------------------------

/**
 * What a marker row keys: a recordable field of the entity (`path`) or a numeric param (U4 b).
 * `key` identifies the field in the index (`transform.t`, `<component>/<prop>`, `param:<id>`).
 */
export type MarkerField =
  | {
      readonly kind: 'path';
      readonly key: string;
      readonly field: RecordField;
      /** 0: one number; 3: a tuple. */
      readonly channels: number;
      /** The one channel the row writes; undefined: the whole value. */
      readonly channel?: number;
    }
  | {
      readonly kind: 'param';
      readonly key: string;
      readonly param: string;
      /** The one channel the row writes; undefined: every channel the track has. */
      readonly channel?: number;
    };

export type MarkerFieldInput =
  | {
      readonly kind: 'path';
      readonly entity: Entity;
      readonly registry: SceneRegistry;
      readonly path: ScenePath;
    }
  | { readonly kind: 'param'; readonly param: string; readonly channel?: number };

const fieldKeyOfCurve = (c: AnyCurve): string =>
  'component' in c ? `${c.component}/${c.property}` : 'property' in c ? c.property : '';

const paramKey = (param: string): string => `param:${param}`;

/** The row's field (D3: by row kind, once per row), or why the row has no marker. */
export function markerField(input: MarkerFieldInput): MarkerField | { problem: string } {
  if (input.kind === 'param')
    return {
      kind: 'param',
      key: paramKey(input.param),
      param: input.param,
      ...(input.channel === undefined ? {} : { channel: input.channel }),
    };
  const field = recordableField(input.entity, input.registry, input.path);
  if ('problem' in field) return field;
  const b = field.base;
  return {
    kind: 'path',
    key: 'component' in b ? `${b.component}/${b.property}` : b.property,
    field,
    channels: field.channels,
    ...(field.channel === undefined ? {} : { channel: field.channel }),
  };
}

// ---- the field index (D5) -----------------------------------------------------------------------

export type KeyTrack = PropertyTrack | ParamTrack;

export type FieldTrackIndexInput = {
  /** The target timeline (Record on: its pinned file; else the shown one, D1). */
  readonly asset: TimelineAsset;
  readonly file: string;
  /** The target director and its resolver (keep the resolver object stable: it is a memo key). */
  readonly director: string;
  readonly resolver: BindingResolver;
  /** The primary selected entity (D2); only its id and name are read. */
  readonly entity: Entity;
  /** Every director in evaluation order, the target included (D8 / D23; a stable array). */
  readonly directors: readonly RecordDirector[];
  /**
   * Second id -> the id of its param (`params.declared` `aliasOf`, U2): a track on either id is the
   * param's one track. Absent: none.
   */
  readonly aliases?: ReadonlyMap<string, string>;
};

export type FieldTrackIndex = {
  readonly asset: TimelineAsset;
  readonly aliases: ReadonlyMap<string, string>;
  /** Field key -> the track a key goes into (the later one when two hold the field, D23). */
  readonly tracks: ReadonlyMap<string, KeyTrack>;
  /** The binding of a new track for an untracked field (D15 (2)-(4)), else the D22 refusal. */
  readonly newBinding: RecordBinding | { problem: string };
  /** Field key -> the D23 text of the first later director holding it (params too). */
  readonly later: ReadonlyMap<string, string>;
  /** Field key -> the first earlier director holding it (D8: allowed, the tip says so). */
  readonly earlier: ReadonlyMap<string, string>;
};

type Memo = {
  readonly input: FieldTrackIndexInput;
  readonly index: FieldTrackIndex;
};
const memo = new WeakMap<TimelineAsset, Memo>();
let builds = 0;

/** How many indices were built so far (tests / the render budget count rebuilds). */
export const fieldTrackIndexBuilds = (): number => builds;

/**
 * Two resolvers resolve every name alike: the same director bindings over the same entities.
 * The marker's resolvers and a click's / the API's are built apart (record-session), so the memo
 * compares by content when the identities differ (cheap: bindings and entity objects only).
 */
function sameResolver(a: BindingResolver, b: BindingResolver): boolean {
  if (a === b) return true;
  if (a.entities.size !== b.entities.size) return false;
  const ta = Object.keys(a.table);
  if (ta.length !== Object.keys(b.table).length) return false;
  for (const k of ta) if (a.table[k] !== b.table[k]) return false;
  for (const [id, e] of a.entities) if (b.entities.get(id) !== e) return false;
  return true;
}

const NO_ALIASES: ReadonlyMap<string, string> = new Map();

const sameAliases = (a = NO_ALIASES, b = NO_ALIASES): boolean =>
  a === b || (a.size === b.size && [...a].every(([id, to]) => b.get(id) === to));

/** The index key of a track's param id, second ids led to their param. */
const trackParamKey = (param: string, aliases: ReadonlyMap<string, string>): string =>
  paramKey(aliases.get(param) ?? param);

/** The index key of a row's field. */
const indexKeyOf = (index: FieldTrackIndex, field: MarkerField): string =>
  field.kind === 'param' ? trackParamKey(field.param, index.aliases) : field.key;

const sameDirectors = (a: readonly RecordDirector[], b: readonly RecordDirector[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((d, i) => {
      const o = b[i]!;
      return (
        d.id === o.id &&
        d.enabled === o.enabled &&
        d.file === o.file &&
        d.asset === o.asset &&
        sameResolver(d.resolver, o.resolver)
      );
    }));

/**
 * Same index input. The marker's frame, a click and the API each build their own `directors` and
 * resolvers, so identity alone would let a click evict the marker's entry (review RK2 / state L1):
 * equal content hits.
 */
const sameInput = (a: FieldTrackIndexInput, b: FieldTrackIndexInput): boolean =>
  a.file === b.file &&
  a.director === b.director &&
  a.entity.id === b.entity.id &&
  a.entity.name === b.entity.name &&
  sameResolver(a.resolver, b.resolver) &&
  sameAliases(a.aliases, b.aliases) &&
  sameDirectors(a.directors, b.directors);

/** The field index of `input.asset` for the entity (memoised: rebuilt per new document). */
export function fieldTrackIndex(input: FieldTrackIndexInput): FieldTrackIndex {
  const hit = memo.get(input.asset);
  if (hit && sameInput(hit.input, input)) return hit.index;
  const index = buildFieldTrackIndex(input);
  memo.set(input.asset, { input, index });
  return index;
}

/** The fields a property track holds for the entity (none when its binding resolves elsewhere). */
function heldFields(
  t: PropertyTrack,
  resolver: BindingResolver,
  entityId: string,
  out: (key: string) => void,
): void {
  if (resolveBinding(resolver, t.binding).entity !== entityId) return;
  for (const clip of t.clips) for (const c of clip.curves) out(fieldKeyOfCurve(c));
}

/**
 * The director a key of `field` lands in when no timeline is named (the later one holds it, D23):
 * the last enabled director whose timeline has a track on the entity's field; undefined: none.
 */
export function holdingDirector(
  directors: readonly RecordDirector[],
  entity: Entity,
  field: MarkerField,
): string | undefined {
  for (let i = directors.length - 1; i >= 0; i--) {
    const d = directors[i]!;
    if (!d.enabled || !d.asset) continue;
    let held = false;
    for (const t of d.asset.tracks) {
      if (field.kind === 'param') held = t.kind === 'param' && paramKey(t.param) === field.key;
      else if (t.kind === 'property')
        heldFields(t, d.resolver, entity.id, (k) => void (held ||= k === field.key));
      if (held) return d.id;
    }
  }
  return undefined;
}

/** One pass over the tracks (and the other directors' tracks); not memoised. */
export function buildFieldTrackIndex(input: FieldTrackIndexInput): FieldTrackIndex {
  builds++;
  const { asset, resolver, entity, aliases = NO_ALIASES } = input;
  const tracks = new Map<string, KeyTrack>();
  for (const t of asset.tracks) {
    if (t.kind === 'param') tracks.set(trackParamKey(t.param, aliases), t);
    else if (t.kind === 'property') heldFields(t, resolver, entity.id, (k) => tracks.set(k, t));
  }
  const later = new Map<string, string>();
  const earlier = new Map<string, string>();
  const at = input.directors.findIndex((d) => d.id === input.director);
  input.directors.forEach((d, i) => {
    if (i === at || !d.enabled || !d.asset || d.file === input.file) return;
    const isLater = i > at;
    for (const t of d.asset.tracks) {
      const held = (k: string) => {
        if (isLater && !later.has(k))
          later.set(
            k,
            `a later director (${d.id}, timeline ${d.file}, track ${t.id}) holds this field; edit it there`,
          );
        else if (!isLater && !earlier.has(k)) earlier.set(k, d.id);
      };
      // params: the same check as entity fields (D23 / D8; orchestrator decision, TBK2)
      if (t.kind === 'param') held(trackParamKey(t.param, aliases));
      else if (t.kind === 'property') heldFields(t, d.resolver, entity.id, held);
    }
  });
  return { asset, aliases, tracks, newBinding: newBindingOf(resolver, entity), later, earlier };
}

/** D15 (2)-(4) (as `recordBinding` once no track holds the field). */
function newBindingOf(
  resolver: BindingResolver,
  entity: Entity,
): RecordBinding | { problem: string } {
  for (const name of Object.keys(resolver.table))
    if (resolveBinding(resolver, name).entity === entity.id)
      return { binding: name, trackId: null };
  const byName = resolveBinding(resolver, entity.name);
  if (byName.entity === entity.id) return { binding: entity.name, trackId: null };
  const why =
    byName.problem ??
    `the director binds "${entity.name}" to another entity (${byName.entity ?? '?'})`;
  return { problem: `${why}: make the name unique or add a director binding` };
}

// ---- marker state -------------------------------------------------------------------------------

export type KeyMarkerState = 'untracked' | 'animated' | 'partial' | 'keyed';

/** Why a marker is blocked, in check order (the first that applies is shown). */
export type BlockedReason =
  | 'not-loaded'
  | 'bad-file'
  | 'no-output'
  | 'director'
  | 'binding'
  | 'later-director'
  | 'script-driven'
  | 'clock-running'
  | 'param-no-track';

/** What the caller knows about the target and the row (persistent reasons only, 0032 §2). */
export type MarkerEnv = {
  readonly file: 'ok' | 'not-loaded' | 'bad-file';
  readonly outputLinked: boolean;
  /** The target director disabled / unresolved: its text; null when fine. */
  readonly directorProblem: string | null;
  /** Play running: document-only state and "pause to key". */
  readonly clockRunning: boolean;
  /** The row's field is driven by a script (0031 D10). */
  readonly scriptDriven?: boolean;
};

export type MarkerState = {
  readonly state: KeyMarkerState;
  readonly blocked: { readonly reason: BlockedReason; readonly text: string } | null;
  /** D8: an earlier director also holds the field (tip only). */
  readonly alsoHeldBy: string | null;
  /** What a click sends (captured at pointerdown); null when blocked. */
  readonly action: 'add' | 'remove' | null;
  /** Equal tokens = equal look and tip (state, reason, its text, D8 part). */
  readonly token: string;
};

const BLOCKED_TEXT: Readonly<
  Record<Exclude<BlockedReason, 'director' | 'binding' | 'later-director'>, string>
> = {
  'not-loaded': 'the timeline is not loaded',
  'bad-file': 'the timeline file has problems (see the banner)',
  'no-output': 'no output window linked',
  'script-driven': 'a script drives this field',
  'clock-running': 'pause to key',
  'param-no-track': 'add it with + Track › Scene params',
};

/** The channels of a clip's curves of the field (undefined: a one-number curve). */
function curvesOfField(
  clip: { readonly curves: readonly AnyCurve[] },
  field: MarkerField,
): AnyCurve[] {
  const out: AnyCurve[] = [];
  for (const c of clip.curves) {
    if (field.kind === 'path' && fieldKeyOfCurve(c) !== field.key) continue;
    if (field.channel !== undefined && c.channel !== field.channel) continue;
    out.push(c);
  }
  return out;
}

/** keyed / partial / animated at `tick` on a track holding the field. */
function trackState(track: KeyTrack, field: MarkerField, tick: number): KeyMarkerState {
  const clip = clipAtTick(track.clips as readonly PropertyClip[], tick);
  if (!clip) return 'animated';
  // LS2c: the clip-local tick a key at this playhead has (as a write would round it)
  const rel = localWriteTickAt(clip, tick - clip.start);
  let total = 0;
  let keyed = 0;
  for (const c of curvesOfField(clip, field)) {
    total++;
    if (findKeyIndex(c.keys, rel) >= 0) keyed++;
  }
  if (keyed === 0) return 'animated';
  return keyed === total ? 'keyed' : 'partial';
}

const blockedOf = (reason: BlockedReason, text?: string) => ({
  reason,
  text: text ?? BLOCKED_TEXT[reason as keyof typeof BLOCKED_TEXT],
});

/**
 * The marker of a row at key tick `tick` (D4: the caller passes the D1 key tick). `index` null:
 * the target file is not loaded (pass `env.file: 'not-loaded'`).
 */
export function markerState(
  index: FieldTrackIndex | null,
  field: MarkerField,
  tick: number,
  env: MarkerEnv,
): MarkerState {
  const key = index ? indexKeyOf(index, field) : field.key;
  const track = index?.tracks.get(key);
  let blocked: MarkerState['blocked'] = null;
  if (env.file !== 'ok' || !index) blocked = blockedOf(env.file === 'ok' ? 'not-loaded' : env.file);
  else if (!env.outputLinked) blocked = blockedOf('no-output');
  else if (env.directorProblem !== null) blocked = blockedOf('director', env.directorProblem);
  else if (!track && field.kind === 'path' && 'problem' in index.newBinding)
    blocked = blockedOf('binding', index.newBinding.problem);
  else if (index.later.has(key)) blocked = blockedOf('later-director', index.later.get(key));
  else if (env.scriptDriven) blocked = blockedOf('script-driven');
  else if (env.clockRunning) blocked = blockedOf('clock-running');
  else if (!track && field.kind === 'param') blocked = blockedOf('param-no-track');

  const state: KeyMarkerState = !track
    ? 'untracked'
    : env.clockRunning
      ? 'animated'
      : trackState(track, field, tick);
  const alsoHeldBy = index?.earlier.get(key) ?? null;
  return {
    state,
    blocked,
    alsoHeldBy,
    action: blocked ? null : state === 'keyed' ? 'remove' : 'add',
    token: `${state}|${blocked ? `${blocked.reason}:${blocked.text}` : ''}|${alsoHeldBy ?? ''}`,
  };
}

// ---- click-to-key -------------------------------------------------------------------------------

export type KeyFieldInput = {
  /** The target and the entity (the index is memoised, so state and op agree). */
  readonly index: FieldTrackIndexInput;
  readonly field: MarkerField;
  /** Playhead or key tick; D1 is applied (frame of the picture, clamped to the last frame). */
  readonly tick: number;
  /** The action captured at pointerdown (never a toggle). */
  readonly action: 'add' | 'remove';
  /**
   * The value the row shows (a number for a one-number field / one-channel row, else the tuple);
   * used for a channel without a curve value at the tick (U1 a). Null: none.
   */
  readonly shown: number | readonly number[] | null;
  /**
   * `shown` is the key value as is (`timeline.keyField {value}`, 0032 D13): no curve value is
   * read and a key already at the tick gets this value (U2 b channels as without it).
   */
  readonly replace?: boolean;
};

export type KeyFieldRefusal =
  'time-model' | 'binding' | 'later-director' | 'param-no-track' | 'no-key' | 'value' | 'ops';

export type KeyFieldResult =
  | {
      readonly ok: true;
      readonly action: 'add' | 'remove';
      /** Empty with `note: 'already keyed'` (add on keyed channels: a no-op). */
      readonly ops: DocOp[];
      /** The keys added / removed (a channel already keyed at the tick is skipped and not listed). */
      readonly keys: KeyRef[];
      /** Absolute key tick and its frame. */
      readonly tick: number;
      readonly frame: number;
      readonly trackId: string;
      /** M2: the ease the U7 extension removed. */
      readonly easeRemoved: 'in' | 'out' | null;
      /** What the add made besides keys. */
      readonly made: 'track' | 'clip' | 'extension' | null;
      readonly note?: 'already keyed';
    }
  | { readonly ok: false; readonly reason: KeyFieldRefusal; readonly problem: string };

const refuse = (reason: KeyFieldRefusal, problem: string): KeyFieldResult => ({
  ok: false,
  reason,
  problem,
});

/** The shown value of one channel (undefined channel: a one-number value). */
function shownChannel(
  shown: KeyFieldInput['shown'],
  field: MarkerField,
  ch: number | undefined,
): number | null {
  if (shown === null) return null;
  if (typeof shown === 'number') return ch === undefined || field.channel === ch ? shown : null;
  const v = ch === undefined ? undefined : shown[ch];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The curve's value at absolute `tick` when a clip of the track holds it (U1 a), else null. */
function curveValue(
  asset: TimelineAsset,
  track: KeyTrack,
  field: MarkerField,
  ch: number | undefined,
  tick: number,
): number | null {
  const clip = clipAtTick(track.clips as readonly PropertyClip[], tick);
  if (!clip) return null;
  const c = curvesOfField(clip, field).find((x) => x.channel === ch);
  if (!c || c.keys.length === 0 || typeof c.keys[0]!.value !== 'number') return null;
  const at = localTickAt(clip, tick - clip.start);
  const v = evalCurve(assetCurve(asset, c.keys as TimelineKey[]), at);
  return Number.isFinite(v) ? v : null;
}

const curveSpecOf = (field: MarkerField, ch: number | undefined): CurveSpec =>
  field.kind === 'path'
    ? fieldCurveSpec(field.field.base, ch)
    : ch === undefined
      ? {}
      : { channel: ch };

const byChannel = (a: number | undefined, b: number | undefined): number => (a ?? -1) - (b ?? -1);

/** The channels an add keys on an existing track (U2 b): the planned clip's, else the track's. */
function addChannels(
  track: KeyTrack,
  clip: { readonly curves: readonly AnyCurve[] },
  field: MarkerField,
): (number | undefined)[] {
  if (field.channel !== undefined) return [field.channel];
  const set = new Set<number | undefined>();
  for (const c of curvesOfField(clip, field)) set.add(c.channel);
  if (set.size === 0)
    for (const cl of track.clips as readonly PropertyClip[])
      for (const c of curvesOfField(cl, field)) set.add(c.channel);
  if (set.size === 0) return allChannels(field);
  return [...set].sort(byChannel);
}

const allChannels = (field: MarkerField): (number | undefined)[] =>
  field.channel !== undefined
    ? [field.channel]
    : field.kind === 'path' && field.channels > 0
      ? Array.from({ length: field.channels }, (_, i) => i)
      : [undefined];

/** The ops of a marker click / `timeline.keyField` / `timeline.removeFieldKey` (see the file comment). */
export function keyFieldOps(input: KeyFieldInput): KeyFieldResult {
  const asset = input.index.asset;
  const tpf = assetTicksPerFrame(asset);
  if (tpf === undefined) return refuse('time-model', 'the timeline time model is invalid');
  const index = fieldTrackIndex(input.index);
  const { field } = input;
  const tick = keyFrameTick(asset, input.tick, tpf);
  const frame = Math.round(tick / tpf);
  const key = indexKeyOf(index, field);
  const track = index.tracks.get(key);
  if (index.later.has(key)) return refuse('later-director', index.later.get(key)!);
  if (!track && field.kind === 'param')
    return refuse('param-no-track', BLOCKED_TEXT['param-no-track']);

  const done = (
    trackId: string,
    ops: DocOp[],
    keys: KeyRef[],
    made: 'track' | 'clip' | 'extension' | null,
    easeRemoved: 'in' | 'out' | null = null,
    note?: 'already keyed',
  ): KeyFieldResult => ({
    ok: true,
    action: input.action,
    ops,
    keys,
    tick,
    frame,
    trackId,
    easeRemoved,
    made,
    ...(note ? { note } : {}),
  });

  if (input.action === 'remove') {
    const clip = track && clipAtTick(track.clips as readonly PropertyClip[], tick);
    if (!track || !clip) return refuse('no-key', `no key at f${frame}`);
    const rel = localWriteTickAt(clip, tick - clip.start);
    const keys: KeyRef[] = curvesOfField(clip, field)
      .filter((c) => findKeyIndex(c.keys, rel) >= 0)
      .sort((a, b) => byChannel(a.channel, b.channel))
      .map((c) => ({ trackId: track.id, clipId: clip.id, curve: curveIdOf(c), tick: rel }));
    if (keys.length === 0) return refuse('no-key', `no key at f${frame}`);
    return done(track.id, deleteSelectionOps(asset, { keys }), keys, null);
  }

  if (!track) {
    // untracked field of the entity (a param without a track was refused above)
    if (field.kind !== 'path') return refuse('param-no-track', BLOCKED_TEXT['param-no-track']);
    if ('problem' in index.newBinding) return refuse('binding', index.newBinding.problem);
    const curves = [];
    for (const ch of allChannels(field)) {
      const value = shownChannel(input.shown, field, ch);
      if (value === null) return refuse('value', `no value to key on channel ${ch ?? 0}`);
      curves.push({ spec: fieldCurveSpec(field.field.base, ch), value });
    }
    const r = newPropertyTrack(asset, index.newBinding.binding, field.field.prop, curves, tick);
    if ('problem' in r) return refuse('ops', r.problem);
    const keys = curves.map((c) => ({
      trackId: r.trackId,
      clipId: r.clipId,
      curve: curveIdOf(c.spec),
      tick,
    }));
    return done(r.trackId, r.ops, keys, 'track');
  }

  // an existing track: the clip at the tick, else the U7 plan (M2: the extended side's ease goes)
  const plan: RecordClipPlan = planTrackClip(asset, track as PropertyTrack, tick, tpf);
  const clip = plannedClip(track as PropertyTrack, plan);
  if (!clip) return refuse('ops', `no clip ${plan.clipId} on track ${track.id}`);
  const rel = localWriteTickAt(clip, tick - clip.start);
  const ref: ClipRef = { trackId: track.id, clipId: clip.id };
  const before = (track.clips as readonly PropertyClip[]).find((c) => c.id === plan.clipId);
  const easeRemoved: 'in' | 'out' | null =
    plan.kind === 'extend-start' && before?.easeIn
      ? 'in'
      : plan.kind === 'extend-end' && before?.easeOut
        ? 'out'
        : null;

  const toKey: { ch: number | undefined; value: number }[] = [];
  const keys: KeyRef[] = [];
  for (const ch of addChannels(track, clip, field)) {
    const spec = curveSpecOf(field, ch);
    const existing = clip.curves.find((c) => curveIdOf(c) === curveIdOf(spec));
    // already keyed: skipped, never updated (unless the value is given as is)
    if (!input.replace && existing && findKeyIndex(existing.keys, rel) >= 0) continue;
    const value = input.replace
      ? shownChannel(input.shown, field, ch)
      : (curveValue(asset, track, field, ch, tick) ?? shownChannel(input.shown, field, ch));
    if (value === null) return refuse('value', `no value to key on channel ${ch ?? 0}`);
    toKey.push({ ch, value });
  }
  if (toKey.length === 0 && plan.kind === 'clip')
    return done(track.id, [], [], null, null, 'already keyed');

  const ops: DocOp[] = [];
  let made: 'clip' | 'extension' | null = null;
  if (plan.kind === 'new-clip') {
    made = 'clip';
    ops.push({
      op: 'insert',
      path: ['tracks', track.id, 'clips'],
      index: plan.index,
      value: { id: plan.clipId, start: plan.start, duration: plan.duration, curves: [] },
    });
  } else if (plan.kind === 'extend-end') {
    made = 'extension';
    ops.push({ op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration });
  } else if (plan.kind === 'extend-start') {
    made = 'extension';
    ops.push(
      { op: 'set', path: [...clipPath(ref), 'start'], value: plan.start },
      { op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration },
    );
    clip.curves.forEach((c, i) =>
      ops.push({ op: 'set', path: [...clipPath(ref), 'curves', i, 'keys'], value: c.keys }),
    );
  }
  if (easeRemoved === 'in') ops.push({ op: 'remove', path: [...clipPath(ref), 'easeIn'] });
  else if (easeRemoved === 'out') ops.push({ op: 'remove', path: [...clipPath(ref), 'easeOut'] });

  // keyInClipOps addresses curves by index: a missing curve is appended before the next one
  let curves = clip.curves as AnyCurve[];
  for (const { ch, value } of toKey) {
    const spec = curveSpecOf(field, ch);
    const r = keyInClipOps(ref, curves, spec, rel, value);
    if (!r.ok) return refuse('ops', r.message);
    ops.push(...r.ops);
    keys.push(r.key);
    if (!curves.some((c) => curveIdOf(c) === curveIdOf(spec)))
      curves = [
        ...curves,
        { ...spec, keys: [{ tick: rel, value, interpolation: 'cubic' }] } as AnyCurve,
      ];
  }
  keys.sort((a, b) => (a.curve < b.curve ? -1 : a.curve > b.curve ? 1 : 0));
  return done(track.id, ops, keys, made, easeRemoved);
}
