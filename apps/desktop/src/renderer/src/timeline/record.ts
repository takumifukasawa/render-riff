/**
 * Record mode, the pure recorder (decision 0031, task TBR1). An inspector / gizmo edit of a field
 * while Record is on becomes timeline ops at the playhead instead of a scene write. Plain data +
 * functions, no React / DOM / IPC: the record session (TBR3a) owns the gesture's lifetime, locks
 * and cancel, and applies the ops through the timeline document (`EditTarget` / `TimelineDocs`).
 *
 * Flow:
 * - `recordableField(entity, registry, path)`: is the scene path a recordable field (U8 a:
 *   numeric top-level props only; D11: never `enabled`; D3: no nested props)?
 * - `beginRecord(input)` at the press: pins the target (`RecordTarget`, the contract with TBR3a):
 *   file, director, entity, binding (D15 / D22), the track / clip to key (the winning track of the
 *   field, D23; U7 extension; U5 / D3 new track), the key tick (D1) and the resolver. Refuses on a
 *   later director holding the field (D23) and, for gizmo / scrub, inside the clip's ease (D4).
 * - `recordOps(start, target, write)` per step / drag move: the ops from the gesture's START
 *   document (`replaceDocTx` semantics), keying the changed channels plus the channels the clip
 *   already has a curve for (U4); a new curve gets only that key (U6); values per 0029 D2.
 * Nothing re-resolves mid-gesture: `recordOps` reads only the target and the start document.
 */
import type { Entity, SceneRegistry, ScenePath } from '@render-riff/scene';
import {
  bindCurve,
  bindClipEase,
  bindEasings,
  clipEaseWeight,
  evalCurve,
  resolveBinding,
  type BindingResolver,
  type ComponentCurve,
  type DocOp,
  type PropertyClip,
  type PropertyCurve,
  type PropertyTrack,
  type TimelineAsset,
  type TimelineEvaluation,
  type TransformCurve,
  type TransformProperty,
} from '@render-riff/timeline';
import { componentAddresses, newPropertyTrack, uniqueFileId } from './edit-tracks';
import { keyInClipOps } from './gesture-keys';
import { assetTicksPerFrame, clipPath, curveIdOf, type ClipRef, type KeyRef } from './gesture-refs';
import { keyFrameTick } from './view-model-time';

// ---- fields -------------------------------------------------------------------------------------

/** The curve spec of a field without its channel: a transform property or a top-level component prop. */
export type RecordFieldBase =
  | { readonly property: TransformProperty }
  | { readonly component: string; readonly property: string };

/** A recordable field and the part of it a scene path writes. */
export type RecordField = {
  readonly base: RecordFieldBase;
  /** 0: one number; 3: a tuple (one curve per channel). */
  readonly channels: number;
  /** The channel the path writes; undefined: the whole value. */
  readonly channel?: number;
  /** The `<prop>` of a new track's id `<binding>.<prop>` (`t` / `r` / `s` or the prop key). */
  readonly prop: string;
};

const TRANSFORM_KEYS: Readonly<Record<string, TransformProperty>> = {
  t: 'transform.t',
  r: 'transform.r',
  s: 'transform.s',
};

const isChannel = (v: unknown, channels: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < channels;

/**
 * The recordable field a scene path writes (`['transform', 't'|'r'|'s', i?]` or
 * `['components', <component id>, 'data', <prop>, i?]`), else why it is not recordable.
 */
export function recordableField(
  entity: Entity,
  registry: SceneRegistry,
  path: ScenePath,
): RecordField | { problem: string } {
  if (path[0] === 'transform') {
    const property = TRANSFORM_KEYS[String(path[1])];
    if (!property || path.length > 3 || (path.length === 3 && !isChannel(path[2], 3)))
      return { problem: `${path.join('.')} is not a recordable transform field` };
    return {
      base: { property },
      channels: 3,
      ...(path.length === 3 ? { channel: path[2] as number } : {}),
      prop: String(path[1]),
    };
  }
  if (path[0] !== 'components' || path[2] !== 'data' || typeof path[3] !== 'string')
    return { problem: `${path.join('.')} is not a recordable field` };
  const found = componentAddresses(entity).find((c) => c.item.id === path[1]);
  if (!found) return { problem: `no component ${String(path[1])} on "${entity.name}"` };
  const def = registry.components.get(found.item.type);
  const key = path[3];
  const meta = def?.props?.find((m) => m.key === key);
  if (!meta) return { problem: `${found.item.type} has no prop "${key}" in its schema` };
  if (key === 'enabled') return { problem: '`enabled` is not recordable (use Activation)' };
  const channels =
    meta.kind === 'number' ? 0 : meta.kind === 'vec3' || meta.kind === 'color' ? 3 : null;
  if (channels === null) return { problem: `${meta.label} is not a number (only numbers record)` };
  const rest = path.length - 4;
  if (rest > 1 || (rest === 1 && !isChannel(path[4], channels)))
    return { problem: `${path.join('.')}: nested props do not record (add a track first)` };
  return {
    base: { component: found.address, property: key },
    channels,
    ...(rest === 1 ? { channel: path[4] as number } : {}),
    prop: key,
  };
}

/** A property curve without its keys. */
export type FieldCurveSpec = Omit<TransformCurve, 'keys'> | Omit<ComponentCurve, 'keys'>;

/** The curve spec of one channel of a field (undefined channel: a one-number field). */
export function fieldCurveSpec(base: RecordFieldBase, channel: number | undefined): FieldCurveSpec {
  if ('component' in base)
    return {
      component: base.component,
      property: base.property,
      ...(channel === undefined ? {} : { channel }),
    };
  return { property: base.property, channel: channel ?? 0 };
}

/** Does the curve belong to the field (any channel)? */
export function curveOfField(c: PropertyCurve, base: RecordFieldBase): boolean {
  if ('component' in base)
    return 'component' in c && c.component === base.component && c.property === base.property;
  return !('component' in c) && c.property === base.property;
}

const trackHasField = (t: PropertyTrack, base: RecordFieldBase): boolean =>
  t.clips.some((clip) => clip.curves.some((c) => curveOfField(c, base)));

// ---- binding (D15 / D22) and the winning track (D23) -------------------------------------------

export type RecordBinding = {
  readonly binding: string;
  /** The track of the field to key (the later one when two hold it); null: a new track (U5). */
  readonly trackId: string | null;
};

/**
 * The binding a record of `field` on `entity` uses (D15): (1) the existing tracks whose binding
 * resolves to the entity and that have the field, the later one winning (D23); (2) else the first
 * director table key (key order) resolving to the entity; (3) else the entity's name, if it
 * resolves to this entity; (4) else refused with the resolver's text (D22: no track is made).
 */
export function recordBinding(
  asset: TimelineAsset,
  resolver: BindingResolver,
  entity: Entity,
  base: RecordFieldBase,
): RecordBinding | { problem: string } {
  for (let i = asset.tracks.length - 1; i >= 0; i--) {
    const t = asset.tracks[i]!;
    if (t.kind !== 'property' || !trackHasField(t, base)) continue;
    if (resolveBinding(resolver, t.binding).entity === entity.id)
      return { binding: t.binding, trackId: t.id };
  }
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

// ---- later directors (D23) ----------------------------------------------------------------------

/** One director of the scene, as the conflict check reads it. */
export type RecordDirector = {
  /** The director entity id. */
  readonly id: string;
  readonly enabled: boolean;
  /** Its timeline file name. */
  readonly file: string;
  /** Its timeline (null: not loaded / bad: holds nothing). */
  readonly asset: TimelineAsset | null;
  /** Its binding resolver (built from the same scene). */
  readonly resolver: BindingResolver;
};

/**
 * D23: why a record is refused because a LATER enabled director's timeline has a track on the
 * same field of the same entity (static, by resolution only), else null. `directors` is in
 * evaluation order and contains `director`. A later director on the same file (D27) is skipped:
 * its track is the one recorded into.
 */
export function laterDirectorConflict(
  directors: readonly RecordDirector[],
  director: string,
  file: string,
  entity: string,
  base: RecordFieldBase,
): string | null {
  const at = directors.findIndex((d) => d.id === director);
  for (const d of directors.slice(at + 1)) {
    if (!d.enabled || !d.asset || d.file === file) continue;
    for (const t of d.asset.tracks) {
      if (t.kind !== 'property' || !trackHasField(t, base)) continue;
      if (resolveBinding(d.resolver, t.binding).entity === entity)
        return `a later director (${d.id}, timeline ${d.file}, track ${t.id}) holds this field; edit it there`;
    }
  }
  return null;
}

// ---- the target clip (U7) -----------------------------------------------------------------------

/** U7: a left extension shifts every key of the clip; above this many keys a gap clip is made. */
export const MAX_LEFT_EXTENSION_KEYS = 2000;

/** Where the key goes (`clipId`: the clip holding the key once the plan is applied). */
export type RecordClipPlan =
  /** The playhead is inside the clip. */
  | { readonly kind: 'clip'; readonly trackId: string; readonly clipId: string }
  /** U7: the previous clip grows to the right up to playhead + 1 frame (no key shift). */
  | {
      readonly kind: 'extend-end';
      readonly trackId: string;
      readonly clipId: string;
      readonly duration: number;
    }
  /** U7: no previous clip; the next clip grows to the left, its keys shift by `shift`. */
  | {
      readonly kind: 'extend-start';
      readonly trackId: string;
      readonly clipId: string;
      readonly start: number;
      readonly duration: number;
      readonly shift: number;
    }
  /** U7 (b), or a track without clips: a new clip at `index` holding only the recorded keys. */
  | {
      readonly kind: 'new-clip';
      readonly trackId: string;
      readonly clipId: string;
      readonly index: number;
      readonly start: number;
      readonly duration: number;
    }
  /** U5 / D3: a new track `<binding>.<prop>` with one clip `[0, duration)`. */
  | { readonly kind: 'new-track'; readonly trackId: string; readonly clipId: string };

const keyCount = (c: PropertyClip): number => c.curves.reduce((n, x) => n + x.keys.length, 0);

/** The clip plan for a key at absolute `tick` on an existing property track (U7). */
export function planTrackClip(
  asset: TimelineAsset,
  track: PropertyTrack,
  tick: number,
  tpf: number,
): RecordClipPlan {
  const clips = track.clips;
  let next = 0;
  while (next < clips.length && clips[next]!.start <= tick) next++;
  const prev = clips[next - 1];
  if (prev && tick < prev.start + prev.duration)
    return { kind: 'clip', trackId: track.id, clipId: prev.id };
  const nextClip = clips[next];
  if (prev) {
    const end = Math.min(tick + tpf, nextClip ? nextClip.start : Infinity);
    return { kind: 'extend-end', trackId: track.id, clipId: prev.id, duration: end - prev.start };
  }
  if (nextClip && keyCount(nextClip) <= MAX_LEFT_EXTENSION_KEYS) {
    const shift = nextClip.start - tick;
    return {
      kind: 'extend-start',
      trackId: track.id,
      clipId: nextClip.id,
      start: tick,
      duration: nextClip.duration + shift,
      shift,
    };
  }
  return {
    kind: 'new-clip',
    trackId: track.id,
    clipId: uniqueFileId(asset, `${track.id}.clip`),
    index: 0,
    start: 0,
    duration: nextClip ? nextClip.start : asset.duration,
  };
}

/**
 * The target clip as it is once the plan is applied (keys shifted for `extend-start`). 0031
 * amendment (review spec M2): the extended side loses its ease (extend-start: `easeIn`,
 * extend-end: `easeOut`), so the key at the new edge has weight 1.
 */
export function plannedClip(
  track: PropertyTrack | undefined,
  plan: RecordClipPlan,
): PropertyClip | null {
  if (plan.kind === 'new-clip')
    return { id: plan.clipId, start: plan.start, duration: plan.duration, curves: [] };
  if (plan.kind === 'new-track') return null;
  const clip = track?.clips.find((c) => c.id === plan.clipId);
  if (!clip) return null;
  if (plan.kind === 'clip') return clip;
  if (plan.kind === 'extend-end') {
    const out: PropertyClip = { ...clip, duration: plan.duration };
    delete out.easeOut;
    return out;
  }
  const out: PropertyClip = {
    ...clip,
    start: plan.start,
    duration: plan.duration,
    curves: clip.curves.map((c) => ({
      ...c,
      keys: c.keys.map((k) => ({ ...k, tick: k.tick + plan.shift })),
    })),
  };
  delete out.easeIn;
  return out;
}

// ---- the pinned target (contract with TBR3a) ----------------------------------------------------

/** What a record gesture pins at the press and holds to its end (0031 "Pinned target type"). */
export type RecordTarget = {
  /** The timeline file recorded into (the one the panel shows). */
  readonly file: string;
  /** The director entity whose resolver chose the binding. */
  readonly director: string;
  /** The entity id. */
  readonly entity: string;
  /** The binding name the track uses (D15). */
  readonly binding: string;
  readonly field: RecordField;
  /** Absolute key tick (D1: the frame the picture shows, clamped to the last frame). */
  readonly tick: number;
  /** Display frame length in ticks. */
  readonly tpf: number;
  /** The track / clip to key (U5 / U7). */
  readonly clip: RecordClipPlan;
  /** Clip ease weight at the tick (1: none); gizmo / scrub records were refused below 1 (D4). */
  readonly easeWeight: number;
  /**
   * 0031 amendment (review spec M2): the U7 extension removes the ease on the extended side (in
   * the same ops, so the same undo step); null: no ease removed.
   */
  readonly easeRemoved: 'in' | 'out' | null;
  /** The timeline's length and evaluation mode (the D1 frame rule of `keyFrameShown`). */
  readonly duration: number;
  readonly evaluation: TimelineEvaluation;
  /** The resolver pinned at the press (the record never re-resolves). */
  readonly resolver: BindingResolver;
};

/** `typed`: an inspector value typed in (it is the key value); `drag`: gizmo / scrub (D4 applies). */
export type RecordGestureKind = 'typed' | 'drag';

export type BeginRecordInput = {
  readonly file: string;
  /** The shown timeline at the press (the gesture's start document). */
  readonly asset: TimelineAsset;
  readonly director: string;
  /** The shown director's resolver (scene + its bindings table). */
  readonly resolver: BindingResolver;
  /** Every director of the scene in evaluation order (D23), the shown one included. */
  readonly directors: readonly RecordDirector[];
  readonly entity: Entity;
  readonly registry: SceneRegistry;
  /** The scene path the field row / gizmo writes. */
  readonly path: ScenePath;
  readonly playheadTick: number;
  readonly kind: RecordGestureKind;
};

export type BeginRecordResult = { ok: true; target: RecordTarget } | { ok: false; problem: string };

const fail = (problem: string): { ok: false; problem: string } => ({ ok: false, problem });

/** Pin a record gesture at the press (see the file comment); a problem text when refused. */
export function beginRecord(input: BeginRecordInput): BeginRecordResult {
  const { asset, entity } = input;
  const tpf = assetTicksPerFrame(asset);
  if (tpf === undefined) return fail('the timeline time model is invalid');
  const field = recordableField(entity, input.registry, input.path);
  if ('problem' in field) return fail(field.problem);
  const bound = recordBinding(asset, input.resolver, entity, field.base);
  if ('problem' in bound) return fail(bound.problem);
  const conflict = laterDirectorConflict(
    input.directors,
    input.director,
    input.file,
    entity.id,
    field.base,
  );
  if (conflict) return fail(conflict);
  const tick = keyFrameTick(asset, input.playheadTick, tpf);
  let clip: RecordClipPlan;
  let easeWeight = 1;
  const track = bound.trackId
    ? (asset.tracks.find((t) => t.id === bound.trackId) as PropertyTrack)
    : undefined;
  let easeRemoved: 'in' | 'out' | null = null;
  if (track) {
    clip = planTrackClip(asset, track, tick, tpf);
    easeRemoved = removedEase(track, clip);
    const c = plannedClip(track, clip);
    if (c && (c.easeIn || c.easeOut))
      easeWeight = clipEaseWeight(bindClipEase(c, bindEasings(asset.easings)), tick - c.start);
  } else {
    // the ids the shared builder gives (D3), pinned
    const ids = newPropertyTrack(asset, bound.binding, field.prop, [], tick);
    if ('problem' in ids) return fail(ids.problem);
    clip = { kind: 'new-track', trackId: ids.trackId, clipId: ids.clipId };
  }
  if (input.kind === 'drag' && easeWeight < 1)
    return fail("inside the clip's ease; move the playhead");
  return {
    ok: true,
    target: {
      file: input.file,
      director: input.director,
      entity: entity.id,
      binding: bound.binding,
      field,
      tick,
      tpf,
      clip,
      easeWeight,
      easeRemoved,
      duration: asset.duration,
      evaluation: asset.evaluation,
      resolver: input.resolver,
    },
  };
}

/** The ease a U7 extension removes (the extended side's, when the clip has one). */
function removedEase(track: PropertyTrack, plan: RecordClipPlan): 'in' | 'out' | null {
  if (plan.kind !== 'extend-start' && plan.kind !== 'extend-end') return null;
  const c = track.clips.find((x) => x.id === plan.clipId);
  if (plan.kind === 'extend-start') return c?.easeIn ? 'in' : null;
  return c?.easeOut ? 'out' : null;
}

/**
 * Does a picture evaluated at `stampTick` show the key frame of `target`? `exact` (Edit Preview,
 * which seeks to the key tick first, D1): only that tick. Otherwise (paused Play, no seek; 0031
 * amendment, review spec M1): a tick the D1 rule maps to the same display frame (at most half a
 * frame from the key with `subFrame`, the clamp to the last frame included).
 */
export function keyFrameShown(target: RecordTarget, stampTick: number, exact: boolean): boolean {
  if (stampTick === target.tick) return true;
  return !exact && keyFrameTick(target, stampTick, target.tpf) === target.tick;
}

// ---- one step / drag move -----------------------------------------------------------------------

/** What the gesture writes now (`value`) and wrote at its start (`start`, for the change test U4). */
export type RecordWrite = {
  /** A number for a one-number field or a one-channel path; the whole tuple otherwise. */
  readonly value: number | readonly number[];
  /**
   * The value shown when the gesture started (same shape). Absent: every written channel counts
   * as changed (pass it for whole-tuple typed writes such as the Rotation row).
   */
  readonly start?: number | readonly number[];
  /** The field's display step: a channel changed when it moved more than half of it (U4). */
  readonly step: number;
};

/** U4: the written channels whose value moved more than half a display step from `start`. */
export function changedChannels(
  field: RecordField,
  write: RecordWrite,
): { channel: number | undefined; value: number }[] {
  const written = writtenChannels(field, write.value);
  const tol = write.step / 2;
  return written.filter((w) => {
    if (write.start === undefined) return true;
    const s = typeof write.start === 'number' ? write.start : write.start[w.channel ?? 0];
    return s === undefined || !(Math.abs(w.value - s) <= tol);
  });
}

function writtenChannels(
  field: RecordField,
  value: number | readonly number[],
): { channel: number | undefined; value: number }[] {
  if (field.channels === 0) return typeof value === 'number' ? [{ channel: undefined, value }] : [];
  if (field.channel !== undefined)
    return typeof value === 'number' ? [{ channel: field.channel, value }] : [];
  if (typeof value === 'number') return [];
  const out: { channel: number; value: number }[] = [];
  for (let i = 0; i < field.channels; i++) {
    const v = value[i];
    if (typeof v === 'number' && Number.isFinite(v)) out.push({ channel: i, value: v });
  }
  return out;
}

export type RecordOpsResult =
  { ok: true; ops: DocOp[]; keys: KeyRef[] } | { ok: false; problem: string };

/**
 * The ops of one record step / drag move, from the gesture's START document `start` (pass every
 * move's ops to `replaceDocTx`): the clip plan (new track / new clip / extension) and the keys at
 * the pinned tick on the changed channels plus the channels the clip already has a curve for
 * (U4; a channel the write does not carry keeps the curve's value there). No changed channel and
 * no curve: no ops.
 */
export function recordOps(
  start: TimelineAsset,
  target: RecordTarget,
  write: RecordWrite,
): RecordOpsResult {
  const { field, clip: plan } = target;
  const changed = changedChannels(field, write);
  const written = new Map(writtenChannels(field, write.value).map((w) => [w.channel, w.value]));

  if (plan.kind === 'new-track') {
    if (changed.length === 0) return { ok: true, ops: [], keys: [] };
    const r = newPropertyTrack(
      start,
      target.binding,
      field.prop,
      changed.map((c) => ({
        spec: fieldCurveSpec(field.base, c.channel),
        value: c.value,
      })),
      target.tick,
    );
    if ('problem' in r) return fail(r.problem);
    if (r.trackId !== plan.trackId) return fail(`track ${plan.trackId} changed under the record`);
    return {
      ok: true,
      ops: r.ops,
      keys: changed.map((c) => ({
        trackId: r.trackId,
        clipId: r.clipId,
        curve: curveIdOf(fieldCurveSpec(field.base, c.channel)),
        tick: target.tick,
      })),
    };
  }

  const track = start.tracks.find((t) => t.id === plan.trackId);
  if (!track || track.kind !== 'property') return fail(`no track ${plan.trackId}`);
  const clip = plannedClip(track, plan);
  if (!clip) return fail(`no clip ${plan.clipId} on track ${plan.trackId}`);
  const rel = target.tick - clip.start;

  if (changed.length === 0) return { ok: true, ops: [], keys: [] };
  // channels to key (U4): the changed ones, plus every channel the clip has a curve for (the
  // written value when the write carries it, else the curve's own value at the tick)
  const keyed = new Map<number | undefined, number>();
  for (const c of changed) keyed.set(c.channel, c.value);
  for (const c of clip.curves) {
    if (!curveOfField(c, field.base) || keyed.has(c.channel)) continue;
    const w = written.get(c.channel);
    if (w !== undefined) {
      keyed.set(c.channel, w);
      continue;
    }
    if (c.keys.length === 0 || typeof c.keys[0]!.value !== 'number') continue;
    const v = evalCurve(bindCurve(c.keys, start.tickResolution), rel);
    if (Number.isFinite(v)) keyed.set(c.channel, v);
  }

  const ref: ClipRef = { trackId: track.id, clipId: clip.id };
  const ops: DocOp[] = [];
  if (plan.kind === 'new-clip')
    ops.push({
      op: 'insert',
      path: ['tracks', track.id, 'clips'],
      index: plan.index,
      value: { id: plan.clipId, start: plan.start, duration: plan.duration, curves: [] },
    });
  else if (plan.kind === 'extend-end')
    ops.push({ op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration });
  else if (plan.kind === 'extend-start') {
    ops.push(
      { op: 'set', path: [...clipPath(ref), 'start'], value: plan.start },
      { op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration },
    );
    clip.curves.forEach((c, i) =>
      ops.push({ op: 'set', path: [...clipPath(ref), 'curves', i, 'keys'], value: c.keys }),
    );
  }
  if (target.easeRemoved === 'in') ops.push({ op: 'remove', path: [...clipPath(ref), 'easeIn'] });
  else if (target.easeRemoved === 'out')
    ops.push({ op: 'remove', path: [...clipPath(ref), 'easeOut'] });
  // keyed curves in channel order; each key op addresses the curves as they are after the
  // previous ones (a missing curve is appended)
  let curves = clip.curves as PropertyCurve[];
  const keys: KeyRef[] = [];
  const order = [...keyed.entries()].sort((a, b) => (a[0] ?? -1) - (b[0] ?? -1));
  for (const [ch, value] of order) {
    const spec = fieldCurveSpec(field.base, ch);
    const r = keyInClipOps(ref, curves, spec, rel, value);
    if (!r.ok) return fail(r.message);
    ops.push(...r.ops);
    keys.push(r.key);
    if (!curves.some((c) => curveIdOf(c) === curveIdOf(spec)))
      curves = [
        ...curves,
        { ...spec, keys: [{ tick: rel, value, interpolation: 'cubic' }] } as PropertyCurve,
      ];
  }
  return { ok: true, ops, keys };
}
