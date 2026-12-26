/**
 * Timeline panel view model, track list rows (decision 0029 §7, §8 D1 / D4). UE Sequencer-like:
 * one row per binding (entity) holding its property / activation / event tracks as child rows;
 * property rows hold one child row per channel; param tracks sit under one "Scene params" row
 * (`group`, 0036 §4; a property track without clips is an empty binding row, 0036 §1). A row's
 * `keys` / `clips` are the union of its descendants' (sorted by tick), drawn when the row is a
 * leaf or collapsed (`FlatRow.drawKeys` / `drawClips`, CE2). `problem` marks rows the panel shows red.
 * Plain data + functions; `createRowsMemo` / `createFlattenMemo` keep results by input identity.
 */
import {
  createBindingResolver,
  resolveBinding,
  speedMilliOf,
  timelineTicksOf,
  type ClipBase,
  type ClipLoop,
  type Interpolation,
  type PropertyCurve,
  type TimelineAsset,
  type TimelineBindingSource,
  type TimelineTrack,
} from '@render-riff/timeline';
import {
  sceneRegistry,
  takesMaterial,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import { animatableProp } from './animatable-props';
import { keyGlyphs, type KeyGlyph } from './key-glyph';

export type RowKind =
  'binding' | 'group' | 'property' | 'channel' | 'param' | 'activation' | 'event';

/** The id of the "Scene params" row holding every param track (0036 §4). */
export const SCENE_PARAMS_ROW_ID = 'params';

/**
 * `unresolved`: the binding / component / curve target does not exist; `duplicate-name`: several
 * entities share the binding name (0029 D4); `unsupported`: the backend does not declare the param.
 */
export type RowProblemKind = 'unresolved' | 'duplicate-name' | 'unsupported';
export type RowProblem = { kind: RowProblemKind; message: string };

/**
 * One key (or event marker). `tick` is absolute. Selection identity is `id` =
 * `<track>/<clip>/<curve>/<relative tick>` (0029 §7).
 */
export type RowKey = {
  id: string;
  kind: 'key' | 'marker';
  tick: number;
  trackId: string;
  clipId: string | null;
  /** `<property>:<channel>` of the curve, '' for markers. */
  curve: string;
  /** Index into the curve's keys (or the track's markers). */
  index: number;
  interpolation: Interpolation | null;
  /** RC6: the Dope glyph of the left half (the segment entered) and the right half (the one left). */
  glyphLeft: KeyGlyph;
  glyphRight: KeyGlyph;
  /** CA7: an event marker's id and event name (absent on keys). */
  markerId?: string;
  event?: string;
  /**
   * LS2a: the key's clip-local tick when the clip has speed / loop (`tick` is then
   * `start + u / speed`, possibly fractional); absent = `tick - clip start`.
   */
  localTick?: number;
};

export type RowClip = {
  id: string;
  trackId: string;
  start: number;
  duration: number;
  /** Ease ticks (0 = none). */
  easeIn: number;
  easeOut: number;
  /** Effective (defaults applied). */
  preExtrapolation: 'hold' | 'none';
  postExtrapolation: 'hold' | 'none';
  /** LS2a: loop cycle length in timeline ticks (`loop.ticks / speed`, may be fractional); 0 = no loop. */
  cycleTicks: number;
  /** LS2a: playback speed (1 = none). */
  speed: number;
};

export type Row = {
  id: string;
  kind: RowKind;
  label: string;
  depth: number;
  /** The owning track for track-level rows (activation, event, param, and property tracks' leaf), else null. */
  trackId: string | null;
  /** Binding rows: resolved entity (null when unresolved / no scene). */
  entityId: string | null;
  entityName: string | null;
  problem: RowProblem | null;
  children: Row[];
  /** Own keys for leaves, the union of descendants' otherwise; sorted by tick. */
  keys: RowKey[];
  /**
   * LS2a (Q-LS2 a): keys of later loop cycles, drawn faint and snapped to, never hit / selected
   * (kept out of `keys` so no selection path sees them); sorted by tick.
   */
  ghosts: RowKey[];
  clips: RowClip[];
};

export type RowsInput = {
  asset: TimelineAsset;
  /** The scene the bindings resolve in (null = unknown: no binding problems are reported). */
  scene: Scene | null;
  director?: TimelineBindingSource;
  /** Declared param ids from the output (null = not known yet: no param problems). */
  declaredParams: ReadonlySet<string> | null;
  /** The colours (channels r g b a), never by name: param ids and mesh curves (colour-curves.ts). */
  colorParams?: ReadonlySet<string> | null;
  /** Where component prop kinds come from (default: the app-wide `sceneRegistry`). */
  registry?: SceneRegistry;
};

const TRANSFORM_LABEL: Record<string, string> = {
  'transform.t': 'Position',
  'transform.r': 'Rotation',
  'transform.s': 'Scale',
};
const XYZ = ['x', 'y', 'z', 'w'];

const RGBA = ['r', 'g', 'b', 'a'];

/**
 * Whether a property curve addresses a component prop whose declared kind is `color` (the
 * registry's prop metadata, never the name). Transform curves and props without metadata are not.
 */
export function isColorPropCurve(
  c: { component?: string; property?: string },
  registry: SceneRegistry = sceneRegistry,
): boolean {
  if (c.component === undefined || c.property === undefined) return false;
  const hash = c.component.lastIndexOf('#');
  const type = hash < 0 ? c.component : c.component.slice(0, hash);
  return animatableProp(registry, { type }, c.property)?.color === true;
}

/** A property curve in the set `colorParams` (a param id has no `/`). */
export const colourCurveKey = (trackId: string, component: string, property: string): string =>
  `${trackId}/${component}/${property}`;

/** `isColorPropCurve`, or a mesh's curve in the set (colour-curves.ts `meshColourCurves`). */
export const isColourCurve = (
  trackId: string,
  c: { component?: string; property?: string },
  colorParams: ReadonlySet<string> | null | undefined,
  registry?: SceneRegistry,
): boolean =>
  isColorPropCurve(c, registry) ||
  !!colorParams?.has(colourCurveKey(trackId, c.component ?? '', c.property ?? ''));

/** The label of a channel row / curve letter: x y z w, or r g b a for a colour value. */
export const channelLabel = (c: number | undefined, color = false): string =>
  c === undefined ? 'value' : ((color ? RGBA : XYZ)[c] ?? `[${c}]`);

function effExtrap(v: 'hold' | 'none' | undefined, def: 'hold' | 'none'): 'hold' | 'none' {
  return v ?? def;
}

type RowSourceClip = ClipBase & {
  easeIn?: { ticks: number };
  easeOut?: { ticks: number };
  speed?: number;
  loop?: ClipLoop;
};

function toClip(trackId: string, c: RowSourceClip, def: 'hold' | 'none'): RowClip {
  return {
    id: c.id,
    trackId,
    start: c.start,
    duration: c.duration,
    easeIn: c.easeIn?.ticks ?? 0,
    easeOut: c.easeOut?.ticks ?? 0,
    preExtrapolation: effExtrap(c.preExtrapolation, def),
    postExtrapolation: effExtrap(c.postExtrapolation, def),
    cycleTicks: c.loop ? timelineTicksOf(c, c.loop.ticks) : 0,
    speed: speedMilliOf(c) / 1000,
  };
}

/** Ghost keys of one curve beyond this count are not built (a 1-tick loop over a long clip). */
export const MAX_GHOSTS_PER_CURVE = 20_000;

/**
 * LS2a: the drawn keys of one curve of a clip. A clip without speed / loop: every key at
 * `start + tick` (unchanged). With speed: `start + u / speed`. With a loop: first-cycle keys
 * (`u <= loop.ticks`) are keys; keys of cycles 1.. with `u < loop.ticks` and a position before
 * the clip end are ghosts (ids suffixed `#<cycle>`); keys past `loop.ticks` are not drawn.
 */
function pushCurveKeys(
  clip: RowSourceClip,
  curveKeys: readonly { tick: number; interpolation: Interpolation }[],
  make: (tick: number, i: number) => RowKey,
  leaf: Row,
): void {
  const retimed = clip.loop !== undefined || speedMilliOf(clip) !== 1000;
  if (!retimed) {
    curveKeys.forEach((k, i) => leaf.keys.push(make(clip.start + k.tick, i)));
    return;
  }
  const L = clip.loop?.ticks ?? Infinity;
  curveKeys.forEach((k, i) => {
    if (k.tick < 0 || k.tick > L) return;
    leaf.keys.push({
      ...make(clip.start + timelineTicksOf(clip, k.tick), i),
      localTick: k.tick,
    });
  });
  if (!clip.loop) return;
  // only keys inside [0, L) repeat; none: nothing to ghost, so no cycle is walked (LSR)
  const ghostable: number[] = [];
  curveKeys.forEach((k, i) => {
    if (k.tick >= 0 && k.tick < L) ghostable.push(i);
  });
  if (ghostable.length === 0) return;
  let built = 0;
  // every cycle builds at least its first ghostable key (u = 0 cycles start inside the clip), so
  // the cap also bounds the walk; the extra `n` bound covers cycles whose keys all fall past the end
  for (let n = 1; n <= MAX_GHOSTS_PER_CURVE && timelineTicksOf(clip, 0, n) < clip.duration; n++) {
    for (const i of ghostable) {
      const rel = timelineTicksOf(clip, curveKeys[i]!.tick, n);
      if (rel >= clip.duration) break;
      const g = make(clip.start + rel, i);
      leaf.ghosts.push({ ...g, id: `${g.id}#${n}`, localTick: curveKeys[i]!.tick });
      if (++built >= MAX_GHOSTS_PER_CURVE) return;
    }
  }
}

/** RC6: the glyph halves of a key from the previous key's interpolation (null: the first key) and its own. */
function glyphsOf(
  prev: Interpolation | null,
  own: Interpolation,
): Pick<RowKey, 'glyphLeft' | 'glyphRight'> {
  const g = keyGlyphs(prev, own);
  return { glyphLeft: g.left, glyphRight: g.right };
}

const byTick = (a: RowKey, b: RowKey): number => a.tick - b.tick;
const byStart = (a: RowClip, b: RowClip): number => a.start - b.start;

function dedupeClips(clips: RowClip[]): RowClip[] {
  const seen = new Set<string>();
  const out: RowClip[] = [];
  for (const c of clips) {
    const k = `${c.trackId}/${c.id}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(c);
    }
  }
  return out.sort(byStart);
}

function makeRow(
  id: string,
  kind: RowKind,
  label: string,
  problem: RowProblem | null,
  trackId: string | null,
): Row {
  return {
    id,
    kind,
    label,
    depth: 0,
    trackId,
    entityId: null,
    entityName: null,
    problem,
    children: [],
    keys: [],
    ghosts: [],
    clips: [],
  };
}

/** Union keys / clips from the children and set depths. */
function finish(row: Row, depth: number): void {
  row.depth = depth;
  if (row.children.length === 0) {
    row.keys.sort(byTick);
    row.ghosts.sort(byTick);
    row.clips = dedupeClips(row.clips);
    return;
  }
  const keys: RowKey[] = [];
  const ghosts: RowKey[] = [];
  const clips: RowClip[] = [];
  for (const c of row.children) {
    finish(c, depth + 1);
    keys.push(...c.keys);
    ghosts.push(...c.ghosts);
    clips.push(...c.clips);
  }
  row.keys = keys.sort(byTick);
  row.ghosts = ghosts.sort(byTick);
  row.clips = dedupeClips(clips);
}

function inherit(row: Row, problem: RowProblem | null): void {
  if (!problem) return;
  row.problem ??= problem;
  for (const c of row.children) inherit(c, problem);
}

/** `<type id>[#n]` -> true when the entity has that component. */
function hasComponent(e: Entity, address: string): boolean {
  const hash = address.lastIndexOf('#');
  const type = hash < 0 ? address : address.slice(0, hash);
  const n = hash < 0 ? 0 : Number(address.slice(hash + 1));
  let seen = 0;
  for (const c of e.components) if (c.type === type && seen++ === n) return true;
  return false;
}

type PropInfo = { key: string; label: string; component: string | null };

/**
 * The Inspector's name of a component prop: `<Component label>[ n] <Prop label>` (second and later of a type: `<title> 2`, `<title> 3`, as the Inspector / AT1)
 * (`Spin 2 Speed`); an unknown type / prop keeps the raw `<address> <key>`.
 */
export function componentPropLabel(
  address: string,
  property: string,
  registry: SceneRegistry = sceneRegistry,
): string {
  const hash = address.lastIndexOf('#');
  const type = hash < 0 ? address : address.slice(0, hash);
  const def = registry.components.get(type);
  // M2b-3: a param of the entity's material: its name (which material is the entity's matter)
  const label =
    animatableProp(registry, { type }, property)?.label ??
    (takesMaterial(type) ? /^params\.([^.]+)$/.exec(property)?.[1] : undefined);
  return def && label
    ? `${def.label}${hash < 0 ? '' : ` ${Number(address.slice(hash + 1)) + 1}`} ${label}`
    : `${address} ${property}`;
}

function propInfo(c: PropertyCurve, registry?: SceneRegistry): PropInfo {
  if ('component' in c) {
    return {
      key: `${c.component}/${c.property}`,
      label: componentPropLabel(c.component, c.property, registry),
      component: c.component,
    };
  }
  return { key: c.property, label: TRANSFORM_LABEL[c.property] ?? c.property, component: null };
}

/**
 * The name of one curve as the rows show it: `Position x`, `light intensity`, `post.bloom r`
 * (the property row label plus the channel letter; colour by declared type, never by name).
 */
export function curveRowLabel(
  track: TimelineTrack,
  curve: PropertyCurve | { channel?: number },
  colorParams?: ReadonlySet<string> | null,
  registry?: SceneRegistry,
): string {
  if (track.kind === 'param') {
    const letter =
      curve.channel === undefined
        ? ''
        : channelLabel(curve.channel, !!colorParams?.has(track.param));
    return letter ? `${track.param} ${letter}` : track.param;
  }
  if (!('property' in curve)) return track.id;
  const label = propInfo(curve, registry).label;
  return curve.channel === undefined
    ? label
    : `${label} ${channelLabel(curve.channel, isColourCurve(track.id, curve, colorParams, registry))}`;
}

/** Build the row tree (roots in first-appearance order of the bindings / params). */
export function buildRows(input: RowsInput): Row[] {
  const { asset, scene, director, declaredParams, colorParams, registry } = input;
  const resolver = scene ? createBindingResolver(scene, director) : null;
  const roots: Row[] = [];
  const bindingRows = new Map<string, Row>();
  let paramsRow: Row | null = null;

  const bindingRow = (name: string): Row => {
    let r = bindingRows.get(name);
    if (r) return r;
    let problem: RowProblem | null = null;
    let entityId: string | null = null;
    if (resolver) {
      const res = resolveBinding(resolver, name);
      entityId = res.entity;
      if (res.entity === null && res.problem !== null) {
        const dup =
          !Object.prototype.hasOwnProperty.call(resolver.table, name) &&
          resolver.byName.get(name) === null;
        problem = { kind: dup ? 'duplicate-name' : 'unresolved', message: res.problem };
      }
    }
    r = makeRow(`binding:${name}`, 'binding', name, problem, null);
    r.entityId = entityId;
    r.entityName = entityId && resolver ? (resolver.entities.get(entityId)?.name ?? null) : null;
    bindingRows.set(name, r);
    roots.push(r);
    return r;
  };

  const addTrack = (t: TimelineTrack): void => {
    if (t.kind === 'param') {
      const problem: RowProblem | null =
        declaredParams && !declaredParams.has(t.param)
          ? { kind: 'unsupported', message: `param "${t.param}" is not declared by the output` }
          : null;
      const row = makeRow(`param:${t.id}`, 'param', t.param, problem, t.id);
      const channels = new Map<number | undefined, Row>();
      for (const clip of t.clips) {
        const rc = toClip(t.id, clip, 'none');
        for (const curve of clip.curves) {
          const hasCh = curve.channel !== undefined;
          let leaf = hasCh ? channels.get(curve.channel) : row;
          if (!leaf) {
            leaf = makeRow(
              `${row.id}/ch:${curve.channel}`,
              'channel',
              channelLabel(curve.channel, !!colorParams?.has(t.param)),
              problem,
              t.id,
            );
            channels.set(curve.channel, leaf);
          }
          leaf.clips.push(rc);
          pushCurveKeys(
            clip,
            curve.keys,
            (tick, i) => ({
              id: `${t.id}/${clip.id}/${curve.channel ?? ''}/${curve.keys[i]!.tick}`,
              kind: 'key',
              tick,
              trackId: t.id,
              clipId: clip.id,
              curve: `:${curve.channel ?? ''}`,
              index: i,
              interpolation: curve.keys[i]!.interpolation,
              ...glyphsOf(curve.keys[i - 1]?.interpolation ?? null, curve.keys[i]!.interpolation),
            }),
            leaf,
          );
        }
        if (clip.curves.length === 0) row.clips.push(rc);
      }
      row.children = [...channels.entries()]
        .sort((a, b) => (a[0] ?? -1) - (b[0] ?? -1))
        .map(([, r]) => r);
      if (!paramsRow) {
        paramsRow = makeRow(SCENE_PARAMS_ROW_ID, 'group', 'Scene params', null, null);
        roots.push(paramsRow);
      }
      paramsRow.children.push(row);
      return;
    }

    const parent = bindingRow(t.binding);
    if (t.kind === 'activation') {
      const row = makeRow(
        `${parent.id}/activation:${t.id}`,
        'activation',
        'Activation',
        null,
        t.id,
      );
      for (const c of t.clips) row.clips.push(toClip(t.id, c, 'none'));
      parent.children.push(row);
    } else if (t.kind === 'event') {
      const row = makeRow(`${parent.id}/event:${t.id}`, 'event', 'Events', null, t.id);
      t.markers.forEach((m, i) =>
        row.keys.push({
          id: `${t.id}//${m.id}`,
          kind: 'marker',
          tick: m.tick,
          trackId: t.id,
          clipId: null,
          curve: '',
          index: i,
          interpolation: null,
          glyphLeft: 'diamond',
          glyphRight: 'diamond',
          markerId: m.id,
          event: m.event,
        }),
      );
      parent.children.push(row);
    } else {
      const props = new Map<
        string,
        { info: PropInfo; row: Row; channels: Map<number | undefined, Row> }
      >();
      const entity =
        parent.entityId && resolver ? resolver.entities.get(parent.entityId) : undefined;
      for (const clip of t.clips) {
        const rc = toClip(t.id, clip, 'hold');
        for (const curve of clip.curves) {
          const info = propInfo(curve, registry);
          const pid = `${parent.id}/prop:${info.key}`;
          let p = props.get(pid);
          if (!p) {
            const problem: RowProblem | null =
              info.component && entity && !hasComponent(entity, info.component)
                ? {
                    kind: 'unresolved',
                    message: `entity "${entity.name}" has no component ${info.component}`,
                  }
                : null;
            p = {
              info,
              row: makeRow(pid, 'property', info.label, problem, t.id),
              channels: new Map(),
            };
            props.set(pid, p);
            parent.children.push(p.row);
          }
          let leaf = p.row;
          if (curve.channel !== undefined) {
            let ch = p.channels.get(curve.channel);
            if (!ch) {
              ch = makeRow(
                `${pid}/ch:${curve.channel}`,
                'channel',
                channelLabel(curve.channel, isColourCurve(t.id, curve, colorParams, registry)),
                p.row.problem,
                t.id,
              );
              p.channels.set(curve.channel, ch);
            }
            leaf = ch;
          }
          leaf.clips.push(rc);
          const cid = `${p.info.key}:${curve.channel ?? ''}`;
          pushCurveKeys(
            clip,
            curve.keys,
            (tick, i) => ({
              id: `${t.id}/${clip.id}/${cid}/${curve.keys[i]!.tick}`,
              kind: 'key',
              tick,
              trackId: t.id,
              clipId: clip.id,
              curve: cid,
              index: i,
              interpolation: curve.keys[i]!.interpolation,
              ...glyphsOf(curve.keys[i - 1]?.interpolation ?? null, curve.keys[i]!.interpolation),
            }),
            leaf,
          );
        }
      }
      for (const p of props.values())
        p.row.children = [...p.channels.entries()]
          .sort((a, b) => (a[0] ?? -1) - (b[0] ?? -1))
          .map(([, r]) => r);
    }
  };

  for (const t of asset.tracks) addTrack(t);
  for (const r of roots) {
    inherit(r, r.problem);
    finish(r, 0);
  }
  return roots;
}

/** A row as laid out in the track list: `index` = line number from the top. */
export type FlatRow = {
  row: Row;
  index: number;
  expanded: boolean;
  hasChildren: boolean;
  /**
   * What the lane draws (and hits) on this row (CE2, decision 0033 U2 a). Leaf and collapsed rows:
   * clips and keys (a collapsed row: the union of its children's). A property / param row with
   * channel rows keeps its one clip bar while expanded, without keys. A channel row draws only its
   * keys over a tint of its clip range: a press on the tint is a marquee, never a clip gesture.
   * Expanded binding rows draw nothing.
   */
  drawClips: boolean;
  drawKeys: boolean;
  /** Faint clip range under the keys of a channel row. */
  drawTint: boolean;
  hitClips: boolean;
  hitKeys: boolean;
};

/** The draw / hit flags of a row (see `FlatRow`). */
function rowFlags(
  row: Row,
  expanded: boolean,
): Pick<FlatRow, 'drawClips' | 'drawKeys' | 'drawTint' | 'hitClips' | 'hitKeys'> {
  if (row.kind === 'channel')
    return { drawClips: false, drawKeys: true, drawTint: true, hitClips: false, hitKeys: true };
  const clips = !expanded || row.kind === 'property' || row.kind === 'param';
  const keys = !expanded;
  return { drawClips: clips, drawKeys: keys, drawTint: false, hitClips: clips, hitKeys: keys };
}

/** Visible rows in order; `collapsed` holds the ids of collapsed rows. */
export function flattenRows(roots: readonly Row[], collapsed: ReadonlySet<string>): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (r: Row): void => {
    const hasChildren = r.children.length > 0;
    const expanded = hasChildren && !collapsed.has(r.id);
    out.push({ row: r, index: out.length, expanded, hasChildren, ...rowFlags(r, expanded) });
    if (expanded) for (const c of r.children) walk(c);
  };
  for (const r of roots) walk(r);
  return out;
}

const sameInput = (a: RowsInput, b: RowsInput): boolean =>
  a.asset === b.asset &&
  a.scene === b.scene &&
  a.director === b.director &&
  a.declaredParams === b.declaredParams &&
  a.colorParams === b.colorParams &&
  a.registry === b.registry;

/** `buildRows` that returns the previous tree while the input objects are identical. */
export function createRowsMemo(): (input: RowsInput) => Row[] {
  let lastIn: RowsInput | null = null;
  let lastOut: Row[] = [];
  return (input) => {
    if (lastIn && sameInput(lastIn, input)) return lastOut;
    lastIn = input;
    lastOut = buildRows(input);
    return lastOut;
  };
}

/** `flattenRows` that returns the previous list while the roots and the collapsed set are identical. */
export function createFlattenMemo(): (
  roots: readonly Row[],
  collapsed: ReadonlySet<string>,
) => FlatRow[] {
  let lastRoots: readonly Row[] | null = null;
  let lastCollapsed: ReadonlySet<string> | null = null;
  let lastOut: FlatRow[] = [];
  return (roots, collapsed) => {
    if (lastRoots === roots && lastCollapsed === collapsed) return lastOut;
    lastRoots = roots;
    lastCollapsed = collapsed;
    lastOut = flattenRows(roots, collapsed);
    return lastOut;
  };
}
