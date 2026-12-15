/**
 * Timeline panel editing, tracks and keys at the playhead (TB7b, decision 0029 §7 / D2 / D4).
 *
 * - `+ Track` choices: from the selected entity (Transform position / rotation / scale, the
 *   numeric props of its schema-defined components, Activation) or a param the output declares
 *   (`params.declared`). A new track binds the entity BY NAME (0028 §11: only the timeline is
 *   edited); a name several entities share is used anyway and the row shows red (D4).
 * - A new property / param track gets one clip over the whole timeline with one key per channel
 *   at the playhead, holding the value shown now (D2), so it appears with its rows at once.
 * - Remove: every track under a row. Rebind: a track's binding becomes another entity's name.
 * - Add key at the playhead (D2): the value the curve has there; a channel without keys takes the
 *   scene's (or the param's) current value.
 * Plain data + functions.
 */
import type { ComponentItem, Entity, PropMeta, Scene, SceneRegistry } from '@render-riff/scene';
import {
  bindCurve,
  evalCurve,
  type DocOp,
  type KeyValue,
  type PropertyCurve,
  type TimelineAsset,
  type TimelineKey,
  type TimelineTrack,
  type TransformProperty,
} from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import { addKeyOps, addTrackOps, removeTracksOps, shapeKeptKeyOps } from './gesture';
import { ensureClipAt } from './key-clip';
import {
  curveIdOf,
  uniqueFileId,
  type AnyCurve,
  type CurveSpec,
  type KeyRef,
} from './gesture-refs';

export { uniqueFileId };
import { keyFrameTick, snapToDisplayFrame, type Row } from './view-model';

export type TrackChoice = TrackChoiceBase & {
  /** UX2: the timeline already has a track for it (shown disabled in the menu; adding is refused). */
  taken?: boolean;
};
type TrackChoiceBase =
  | { id: string; label: string; kind: 'transform'; property: TransformProperty }
  | {
      id: string;
      label: string;
      kind: 'component';
      /** `<type id>[#n]` (n-th component of the type, 0-based; no suffix for the first). */
      component: string;
      property: string;
      /** Channels of a tuple prop (vec3 / colour 3); 0 = a single number. */
      channels: number;
    }
  | { id: string; label: string; kind: 'activation' }
  | { id: string; label: string; kind: 'param'; param: DeclaredParam };

const TRANSFORM: readonly { property: TransformProperty; label: string }[] = [
  { property: 'transform.t', label: 'Position' },
  { property: 'transform.r', label: 'Rotation' },
  { property: 'transform.s', label: 'Scale' },
];

/** The `<type>[#n]` address of each component of the entity (0028 §2). */
export function componentAddresses(e: Entity): { item: ComponentItem; address: string }[] {
  const seen = new Map<string, number>();
  return e.components.map((item) => {
    const n = seen.get(item.type) ?? 0;
    seen.set(item.type, n + 1);
    return { item, address: n === 0 ? item.type : `${item.type}#${n}` };
  });
}

const numericChannels = (m: PropMeta): number | null =>
  m.kind === 'number' ? 0 : m.kind === 'vec3' || m.kind === 'color' ? 3 : null;

/**
 * The target a track writes, as one string (UX2: "the same track" = the same binding and the same
 * property path, whatever the channels / clips): `<binding>|transform.t`, `<binding>|spin#1/speed`,
 * `<binding>|activation`, `param:<id>`. Event tracks write no target (null).
 */
export function trackTargets(t: TimelineTrack): string[] {
  if (t.kind === 'param') return [`param:${t.param}`];
  if (t.kind === 'activation') return [`${t.binding}|activation`];
  if (t.kind === 'event') return [];
  const out = new Set<string>();
  for (const clip of t.clips)
    for (const c of clip.curves)
      out.add(`${t.binding}|${'component' in c ? `${c.component}/${c.property}` : c.property}`);
  return [...out];
}

const choiceTarget = (c: TrackChoice, binding: string): string =>
  c.kind === 'param'
    ? `param:${c.param.id}`
    : `${binding}|${c.kind === 'transform' ? c.property : c.kind === 'activation' ? 'activation' : `${c.component}/${c.property}`}`;

/** Whether the timeline already has a track for the choice (an entity choice: bound to `binding`). */
export function hasTrackFor(asset: TimelineAsset, c: TrackChoice, binding: string): boolean {
  const want = choiceTarget(c, binding);
  return asset.tracks.some((t) => trackTargets(t).includes(want));
}

/** What `+ Track` offers for an entity (`asset`: the ones it already has a track for are `taken`). */
export function entityTrackChoices(
  e: Entity,
  registry: SceneRegistry,
  asset?: TimelineAsset,
): TrackChoice[] {
  const out: TrackChoice[] = TRANSFORM.map((t) => ({
    id: t.property,
    label: t.label,
    kind: 'transform' as const,
    property: t.property,
  }));
  for (const { item, address } of componentAddresses(e)) {
    const def = registry.components.get(item.type);
    for (const m of def?.props ?? []) {
      const channels = numericChannels(m);
      if (channels === null || m.key === 'enabled') continue;
      out.push({
        id: `${address}/${m.key}`,
        label: `${def!.label}${address === item.type ? '' : address.slice(item.type.length)} ${m.label}`,
        kind: 'component',
        component: address,
        property: m.key,
        channels,
      });
    }
  }
  out.push({ id: 'activation', label: 'Activation', kind: 'activation' });
  return asset ? out.map((c) => (hasTrackFor(asset, c, e.name) ? { ...c, taken: true } : c)) : out;
}

/**
 * Whether a declared param can be keyed as numbers (TP2): float / int and the vectors / colour.
 * By the declared kind, not the name: bool (flags, actions such as `camera.switch.next`) and
 * enum (strings) are left out of `+ Track`. A track that already uses one still resolves (the rows
 * look the id up in the declared set, not in these choices).
 */
export const isKeyableParam = (p: DeclaredParam): boolean =>
  p.type === 'float' ||
  p.type === 'int' ||
  p.type === 'vec2' ||
  p.type === 'vec3' ||
  p.type === 'color';

/** What `+ Track` offers for params (the numeric declared params; the ones already tracked are `taken`). */
export function paramTrackChoices(
  asset: TimelineAsset,
  params: readonly DeclaredParam[],
): TrackChoice[] {
  const used = new Set(asset.tracks.flatMap((t) => (t.kind === 'param' ? [t.param] : [])));
  return params.filter(isKeyableParam).map((p) => ({
    id: `param:${p.id}`,
    label: p.id,
    kind: 'param' as const,
    param: p,
    ...(used.has(p.id) ? { taken: true } : {}),
  }));
}

/** One line of the `+ Track` menu (structurally a kit `MenuItem`). */
export type TrackMenuItem = {
  id: string;
  label: string;
  heading?: boolean;
  enabled?: boolean;
  /** Why it is disabled (a keyboard stop with a tooltip). */
  reason?: string;
  testId?: string;
};

/** The first segment of a param id (`bloom.intensity` -> `bloom`): its group in the menu. */
const paramGroup = (id: string): string => {
  const dot = id.indexOf('.');
  return dot < 0 ? id : id.slice(0, dot);
};

/**
 * The `+ Track` menu (TP2): the selected entity's own props under its header, then, in their own
 * "Scene params" section (shown with no entity too), the numeric scene params under one sub-header
 * per prefix so a long list stays scannable. `paramsKnown`: the output has answered.
 */
export function trackMenuItems(
  entity: Entity | null,
  entityChoices: readonly TrackChoice[],
  paramChoices: readonly TrackChoice[],
  paramsKnown: boolean,
): TrackMenuItem[] {
  const item = (c: TrackChoice): TrackMenuItem => ({
    id: c.id,
    label: c.label,
    testId: `timeline-add-${c.id}`,
    // UX2: it keeps its place, disabled
    ...(c.taken ? { enabled: false, reason: 'Already has a track' } : {}),
  });
  const items: TrackMenuItem[] = [
    { id: 'h:entity', label: entity ? `Entity "${entity.name}"` : 'Entity', heading: true },
    ...(entity
      ? entityChoices.map(item)
      : [{ id: 'none:entity', label: 'Select an entity in the Hierarchy', enabled: false }]),
    { id: 'h:param', label: 'Scene params', heading: true },
  ];
  if (!paramsKnown)
    return [...items, { id: 'none:param', label: 'Asking the output…', enabled: false }];
  if (paramChoices.length === 0)
    return [...items, { id: 'none:param', label: 'No untracked numeric params', enabled: false }];
  const groups = new Map<string, TrackChoice[]>();
  for (const c of paramChoices) {
    const g = paramGroup(c.label);
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  for (const [g, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    items.push({ id: `h:param:${g}`, label: g, heading: true });
    items.push(...list.map(item));
  }
  return items;
}

/** The scene value of a curve's target on an entity (null: no such field / not a value). */
export function entityCurveValue(e: Entity, curve: CurveSpec): KeyValue | null {
  const ch = curve.channel;
  if ('property' in curve && !('component' in curve)) {
    const prop = (curve as { property: string }).property;
    const v = e.transform[prop.slice('transform.'.length) as 't' | 'r' | 's'];
    const x = v?.[ch ?? 0];
    return typeof x === 'number' ? x : null;
  }
  if (!('component' in curve)) return null;
  const cc = curve as { component: string; property: string };
  const found = componentAddresses(e).find((c) => c.address === cc.component);
  if (!found) return null;
  let v: unknown = found.item.data;
  for (const part of cc.property.split('.')) {
    if (v === null || typeof v !== 'object') return null;
    v = (v as Record<string, unknown>)[part];
  }
  if (ch !== undefined) v = Array.isArray(v) ? v[ch] : undefined;
  return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : null;
}

/** The current value of a param channel (null: not a value). */
export function paramChannelValue(p: DeclaredParam, channel: number | undefined): KeyValue | null {
  const v = p.value;
  const x = channel === undefined ? v : Array.isArray(v) ? v[channel] : undefined;
  return typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' ? x : null;
}

const keyOf = (tick: number, value: KeyValue): TimelineKey => ({
  tick,
  value,
  interpolation: typeof value === 'number' ? 'cubic' : 'constant',
});

const idPart = (s: string): string => s.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');

export type AddTrackContext = {
  /** The binding name (the entity's name); unused for params. */
  binding: string;
  /** The entity the choice was made from (values of the new keys); null for params. */
  entity: Entity | null;
  playheadTick: number;
  tpf: number;
};

/** A new track's ids: `<base>` (made unique in the file) and `<track id>.clip` for its one clip. */
function placeNewTrack(
  asset: TimelineAsset,
  track: TimelineTrack,
  base: string,
): { ops: DocOp[]; trackId: string; clipId: string } | { problem: string } {
  track.id = uniqueFileId(asset, idPart(base) || 'track');
  const clip = track.kind === 'event' ? undefined : track.clips[0];
  if (clip) clip.id = uniqueFileId(asset, `${track.id}.clip`);
  const ops = addTrackOps(asset, track);
  return ops
    ? { ops, trackId: track.id, clipId: clip?.id ?? '' }
    : { problem: `track ${track.id} exists` };
}

/** One curve of a new property track: its spec and the value of its one key. */
export type NewTrackCurve = { spec: Omit<PropertyCurve, 'keys'>; value: KeyValue };

/**
 * A new property track (decision 0029 §7 `+ Track`, shared with Record: 0031 D3 / U5): id
 * `<binding>.<prop>` (made unique), bound by `binding`, one clip `[0, duration)` with the property
 * track's default `hold` extrapolation and one key per curve at `at` (numbers: `cubic`, `auto`
 * tangents). The caller picks the channels, the values and the tick.
 */
export function newPropertyTrack(
  asset: TimelineAsset,
  binding: string,
  prop: string,
  curves: readonly NewTrackCurve[],
  at: number,
): { ops: DocOp[]; trackId: string; clipId: string } | { problem: string } {
  const track: TimelineTrack = {
    id: '',
    kind: 'property',
    binding,
    clips: [
      {
        id: '',
        start: 0,
        duration: asset.duration,
        curves: curves.map((c) => ({ ...c.spec, keys: [keyOf(at, c.value)] }) as PropertyCurve),
      },
    ],
  };
  return placeNewTrack(asset, track, `${binding}.${prop}`);
}

/** Ops of a new track for `choice`; a problem text when it cannot be made. */
export function addTrackFromChoice(
  asset: TimelineAsset,
  choice: TrackChoice,
  ctx: AddTrackContext,
): { ops: DocOp[]; trackId: string } | { problem: string } {
  const at = Math.min(
    Math.max(0, snapToDisplayFrame(ctx.playheadTick, ctx.tpf)),
    Math.max(0, asset.duration - ctx.tpf),
  );
  if (hasTrackFor(asset, choice, ctx.binding))
    return { problem: `Already has a track: ${choice.label}` };
  const clip = { id: '', start: 0, duration: asset.duration };
  const channelsOf = (n: number): (number | undefined)[] =>
    n === 0 ? [undefined] : Array.from({ length: n }, (_, i) => i);
  const done = (
    r: { ops: DocOp[]; trackId: string; clipId: string } | { problem: string },
  ): { ops: DocOp[]; trackId: string } | { problem: string } =>
    'problem' in r ? r : { ops: r.ops, trackId: r.trackId };
  if (choice.kind === 'activation') {
    const track: TimelineTrack = {
      id: '',
      kind: 'activation',
      binding: ctx.binding,
      clips: [clip],
    };
    return done(placeNewTrack(asset, track, `${ctx.binding}.activation`));
  }
  if (choice.kind === 'param') {
    const curves = [];
    for (const ch of channelsOf(choice.param.tuple)) {
      const v = paramChannelValue(choice.param, ch);
      if (v === null) return { problem: `param ${choice.param.id} has no value to key` };
      curves.push({ ...(ch === undefined ? {} : { channel: ch }), keys: [keyOf(at, v)] });
    }
    const track: TimelineTrack = {
      id: '',
      kind: 'param',
      param: choice.param.id,
      clips: [{ ...clip, curves }],
    };
    return done(placeNewTrack(asset, track, choice.param.id));
  }
  if (!ctx.entity) return { problem: 'select an entity first' };
  const specs: CurveSpec[] =
    choice.kind === 'transform'
      ? [0, 1, 2].map((channel) => ({ property: choice.property, channel }))
      : channelsOf(choice.channels).map((ch) => ({
          component: choice.component,
          property: choice.property,
          ...(ch === undefined ? {} : { channel: ch }),
        }));
  const curves: NewTrackCurve[] = [];
  for (const s of specs) {
    const v = entityCurveValue(ctx.entity, s);
    if (v === null) return { problem: `${choice.label}: no value on "${ctx.entity.name}"` };
    curves.push({ spec: s as Omit<PropertyCurve, 'keys'>, value: v });
  }
  const prop =
    choice.kind === 'transform' ? choice.property.slice('transform.'.length) : choice.property;
  return done(newPropertyTrack(asset, ctx.binding, prop, curves, at));
}

/**
 * The clipless property track `+ Track` writes for an entity (decision 0036 §1): a bound entity
 * with nothing animated yet. It keeps the entity's row after its last real track goes; nothing
 * else writes one.
 */
export const isEntityPlaceholder = (t: TimelineTrack): boolean =>
  t.kind === 'property' && t.clips.length === 0;

/** Ops adding the placeholder track of the entity bound by `binding` (one undo step). */
export function newEntityTrack(
  asset: TimelineAsset,
  binding: string,
): { ops: DocOp[]; trackId: string } | { problem: string } {
  if (
    asset.tracks.some(
      (t) => isEntityPlaceholder(t) && t.kind === 'property' && t.binding === binding,
    )
  )
    return { problem: `"${binding}" is already in the timeline` };
  const track: TimelineTrack = {
    id: uniqueFileId(asset, idPart(binding) || 'track'),
    kind: 'property',
    binding,
    clips: [],
  };
  const ops = addTrackOps(asset, track);
  return ops ? { ops, trackId: track.id } : { problem: `track ${track.id} exists` };
}

/** The binding name of a binding row (null: any other row). */
export const rowBinding = (row: Row): string | null => (row.kind === 'binding' ? row.label : null);

/**
 * Every track id under a row. With `asset`, a binding row goes by its binding NAME: every track
 * bound to it, the placeholder included, so an empty, unresolved or duplicate-name row has ids too.
 */
export function rowTrackIds(row: Row, asset?: TimelineAsset): string[] {
  const out = new Set<string>();
  const walk = (r: Row): void => {
    if (r.trackId) out.add(r.trackId);
    for (const c of r.clips) out.add(c.trackId);
    for (const c of r.children) walk(c);
  };
  walk(row);
  const name = rowBinding(row);
  if (asset && name !== null)
    for (const t of asset.tracks) if (t.kind !== 'param' && t.binding === name) out.add(t.id);
  return [...out];
}

/** Remove every track under the rows (a binding row: by binding name, placeholder included). */
export function removeRowsOps(asset: TimelineAsset, rows: readonly Row[]): DocOp[] {
  return removeTracksOps(asset, [...new Set(rows.flatMap((r) => rowTrackIds(r, asset)))]);
}

/** Bind the (non-param) tracks to `name` instead. */
export function rebindOps(
  asset: TimelineAsset,
  trackIds: readonly string[],
  name: string,
): DocOp[] {
  const ids = new Set(trackIds);
  return asset.tracks
    .filter((t) => ids.has(t.id) && t.kind !== 'param' && t.binding !== name)
    .map((t) => ({ op: 'set', path: ['tracks', t.id, 'binding'], value: name }));
}

/**
 * Rebind the row's tracks to `name` (0036 §1: by binding name, so empty and unresolved rows work).
 * A placeholder that would land on a binding which has one already is removed instead, so the
 * merged row keeps a single placeholder.
 */
export function rebindRowOps(asset: TimelineAsset, row: Row, name: string): DocOp[] {
  const ids = new Set(rowTrackIds(row, asset));
  let placeholderAtTarget = asset.tracks.some(
    (t) => isEntityPlaceholder(t) && t.kind === 'property' && t.binding === name,
  );
  const ops: DocOp[] = [];
  for (const t of asset.tracks) {
    if (!ids.has(t.id) || t.kind === 'param' || t.binding === name) continue;
    if (isEntityPlaceholder(t)) {
      if (placeholderAtTarget) {
        ops.push({ op: 'remove', path: ['tracks', t.id] });
        continue;
      }
      placeholderAtTarget = true;
    }
    ops.push({ op: 'set', path: ['tracks', t.id, 'binding'], value: name });
  }
  return ops;
}

/** The entity a new track from the selection binds, by name: the selected entity (null: none). */
export function selectedEntity(scene: Scene | null, id: string | null): Entity | null {
  if (!scene || !id) return null;
  return scene.entities.find((e) => e.id === id) ?? null;
}

// ---- keys at the playhead (D2) -----------------------------------------------------------------

/** A curve a key can be added to: its track and its spec (curve without keys). */
export type KeyTarget = { trackId: string; curve: CurveSpec; binding: string | null };

/** The track-list row id a curve of a track shows in (as `buildRows`). */
function curveRowId(t: TimelineTrack, c: AnyCurve): string {
  const ch = c.channel === undefined ? '' : `/ch:${c.channel}`;
  if (t.kind === 'param') return `param:${t.id}${ch}`;
  if (t.kind !== 'property') return '';
  const key =
    'component' in c ? `${c.component}/${c.property}` : (c as { property: string }).property;
  return `binding:${t.binding}/prop:${key}${ch}`;
}

const specOf = (c: AnyCurve): CurveSpec => {
  const spec: Record<string, unknown> = { ...c };
  delete spec['keys'];
  return spec as CurveSpec;
};

/** The curves shown in `row` or under it (a binding row: all its property curves). */
export function rowKeyTargets(asset: TimelineAsset, row: Row): KeyTarget[] {
  // 0036 §6: K on the Scene params row keys nothing (40 param tracks = 40 keys from one press)
  if (row.kind === 'group') return [];
  const out = new Map<string, KeyTarget>();
  for (const t of asset.tracks) {
    if (t.kind !== 'property' && t.kind !== 'param') continue;
    for (const clip of t.clips)
      for (const c of clip.curves as AnyCurve[]) {
        const id = curveRowId(t, c);
        if (id !== row.id && !id.startsWith(`${row.id}/`)) continue;
        const k = `${t.id}\u0000${curveIdOf(c)}`;
        if (!out.has(k))
          out.set(k, {
            trackId: t.id,
            curve: specOf(c),
            binding: t.kind === 'property' ? t.binding : null,
          });
      }
  }
  return [...out.values()];
}

/** The value the curve shows at absolute `tick` (null: no clip there or no keys). */
export function curveValueAt(
  asset: TimelineAsset,
  target: KeyTarget,
  tick: number,
): KeyValue | null {
  const t = asset.tracks.find((x) => x.id === target.trackId);
  if (!t || (t.kind !== 'property' && t.kind !== 'param')) return null;
  const clip = (t.clips as { start: number; duration: number; curves: AnyCurve[] }[]).find(
    (c) => c.start <= tick && tick <= c.start + c.duration,
  );
  const id = curveIdOf(target.curve);
  const curve = clip?.curves.find((c) => curveIdOf(c) === id);
  if (!clip || !curve || curve.keys.length === 0) return null;
  const rel = tick - clip.start;
  const first = curve.keys[0]!;
  if (typeof first.value !== 'number') {
    let v: KeyValue = first.value;
    for (const k of curve.keys) if (k.tick <= rel) v = k.value;
    return v;
  }
  const v = evalCurve(bindCurve(curve.keys, asset.tickResolution), rel);
  return Number.isFinite(v) ? v : null;
}

/**
 * Keys at the playhead on every target (D2) at the frame the picture shows, clamped to the last
 * frame (decision 0031 D1, shared with Record): the curve's value there, else `fallback` (the
 * scene's / param's current value). RB2: `live` (Play: the output's live value) wins over both
 * where it has a value. Targets whose key cannot be added come back in `problems`.
 */
export function addKeysAtPlayhead(
  asset: TimelineAsset,
  tpf: number,
  targets: readonly KeyTarget[],
  playheadTick: number,
  fallback: (t: KeyTarget) => KeyValue | null,
  live?: (t: KeyTarget) => KeyValue | null,
): { ops: DocOp[]; keys: KeyRef[]; problems: string[] } {
  const tick = keyFrameTick(asset, playheadTick, tpf);
  const ops: DocOp[] = [];
  const keys: KeyRef[] = [];
  const problems: string[] = [];
  // UX6 (0035 amendment): outside every clip of a target's track the nearest clip grows (else a new
  // clip) first; the keys of the other targets see the grown clip (`cur`), so it grows once
  let cur = asset;
  for (const target of targets) {
    const ens = ensureClipAt(cur, tpf, target.trackId, tick);
    const doc = ens.ok ? ens.asset : cur;
    const pre = ens.ok ? ens.ops : [];
    const liveValue = live?.(target) ?? null;
    const own = liveValue === null ? curveValueAt(doc, target, tick) : null;
    if (own !== null && typeof own === 'number') {
      // RC2 M1 (0033 U4 a): a key added on a drawn number curve keeps its shape, like Alt+click.
      const kept = shapeKeptKeyOps(
        doc,
        tpf,
        { trackId: target.trackId, curve: curveIdOf(target.curve) },
        tick,
      );
      if (kept.ok) {
        ops.push(...pre, ...kept.ops);
        keys.push(kept.key);
        cur = doc;
        continue;
      }
    }
    const value = liveValue ?? own ?? fallback(target);
    if (value === null) {
      problems.push(`${curveIdOf(target.curve)}: no value to key`);
      continue;
    }
    const r = addKeyOps(doc, tpf, {
      trackId: target.trackId,
      curve: target.curve,
      playheadTick: tick,
      value,
    });
    if (!r.ok) {
      problems.push(r.message);
      continue;
    }
    ops.push(...pre, ...r.ops);
    keys.push(r.key);
    cur = doc;
  }
  return { ops, keys, problems };
}
