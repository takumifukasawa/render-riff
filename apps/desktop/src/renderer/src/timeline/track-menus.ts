/**
 * The `+ Track` pickers' model (AT1, decision 0036 §2 / §3 / §4 / §5). Pure data out, no React:
 * - the toolbar picker: every scene entity (the Hierarchy selection first, the "taken" rule for
 *   entities already in the timeline) and the scene param tree;
 * - the per-row picker: the properties of a binding row's entity, grouped like the Inspector.
 * The search is the kit TreePicker's (tree-picker-model `filterTree`).
 * Plain data + functions.
 */
import {
  buildIndex,
  traverse,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import {
  createBindingResolver,
  resolveBinding,
  type TimelineAsset,
  type TimelineBindingSource,
} from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import { laneNames } from '../vfx-stack/lane-names';
import { animatableProp } from './animatable-props';
import {
  componentAddresses,
  entityTrackChoices,
  hasTrackFor,
  isKeyableParam,
  type TrackChoice,
} from './edit-tracks';

export const ENTITY_TAKEN_REASON = 'Already in the timeline';
export const TRACK_TAKEN_REASON = 'Already has a track';
export const AUDIO_TAKEN_REASON = 'Already has audio';

// ---- entities ---------------------------------------------------------------------------------

/** One entity line of the toolbar picker. */
export type EntityPick = {
  id: string;
  name: string;
  /** Hierarchy depth (0 for the selection block: it is listed flat on top). */
  depth: number;
  /** In the Hierarchy selection (these come first; the first one is the active item). */
  selected: boolean;
  /** Some binding of the timeline already names it ("Already in the timeline"). */
  taken: boolean;
  reason?: string;
};

/**
 * Every entity of the (authored) scene: the Hierarchy selection first in hierarchy order, flat; the
 * others after it in hierarchy order with their depth. Taken: a binding of the timeline resolves to
 * its id through `director` (table first, then name), or an unresolved duplicate-name binding
 * equals its name (0036 §2: two entities named `Cube` both show, adding one takes both).
 */
export function entityPicks(
  scene: Scene,
  selectedIds: readonly string[],
  asset: TimelineAsset,
  director?: TimelineBindingSource,
): EntityPick[] {
  const index = buildIndex(scene);
  const resolver = createBindingResolver(scene, director);
  const boundIds = new Set<string>();
  const unresolved = new Set<string>();
  for (const t of asset.tracks) {
    if (t.kind === 'param') continue;
    const res = resolveBinding(resolver, t.binding);
    if (res.entity !== null) boundIds.add(res.entity);
    else unresolved.add(t.binding);
  }
  const isTaken = (e: Entity): boolean =>
    boundIds.has(e.id) || (unresolved.has(e.name) && resolver.byName.get(e.name) === null);
  const pick = (e: Entity, depth: number, selected: boolean): EntityPick => {
    const taken = isTaken(e);
    return {
      id: e.id,
      name: e.name,
      depth,
      selected,
      taken,
      ...(taken ? { reason: ENTITY_TAKEN_REASON } : {}),
    };
  };
  // depth by walking the parent chain (traverse yields parents first)
  const depths = new Map<string, number>();
  const ordered = traverse(index);
  for (const e of ordered)
    depths.set(e.id, e.parent !== null && depths.has(e.parent) ? depths.get(e.parent)! + 1 : 0);
  const sel = new Set(selectedIds.filter((id) => index.byId.has(id)));
  return [
    ...ordered.filter((e) => sel.has(e.id)).map((e) => pick(e, 0, true)),
    ...ordered.filter((e) => !sel.has(e.id)).map((e) => pick(e, depths.get(e.id) ?? 0, false)),
  ];
}

// ---- scene params -----------------------------------------------------------------------------

export type ParamPickLeaf = {
  kind: 'leaf';
  /** The raw dotted param id. */
  id: string;
  /** Displayed (possibly merged) label: `opacity`, `camera.fov`. */
  label: string;
  choice: TrackChoice;
  taken: boolean;
  reason?: string;
};
export type ParamPickLevel = {
  kind: 'level';
  /** Stable unique key: the id path of the level (`vfx/free-particles`), also when it shows a name. */
  key: string;
  label: string;
  children: ParamPickNode[];
};
export type ParamPickNode = ParamPickLeaf | ParamPickLevel;

type Trie = { name: string; leaf?: { p: DeclaredParam; order: number }; kids: Map<string, Trie> };

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The keyable declared params as a tree split at `.` (0036 §4). A level with one child merges with
 * it (`camera.fov`); an id that is both a leaf and a prefix shows both side by side; siblings:
 * levels first (by name), then leaves in declared order. `names` (U11): entity id -> the name shown
 * for it in `vfx.<entity id>.*`; keys and param ids keep the id.
 */
export function paramPickTree(
  params: readonly DeclaredParam[],
  asset: Pick<TimelineAsset, 'tracks'>,
  names: ReadonlyMap<string, string> = new Map(),
): ParamPickNode[] {
  // FU3: a param with a second id is offered once, and taken by a track on either id
  const aliasOf = new Map(params.flatMap((p) => (p.aliasOf ? [[p.id, p.aliasOf] as const] : [])));
  const used = new Set(
    asset.tracks.flatMap((t) => (t.kind === 'param' ? [aliasOf.get(t.param) ?? t.param] : [])),
  );
  const root: Trie = { name: '', kids: new Map() };
  let order = 0;
  for (const p of params) {
    if (p.aliasOf !== undefined || !isKeyableParam(p)) continue;
    let node = root;
    for (const seg of p.id.split('.')) {
      let next = node.kids.get(seg);
      if (!next) {
        next = { name: seg, kids: new Map() };
        node.kids.set(seg, next);
      }
      node = next;
    }
    node.leaf = { p, order: order++ };
  }

  type Entry = { node: ParamPickNode; order: number };
  const leafOf = (label: string, p: DeclaredParam): ParamPickLeaf => {
    const taken = used.has(p.id);
    return {
      kind: 'leaf',
      id: p.id,
      label,
      choice: { id: `param:${p.id}`, label: p.id, kind: 'param', param: p },
      taken,
      ...(taken ? { reason: TRACK_TAKEN_REASON } : {}),
    };
  };
  const entries = (t: Trie, ofVfx = false): Entry[] => {
    const out: Entry[] = [];
    for (const kid of t.kids.values()) {
      const shown = (ofVfx && names.get(kid.name)) || kid.name;
      if (kid.leaf) out.push({ node: leafOf(kid.name, kid.leaf.p), order: kid.leaf.order });
      if (kid.kids.size > 0) {
        const sub = entries(kid, t === root && kid.name === 'vfx');
        if (sub.length === 1) {
          // a level with one child merges with it
          const only = sub[0]!;
          const label = `${shown}.${only.node.label}`;
          const node =
            only.node.kind === 'level'
              ? { ...only.node, label, key: `${kid.name}.${only.node.key}` }
              : { ...only.node, label };
          out.push({ node, order: only.order });
        } else
          out.push({
            node: {
              kind: 'level',
              key: kid.name,
              label: shown,
              children: sub.map((e) => e.node),
            },
            order: -1,
          });
      }
    }
    const levels = out
      .filter((e) => e.node.kind === 'level')
      .sort((a, b) => byName(a.node.label, b.node.label));
    const leaves = out.filter((e) => e.node.kind === 'leaf').sort((a, b) => a.order - b.order);
    return [...levels, ...leaves];
  };
  return withKeys(entries(root).map((e) => e.node));
}

/** Level keys as full paths (`vfx/free-particles`), so each stays unique and stable. */
function withKeys(nodes: ParamPickNode[], prefix = ''): ParamPickNode[] {
  return nodes.map((n) =>
    n.kind === 'leaf'
      ? n
      : {
          ...n,
          key: `${prefix}${n.key}`,
          children: withKeys(n.children, `${prefix}${n.key}/`),
        },
  );
}

// ---- the toolbar picker -----------------------------------------------------------------------

export type ParamsStatus = 'asking' | 'no-output' | 'none' | 'ready';

export type TrackPickerInput = {
  scene: Scene;
  /** The Hierarchy selection (entity ids). */
  selectedIds: readonly string[];
  asset: TimelineAsset;
  /** The director the panel resolves bindings through. */
  director?: TimelineBindingSource;
  /** `params.declared`; null = the output has not answered. */
  params: readonly DeclaredParam[] | null;
  /** An output is linked (false: "Start the output to list scene params"). */
  outputLinked: boolean;
};

export type TrackPickerModel = {
  entities: EntityPick[];
  /** The entity Enter adds on open (the first selected one), or null. */
  activeEntityId: string | null;
  params: { status: ParamsStatus; message: string | null; tree: ParamPickNode[] };
  /** The `Audio` leaf (0037 §2.2; null: not offered). */
  audio: AudioPick | null;
};

// ---- audio (F2 slice C) -----------------------------------------------------------------------

/** The toolbar picker's `Audio` leaf: one audio file per timeline ("Already has audio" when set). */
export type AudioPick = { taken: boolean; reason?: string };

/**
 * Decision 0037 §2.2: `+ Track` always offers `Audio`; it is disabled with "Already has audio"
 * while the timeline has `audio` (one audio file per timeline; Replace is on the Audio row).
 */
export const audioPick = (asset: TimelineAsset): AudioPick =>
  asset.audio ? { taken: true, reason: AUDIO_TAKEN_REASON } : { taken: false };

const PARAM_MESSAGES: Record<Exclude<ParamsStatus, 'ready'>, string> = {
  asking: 'Asking the output…',
  'no-output': 'Start the output to list scene params',
  none: 'No keyable params',
};

export function trackPickerModel(input: TrackPickerInput): TrackPickerModel {
  const entities = entityPicks(input.scene, input.selectedIds, input.asset, input.director);
  const active = entities.find((e) => e.selected) ?? null;
  let status: ParamsStatus;
  let tree: ParamPickNode[] = [];
  if (input.params === null) status = input.outputLinked ? 'asking' : 'no-output';
  else {
    tree = paramPickTree(input.params, input.asset, laneNames(input.scene));
    status = tree.length === 0 ? 'none' : 'ready';
  }
  return {
    entities,
    activeEntityId: active?.id ?? null,
    params: { status, message: status === 'ready' ? null : PARAM_MESSAGES[status], tree },
    audio: audioPick(input.asset),
  };
}

// ---- a binding row's properties ---------------------------------------------------------------

export type BindingTrackItem = {
  choice: TrackChoice;
  /** The Inspector's property label (no group prefix). */
  label: string;
  /** UX2: the binding already has a track for it (kept in place, disabled). */
  taken: boolean;
  reason?: string;
};
export type BindingTrackGroup = { id: string; label: string; items: BindingTrackItem[] };

/**
 * The property list of a binding row's entity (0036 §3), grouped like the Inspector: Transform
 * (Position, Rotation, Scale), each component under its registry label, the primary one included
 * (a further component of a type gets ` 2`, ` 3`: the picker needs the difference the Inspector
 * shows by section order), then Activation. `<group> <property>` is the created row's label. Property labels are
 * the registry's. `binding` is the row's binding name (taken items go by it, not by the entity name).
 */
export function bindingTrackGroups(
  entity: Entity,
  registry: SceneRegistry,
  asset: TimelineAsset,
  binding: string,
): BindingTrackGroup[] {
  const choices = entityTrackChoices(entity, registry);
  const item = (c: TrackChoice, label: string): BindingTrackItem => {
    const taken = hasTrackFor(asset, c, binding);
    return { choice: c, label, taken, ...(taken ? { reason: TRACK_TAKEN_REASON } : {}) };
  };
  const out: BindingTrackGroup[] = [];
  const transform = choices.filter((c) => c.kind === 'transform');
  out.push({
    id: 'transform',
    label: 'Transform',
    items: transform.map((c) => item(c, c.label)),
  });
  const seen = new Map<string, number>();
  for (const { item: comp, address } of componentAddresses(entity)) {
    const n = seen.get(comp.type) ?? 0;
    seen.set(comp.type, n + 1);
    const def = registry.components.get(comp.type);
    const mine = choices.filter((c) => c.kind === 'component' && c.component === address);
    if (mine.length === 0) continue;
    // RA1 (review S4): the label the created rows carry (componentPropLabel), as the Inspector's section
    const title = `${def?.label ?? comp.type}${n === 0 ? '' : ` ${n + 1}`}`;
    const propLabel = (key: string): string => animatableProp(registry, comp, key)?.label ?? key;
    out.push({
      id: address,
      label: title,
      items: mine.map((c) => item(c, c.kind === 'component' ? propLabel(c.property) : c.label)),
    });
  }
  const act = choices.find((c) => c.kind === 'activation');
  if (act) out.push({ id: 'activation', label: 'Activation', items: [item(act, 'Activation')] });
  const events = eventsTrackGroup(entity, asset, binding);
  if (events) out.push(events);
  return out;
}

/** The `Events` leaf's choice (0037 §5.1). */
export const EVENTS_CHOICE: TrackChoice = { id: 'events', label: 'Events', kind: 'event' };

/**
 * CA7 (decision 0037 §5.1): the `Events` group after Activation: one event track per binding
 * ("Already has a track" once the binding has one).
 */
export function eventsTrackGroup(
  _entity: Entity,
  asset: TimelineAsset,
  binding: string,
): BindingTrackGroup | null {
  const taken = hasTrackFor(asset, EVENTS_CHOICE, binding);
  return {
    id: 'events',
    label: 'Events',
    items: [
      {
        choice: EVENTS_CHOICE,
        label: 'Events',
        taken,
        ...(taken ? { reason: TRACK_TAKEN_REASON } : {}),
      },
    ],
  };
}
