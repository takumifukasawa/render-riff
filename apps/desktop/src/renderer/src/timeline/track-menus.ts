/**
 * The `+ Track` pickers' model (AT1, decision 0036 §2 / §3 / §4 / §5). Pure data out, no React:
 * - the toolbar picker: every scene entity (the Hierarchy selection first, the "taken" rule for
 *   entities already in the timeline) and the scene param tree;
 * - the per-row picker: the properties of a binding row's entity, grouped like the Inspector;
 * - search over displayed labels and raw ids (case-insensitive substring, words in any order).
 * Plain data + functions.
 */
import {
  buildIndex,
  roleLabel,
  roleOf,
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
import {
  componentAddresses,
  entityTrackChoices,
  hasTrackFor,
  isKeyableParam,
  type TrackChoice,
} from './edit-tracks';

export const ENTITY_TAKEN_REASON = 'Already in the timeline';
export const TRACK_TAKEN_REASON = 'Already has a track';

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
  /** Stable unique key: the displayed path of the level (`vfx/free-particles`). */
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
 * levels first (by name), then leaves in declared order.
 */
export function paramPickTree(
  params: readonly DeclaredParam[],
  asset: TimelineAsset,
): ParamPickNode[] {
  const used = new Set(asset.tracks.flatMap((t) => (t.kind === 'param' ? [t.param] : [])));
  const root: Trie = { name: '', kids: new Map() };
  let order = 0;
  for (const p of params) {
    if (!isKeyableParam(p)) continue;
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
  const entries = (t: Trie): Entry[] => {
    const out: Entry[] = [];
    for (const kid of t.kids.values()) {
      if (kid.leaf) out.push({ node: leafOf(kid.name, kid.leaf.p), order: kid.leaf.order });
      if (kid.kids.size > 0) {
        const sub = entries(kid);
        if (sub.length === 1) {
          // a level with one child merges with it
          const only = sub[0]!;
          const label = `${kid.name}.${only.node.label}`;
          out.push({ node: { ...only.node, label }, order: only.order });
        } else
          out.push({
            node: {
              kind: 'level',
              key: kid.name,
              label: kid.name,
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
          key: `${prefix}${n.label}`,
          children: withKeys(n.children, `${prefix}${n.label}/`),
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
};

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
    tree = paramPickTree(input.params, input.asset);
    status = tree.length === 0 ? 'none' : 'ready';
  }
  return {
    entities,
    activeEntityId: active?.id ?? null,
    params: { status, message: status === 'ready' ? null : PARAM_MESSAGES[status], tree },
  };
}

// ---- search -----------------------------------------------------------------------------------

export const PATH_SEPARATOR = ' › ';

/** One flat search result (a leaf with its path; levels never appear). */
export type PickResult =
  | {
      kind: 'entity';
      rawId: string;
      label: string;
      path: string[];
      ranges: [number, number][];
      taken: boolean;
      reason?: string;
      entity: EntityPick;
    }
  | {
      kind: 'param';
      rawId: string;
      label: string;
      path: string[];
      ranges: [number, number][];
      taken: boolean;
      reason?: string;
      leaf: ParamPickLeaf;
    };

const words = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w !== '');

/** Case-insensitive range of each word's first hit in `text`; overlapping ranges are merged. */
export function highlightRanges(text: string, ws: readonly string[]): [number, number][] {
  const low = text.toLowerCase();
  const found: [number, number][] = [];
  for (const w of ws) {
    const i = w === '' ? -1 : low.indexOf(w.toLowerCase());
    if (i >= 0) found.push([i, i + w.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of found) {
    const last = out[out.length - 1];
    if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** Every word is a substring of the displayed path or of the raw id (words in any order). */
const matches = (ws: readonly string[], shown: string, raw: string): boolean => {
  const hay = `${shown}\n${raw}`.toLowerCase();
  return ws.every((w) => hay.includes(w));
};

function leavesWithPath(nodes: readonly ParamPickNode[], path: string[] = []): PickResult[] {
  return nodes.flatMap((n): PickResult[] => {
    if (n.kind === 'level') return leavesWithPath(n.children, [...path, n.label]);
    return [
      {
        kind: 'param',
        rawId: n.id,
        label: n.label,
        path: [...path, n.label],
        ranges: [],
        taken: n.taken,
        ...(n.reason ? { reason: n.reason } : {}),
        leaf: n,
      },
    ];
  });
}

/**
 * Search the toolbar picker: entities first (name and id), then param leaves (displayed path and
 * raw dotted id). A blank query returns [] (the tree shows instead). Substring, not fuzzy: param
 * ids are structured (0036 §5).
 */
export function searchTrackPicker(model: TrackPickerModel, query: string): PickResult[] {
  const ws = words(query);
  if (ws.length === 0) return [];
  const out: PickResult[] = [];
  for (const e of model.entities) {
    if (!matches(ws, e.name, e.id)) continue;
    out.push({
      kind: 'entity',
      rawId: e.id,
      label: e.name,
      path: [e.name],
      ranges: highlightRanges(e.name, ws),
      taken: e.taken,
      ...(e.reason ? { reason: e.reason } : {}),
      entity: e,
    });
  }
  for (const r of leavesWithPath(model.params.tree)) {
    const shown = r.path.join(PATH_SEPARATOR);
    if (matches(ws, shown, r.rawId)) out.push({ ...r, ranges: highlightRanges(shown, ws) });
  }
  return out;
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
 * (Position, Rotation, Scale), the primary component under the Inspector's role title, each other
 * component under its registry label (a further component of a type gets ` 2`, ` 3`: the picker
 * needs the difference the Inspector shows by section order), then Activation. Property labels are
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
  const role = roleOf(entity, registry);
  const seen = new Map<string, number>();
  for (const { item: comp, address } of componentAddresses(entity)) {
    const n = seen.get(comp.type) ?? 0;
    seen.set(comp.type, n + 1);
    const def = registry.components.get(comp.type);
    const mine = choices.filter((c) => c.kind === 'component' && c.component === address);
    if (mine.length === 0) continue;
    const title =
      role.kind === 'primary' && role.id === comp.id
        ? roleLabel(registry, entity)
        : `${def?.label ?? comp.type}${n === 0 ? '' : ` ${n + 1}`}`;
    const propLabel = (key: string): string => def?.props?.find((m) => m.key === key)?.label ?? key;
    out.push({
      id: address,
      label: title,
      items: mine.map((c) => item(c, c.kind === 'component' ? propLabel(c.property) : c.label)),
    });
  }
  const act = choices.find((c) => c.kind === 'activation');
  if (act) out.push({ id: 'activation', label: 'Activation', items: [item(act, 'Activation')] });
  return out;
}
