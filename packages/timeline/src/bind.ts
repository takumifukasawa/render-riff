/**
 * Binding a timeline to a scene (decision 0028 §2, §4, §7). `bindTimeline(asset, scene,
 * director)` runs when the timeline, the scene or the director changes (never per frame): it
 * resolves every track's binding to an entity, every curve to `(field slot, channel)` and every
 * `{binding}` key value to an entity id, binds the curves / clip eases (`curve.ts`, `clip.ts`) and
 * lays out the fields the timeline writes. `evalBoundTimeline` (`eval.ts`) then evaluates into a
 * preallocated `TimelineOutput` without allocating.
 *
 * Binding resolution (§4): (1) the director's `bindings` table; (2) else the one entity with that
 * name, if exactly one exists; (3) else unresolved: the track is not evaluated and one warning
 * line says why. Never "first in scene order".
 *
 * Addressing (§2): `transform.t|r|s` + channel -> the override field `transform.<k>` (a 3-tuple);
 * `{component: "<type id>[#n]", property: "<prop>[.<key>...]", channel?}` -> the n-th component of
 * that type in list order (0-based) -> `components.<component id>.data.<prop>[.<key>...]` (the
 * override field, `override.ts`), a tuple when `channel` is given. So the same asset gives the same
 * values in scenes whose component ids differ. Param tracks -> the param id (a tuple when
 * `channel` is given). Activation tracks -> one slot per entity (§7).
 *
 * Within a director a later track wins a channel both write (warned here). Curves that cannot be
 * addressed (no such component, a field no override can name, a tuple / scalar mismatch, an
 * unresolved `{binding}` value) are skipped with a warning; the rest of the track still runs.
 *
 * Plain data + functions.
 */
import {
  componentField,
  declaredMeshParam,
  overrideFieldOfPath,
  rewriteVfxParamId,
  sceneRegistry,
  unstoredDataValue,
  vfxOverrideWriteProblem,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import {
  bindClipEase,
  bindClipTime,
  createClipSample,
  type BoundClipEase,
  type BoundClipTime,
  type ClipSample,
} from './clip';
import { bindCurve, type BoundCurve } from './curve';
import { bindEasings } from './easing-custom';
import type { BoundEasings } from './easing';
import { ticksPerFrame } from './ticks';
import type {
  ClipBase,
  ComponentCurve,
  KeyValue,
  PropertyCurve,
  TimelineAsset,
  TimelineEvaluation,
  TimelineKey,
} from './types';

// ---- bindings -----------------------------------------------------------------------------------

/** What `bindTimeline` reads of the director: its `bindings` table (TL05 component data). */
export type TimelineBindingSource =
  { readonly bindings?: Readonly<Record<string, unknown>> | unknown } | null | undefined;

/** How a binding name resolved: `director` table, unique `name`, or `null` = unresolved. */
export type BindingVia = 'director' | 'name' | null;

export type ResolvedBinding = {
  readonly name: string;
  /** Entity id, null when unresolved. */
  readonly entity: string | null;
  readonly via: BindingVia;
  /** Why it is unresolved (null when resolved). */
  readonly problem: string | null;
};

/** Binding name -> entity resolver for one (scene, director). Built once per bind. */
export type BindingResolver = {
  readonly entities: ReadonlyMap<string, Entity>;
  /** Entity name -> id, or null when several entities share the name. */
  readonly byName: ReadonlyMap<string, string | null>;
  readonly table: Readonly<Record<string, string>>;
  readonly cache: Map<string, ResolvedBinding>;
};

export function createBindingResolver(
  scene: Scene,
  director?: TimelineBindingSource,
): BindingResolver {
  const entities = new Map<string, Entity>();
  const byName = new Map<string, string | null>();
  for (const e of scene.entities) {
    entities.set(e.id, e);
    byName.set(e.name, byName.has(e.name) ? null : e.id);
  }
  const table: Record<string, string> = Object.create(null) as Record<string, string>;
  const raw = director?.bindings;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>))
      if (typeof v === 'string') table[k] = v;
  }
  return { entities, byName, table, cache: new Map() };
}

/** Resolve one binding name (0028 §4). */
export function resolveBinding(r: BindingResolver, name: string): ResolvedBinding {
  const hit = r.cache.get(name);
  if (hit) return hit;
  let res: ResolvedBinding;
  if (Object.prototype.hasOwnProperty.call(r.table, name)) {
    const id = r.table[name]!;
    res = r.entities.has(id)
      ? { name, entity: id, via: 'director', problem: null }
      : {
          name,
          entity: null,
          via: null,
          problem: `the director binds "${name}" to entity ${id}, which is not in the scene`,
        };
  } else {
    const id = r.byName.get(name);
    res =
      id === undefined
        ? {
            name,
            entity: null,
            via: null,
            problem: `no entity is named "${name}" (rename one, or add it to the director's bindings)`,
          }
        : id === null
          ? {
              name,
              entity: null,
              via: null,
              problem: `several entities are named "${name}" (rename them, or add it to the director's bindings)`,
            }
          : { name, entity: id, via: 'name', problem: null };
  }
  r.cache.set(name, res);
  return res;
}

// ---- the bound timeline -------------------------------------------------------------------------

/** What a field slot belongs to: an entity override field or a param. */
export type TimelineFieldTarget = 'entity' | 'param';

/** A field the timeline writes (layout only; values live in `TimelineOutput`, `eval.ts`). */
export type TimelineFieldSlot = {
  readonly target: TimelineFieldTarget;
  /** Entity id ('' for params). */
  readonly entity: string;
  /** Override field (`transform.t`, `components.<id>.data.<prop>...`) or the param id. */
  readonly field: string;
  /** The field's scene path (`overridePathOfField`); `[param id]` for params. */
  readonly path: readonly string[];
  /** Channel-addressed (the value is an array); false = one scalar value in channel 0. */
  readonly tuple: boolean;
  /** Number of channels (1 for scalars). */
  readonly size: number;
  /** Param tracks: the (last) track's `liveOverride` (0028 §5). */
  readonly liveOverride: boolean;
};

/** One activation target (0028 §7): every component of `entity`. */
export type TimelineActivationSlot = { readonly entity: string };

/** A curve bound to `(slot, channel)`. `values` is set for non-number curves (constant keys). */
export type BoundTrackCurve = {
  readonly slot: number;
  readonly channel: number;
  readonly curve: BoundCurve;
  /** Non-number curves: the value of each key (`{binding}` resolved to the entity id). */
  readonly values: readonly (string | boolean)[] | null;
};

export type BoundTrackClip = {
  readonly ease: BoundClipEase;
  /** Speed / loop: curves read `localTickBound(time, r)` (LS1). */
  readonly time: BoundClipTime;
  readonly curves: BoundTrackCurve[];
};

export type BoundTrack = {
  readonly id: string;
  readonly kind: 'property' | 'param' | 'activation';
  readonly clips: readonly ClipBase[];
  /** Per clip (property / param tracks; empty for activation). */
  readonly boundClips: readonly BoundTrackClip[];
  /** Activation tracks: index into `activations`; else -1. */
  readonly activation: number;
  /** Where the track samples this frame (reused). */
  readonly sample: ClipSample;
};

/** A track's binding as resolved (unresolved = shown red, not evaluated). */
export type TimelineTrackBinding = {
  readonly trackId: string;
  readonly binding: string;
  readonly entity: string | null;
  readonly via: BindingVia;
};

export type BoundTimeline = {
  readonly evaluation: TimelineEvaluation;
  readonly ticksPerFrame: number;
  readonly tickResolution: number;
  /** Evaluated tracks in asset order (unresolved / event tracks are left out). */
  readonly tracks: readonly BoundTrack[];
  readonly fields: readonly TimelineFieldSlot[];
  readonly activations: readonly TimelineActivationSlot[];
  /** `<entity>\0<field>` (params: `\u0001<param id>`) -> slot index. */
  readonly fieldIndex: ReadonlyMap<string, number>;
  /** Every binding-carrying track (property / activation / event) and how it resolved. */
  readonly bindings: readonly TimelineTrackBinding[];
  /** Bind-time warnings (one Console line each). */
  readonly warnings: readonly string[];
};

export const timelineFieldKey = (entity: string, field: string): string =>
  `${entity}\u0000${field}`;
/** `panic.*` params (the panic switch) are never driven by a timeline. */
const isPanicParam = (id: string): boolean => id.startsWith('panic.');

export const timelineParamKey = (param: string): string => `\u0001${param}`;

type SlotDraft = {
  target: TimelineFieldTarget;
  entity: string;
  field: string;
  path: string[];
  tuple: boolean;
  size: number;
  liveOverride: boolean;
  /** channel -> track id of the last writer (for the overlap warning). */
  writers: Map<number, string>;
};

type BindCx = {
  asset: TimelineAsset;
  registry: Pick<SceneRegistry, 'materials'>;
  resolver: BindingResolver;
  easings: BoundEasings;
  slots: SlotDraft[];
  fieldIndex: Map<string, number>;
  activations: TimelineActivationSlot[];
  activationIndex: Map<string, number>;
  warnings: string[];
  /** `<slot>:<channel>` already warned about an overlap. */
  overlapWarned: Set<string>;
};

/** `<type id>[#n]` -> [type, n]. */
function parseComponentAddress(a: string): [string, number] {
  const hash = a.lastIndexOf('#');
  return hash < 0 ? [a, 0] : [a.slice(0, hash), Number(a.slice(hash + 1))];
}

function entityLabel(e: Entity): string {
  return `"${e.name}" (${e.id})`;
}

/** Find or add the slot of a field; null (warned) when the tuple shape disagrees. */
function slotFor(
  cx: BindCx,
  key: string,
  init: Omit<SlotDraft, 'writers'>,
  channel: number,
  where: string,
): number | null {
  const at = cx.fieldIndex.get(key);
  if (at === undefined) {
    const i = cx.slots.length;
    cx.slots.push({ ...init, size: Math.max(init.size, channel + 1), writers: new Map() });
    cx.fieldIndex.set(key, i);
    return i;
  }
  const s = cx.slots[at]!;
  if (s.tuple !== init.tuple) {
    cx.warnings.push(
      `${where}: ${s.field} is ${s.tuple ? 'a tuple (give a channel)' : 'a single value (drop the channel)'} in another curve; this curve is skipped`,
    );
    return null;
  }
  s.size = Math.max(s.size, init.size, channel + 1);
  if (init.target === 'param') s.liveOverride = init.liveOverride;
  return at;
}

function noteWriter(cx: BindCx, slot: number, channel: number, trackId: string): void {
  const s = cx.slots[slot]!;
  const prev = s.writers.get(channel);
  if (prev !== undefined && prev !== trackId) {
    const k = `${slot}:${channel}`;
    if (!cx.overlapWarned.has(k)) {
      cx.overlapWarned.add(k);
      const what = s.target === 'param' ? `param ${s.field}` : `${s.field} of ${s.entity}`;
      cx.warnings.push(
        `tracks ${prev} and ${trackId} both write ${what}${s.tuple ? ` channel ${channel}` : ''}: the later track (${trackId}) wins`,
      );
    }
  }
  s.writers.set(channel, trackId);
}

/** Resolve a non-number curve's key values; null (warned) when a `{binding}` is unresolved. */
function keyValues(
  cx: BindCx,
  keys: readonly TimelineKey[],
  where: string,
): (string | boolean)[] | null {
  const out: (string | boolean)[] = [];
  for (const k of keys) {
    const v: KeyValue = k.value;
    if (typeof v === 'string' || typeof v === 'boolean') out.push(v);
    else if (typeof v === 'object' && v !== null) {
      const b = resolveBinding(cx.resolver, v.binding);
      if (b.entity === null) {
        cx.warnings.push(
          `${where}: value {binding: "${v.binding}"} is unresolved (${b.problem}); this curve is skipped`,
        );
        return null;
      }
      out.push(b.entity);
    } else out.push(String(v));
  }
  return out;
}

const isNumberCurve = (keys: readonly TimelineKey[]): boolean =>
  keys.length > 0 && typeof keys[0]!.value === 'number';

function authoredAt(data: unknown, path: readonly string[]): unknown {
  let v: unknown = data;
  for (const k of path) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(v, k)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

/** A property curve -> its slot / channel (null = skipped, warned). */
function propertyTarget(
  cx: BindCx,
  e: Entity,
  c: PropertyCurve,
  trackId: string,
  where: string,
): { slot: number; channel: number } | null {
  if (!('component' in c)) {
    const field = c.property;
    const slot = slotFor(
      cx,
      timelineFieldKey(e.id, field),
      {
        target: 'entity',
        entity: e.id,
        field,
        path: field.split('.'),
        tuple: true,
        size: 3,
        liveOverride: false,
      },
      c.channel,
      where,
    );
    if (slot === null) return null;
    noteWriter(cx, slot, c.channel, trackId);
    return { slot, channel: c.channel };
  }
  const cc: ComponentCurve = c;
  const [type, n] = parseComponentAddress(cc.component);
  let item = null;
  let seen = 0;
  for (const it of e.components) {
    if (it.type !== type) continue;
    if (seen === n) {
      item = it;
      break;
    }
    seen++;
  }
  if (!item) {
    cx.warnings.push(
      `${where}: entity ${entityLabel(e)} has no component ${cc.component} (${seen} of type ${type}); this curve is skipped`,
    );
    return null;
  }
  const keys = cc.property.split('.');
  const path = ['components', item.id, 'data', ...keys];
  if (overrideFieldOfPath(path) === null) {
    cx.warnings.push(
      `${where}: ${cc.component}.${cc.property} is not a field a timeline can write; this curve is skipped`,
    );
    return null;
  }
  const vfx = vfxOverrideWriteProblem(e.id, item, keys);
  if (vfx) {
    cx.warnings.push(`${where}: ${cc.component}.${cc.property}: ${vfx}; this curve is skipped`);
    return null;
  }
  const field = componentField(item.id, cc.property);
  const tuple = cc.channel !== undefined;
  const channel = cc.channel ?? 0;
  // M1c: a mesh's colour / emissive has 3 channels also when the entity stores none
  const authored = authoredAt(item.data, keys) ?? unstoredDataValue(item, keys, cx.registry);
  // M2b-3: a flag has no value between two keys (a number is refused by the material)
  if (declaredMeshParam(item, keys, cx.registry)?.type === 'bool' && isNumberCurve(c.keys)) {
    cx.warnings.push(
      `${where}: ${cc.component}.${cc.property} is a bool param, which a number curve cannot drive; this curve is skipped`,
    );
    return null;
  }
  if (tuple && Array.isArray(authored) && channel >= authored.length) {
    cx.warnings.push(
      `${where}: ${cc.component}.${cc.property} has ${authored.length} channels, channel ${channel} is out of range; this curve is skipped`,
    );
    return null;
  }
  const slot = slotFor(
    cx,
    timelineFieldKey(e.id, field),
    {
      target: 'entity',
      entity: e.id,
      field,
      path,
      tuple,
      size: tuple && Array.isArray(authored) ? authored.length : 1,
      liveOverride: false,
    },
    channel,
    where,
  );
  if (slot === null) return null;
  noteWriter(cx, slot, channel, trackId);
  return { slot, channel };
}

function bindTrackCurve(
  cx: BindCx,
  keys: readonly TimelineKey[],
  target: { slot: number; channel: number },
  where: string,
): BoundTrackCurve | null {
  // an empty curve (UX4) writes nothing: the authored / base value stays
  if (keys.length === 0) return null;
  let values: (string | boolean)[] | null = null;
  if (!isNumberCurve(keys)) {
    values = keyValues(cx, keys, where);
    if (values === null) return null;
  }
  return {
    slot: target.slot,
    channel: target.channel,
    curve: bindCurve(keys, cx.asset.tickResolution, cx.easings),
    values,
  };
}

/**
 * Bind `asset` to `scene` with `director`'s binding table (0028 §4). Call when the timeline, the
 * scene or the director changes, and when the materials of `registry` do (M2b-3: a mesh's declared
 * params have their type from there); evaluate with `evalBoundTimeline` into `createTimelineOutput`.
 */
export function bindTimeline(
  asset: TimelineAsset,
  scene: Scene,
  director?: TimelineBindingSource,
  registry: Pick<SceneRegistry, 'materials'> = sceneRegistry,
): BoundTimeline {
  const cx: BindCx = {
    asset,
    registry,
    resolver: createBindingResolver(scene, director),
    easings: bindEasings(asset.easings),
    slots: [],
    fieldIndex: new Map(),
    activations: [],
    activationIndex: new Map(),
    warnings: [],
    overlapWarned: new Set(),
  };
  const tracks: BoundTrack[] = [];
  const bindings: TimelineTrackBinding[] = [];
  for (const track of asset.tracks) {
    if (track.kind === 'param') {
      if (isPanicParam(track.param)) {
        // The panic switch is a safety control: a timeline must not drive it (RA2).
        cx.warnings.push(
          `track ${track.id}: param "${track.param}" is a panic control the timeline must not drive; the track is not evaluated`,
        );
        continue;
      }
      // G1d: a VFX param id from before lanes were entities (`vfx.<effect>.*`) follows the lane
      // entity that runs the effect; one that cannot follow is a warning and stays as it is
      const rewritten = rewriteVfxParamId(track.param, scene, { freeParticles: true });
      if (!rewritten.ok) cx.warnings.push(`track ${track.id}: ${rewritten.warning}`);
      const param = rewritten.ok ? rewritten.id : track.param;
      const boundClips: BoundTrackClip[] = track.clips.map((clip) => {
        const curves: BoundTrackCurve[] = [];
        clip.curves.forEach((c, k) => {
          const where = `track ${track.id} clip ${clip.id} curve ${k}`;
          const tuple = c.channel !== undefined;
          const channel = c.channel ?? 0;
          const slot = slotFor(
            cx,
            timelineParamKey(param),
            {
              target: 'param',
              entity: '',
              field: param,
              path: [param],
              tuple,
              size: 1,
              liveOverride: track.liveOverride ?? false,
            },
            channel,
            where,
          );
          if (slot === null) return;
          noteWriter(cx, slot, channel, track.id);
          const b = bindTrackCurve(cx, c.keys, { slot, channel }, where);
          if (b) curves.push(b);
        });
        return { ease: bindClipEase(clip, cx.easings), time: bindClipTime(clip), curves };
      });
      tracks.push({
        id: track.id,
        kind: 'param',
        clips: track.clips,
        boundClips,
        activation: -1,
        sample: createClipSample(),
      });
      continue;
    }
    const res = resolveBinding(cx.resolver, track.binding);
    bindings.push({ trackId: track.id, binding: track.binding, entity: res.entity, via: res.via });
    if (res.entity === null) {
      cx.warnings.push(
        `track ${track.id}: binding "${track.binding}" is unresolved: ${res.problem}; the track is not evaluated`,
      );
      continue;
    }
    if (track.kind === 'event') continue; // events.ts fires markers; the binding is reported above
    const e = cx.resolver.entities.get(res.entity)!;
    if (track.kind === 'activation') {
      let a = cx.activationIndex.get(e.id);
      if (a === undefined) {
        a = cx.activations.length;
        cx.activations.push({ entity: e.id });
        cx.activationIndex.set(e.id, a);
      } else {
        cx.warnings.push(
          `track ${track.id}: another activation track also binds ${entityLabel(e)}: the later track (${track.id}) wins`,
        );
      }
      tracks.push({
        id: track.id,
        kind: 'activation',
        clips: track.clips,
        boundClips: [],
        activation: a,
        sample: createClipSample(),
      });
      continue;
    }
    const boundClips: BoundTrackClip[] = track.clips.map((clip) => {
      const curves: BoundTrackCurve[] = [];
      clip.curves.forEach((c, k) => {
        const where = `track ${track.id} clip ${clip.id} curve ${k}`;
        const target = propertyTarget(cx, e, c, track.id, where);
        if (!target) return;
        const b = bindTrackCurve(cx, c.keys, target, where);
        if (b) curves.push(b);
      });
      return { ease: bindClipEase(clip, cx.easings), time: bindClipTime(clip), curves };
    });
    tracks.push({
      id: track.id,
      kind: 'property',
      clips: track.clips,
      boundClips,
      activation: -1,
      sample: createClipSample(),
    });
  }
  const fields: TimelineFieldSlot[] = cx.slots.map((s) => ({
    target: s.target,
    entity: s.entity,
    field: s.field,
    path: s.path,
    tuple: s.tuple,
    size: s.size,
    liveOverride: s.liveOverride,
  }));
  return {
    evaluation: asset.evaluation,
    ticksPerFrame: ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1,
    tickResolution: asset.tickResolution,
    tracks,
    fields,
    activations: cx.activations,
    fieldIndex: cx.fieldIndex,
    bindings,
    warnings: cx.warnings,
  };
}
