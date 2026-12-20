/**
 * AT4 (decision 0036 §2 / §3 / §4): the `+ Track` pickers' models (track-menus.ts) as kit
 * `TreePicker` nodes, and the picked id back to what it adds.
 *
 * - Toolbar picker: "Entities" (every authored entity; the Hierarchy selection first, flat, then the
 *   rest with their Hierarchy indent) and "Scene params" (the param tree; a leaf adds the param
 *   track at once). A status ("Asking the output…") is a disabled leaf of its branch.
 * - Row picker: the binding row entity's properties grouped like the Inspector.
 * - CA0 seam (decision 0037 §2.2): an `Audio` leaf after Scene params when the model offers it.
 * Ids: `entity:<entity id>`, `param:<param id>`, `prop:<TrackChoice id>`, `audio`; groups `entities`,
 * `params`, `plevel:<key>`, `pgroup:<group id>`. Plain data + functions.
 */
import type { TreeNode } from '../kit';
import type { BindingTrackGroup, ParamPickNode, TrackPickerModel } from './track-menus';
import type { TrackChoice } from './edit-tracks';

export const ENTITIES_GROUP = 'entities';
export const PARAMS_GROUP = 'params';
export const AUDIO_LEAF = 'audio';

const ENTITY = 'entity:';
const PARAM = 'param:';
const PROP = 'prop:';

/** The param tree as picker nodes (also the Scene params row's own picker). */
export function paramNodes(model: TrackPickerModel): TreeNode[] {
  const { status, message, tree } = model.params;
  if (status !== 'ready')
    return [
      { id: `${PARAMS_GROUP}:status`, label: message ?? '', disabled: true, unsearched: true },
    ];
  const walk = (nodes: readonly ParamPickNode[]): TreeNode[] =>
    nodes.map((n) =>
      n.kind === 'level'
        ? { id: `plevel:${n.key}`, label: n.label, children: walk(n.children) }
        : {
            id: `${PARAM}${n.id}`,
            label: n.label,
            rawId: n.id,
            ...(n.taken ? { disabled: true, reason: n.reason ?? '' } : {}),
          },
    );
  return walk(tree);
}

/** The toolbar `+ Track` picker: Entities, then Scene params, then Audio (when offered). */
export function toolbarPickerNodes(model: TrackPickerModel): TreeNode[] {
  const entities: TreeNode[] =
    model.entities.length === 0
      ? [
          {
            id: `${ENTITIES_GROUP}:none`,
            label: 'No entities in the scene',
            disabled: true,
            unsearched: true,
          },
        ]
      : model.entities.map((e) => ({
          id: `${ENTITY}${e.id}`,
          label: e.name,
          ...(e.depth > 0 ? { indent: e.depth } : {}),
          ...(e.taken ? { disabled: true, reason: e.reason ?? '' } : {}),
        }));
  const nodes: TreeNode[] = [
    // RA1 (review C2): the headers are not matched (`scene` would list every param)
    { id: ENTITIES_GROUP, label: 'Entities', unsearched: true, children: entities },
    { id: PARAMS_GROUP, label: 'Scene params', unsearched: true, children: paramNodes(model) },
  ];
  const audio = model.audio;
  if (audio)
    nodes.push({
      id: AUDIO_LEAF,
      label: 'Audio',
      ...(audio.taken ? { disabled: true, reason: audio.reason ?? '' } : {}),
    });
  return nodes;
}

/** The leaf Enter adds on open: the first selected entity (null: none). */
export const toolbarPreferredId = (model: TrackPickerModel): string | null =>
  model.activeEntityId === null ? null : `${ENTITY}${model.activeEntityId}`;

/** A binding row's property picker (0036 §3). */
export function rowPickerNodes(groups: readonly BindingTrackGroup[]): TreeNode[] {
  return groups.map((g) => ({
    id: `pgroup:${g.id}`,
    label: g.label,
    children: g.items.map((it) => ({
      id: `${PROP}${it.choice.id}`,
      label: it.label,
      rawId: it.choice.id,
      ...(it.taken ? { disabled: true, reason: it.reason ?? '' } : {}),
    })),
  }));
}

/** Every group id of a node list (the row picker opens with all of them expanded). */
export function groupIds(nodes: readonly TreeNode[]): string[] {
  return nodes.flatMap((n) => (n.children ? [n.id, ...groupIds(n.children)] : []));
}

export type ToolbarPick =
  { kind: 'entity'; id: string } | { kind: 'param'; choice: TrackChoice } | { kind: 'audio' };

/** What a picked toolbar leaf adds (null: not an addable leaf). */
export function toolbarPick(model: TrackPickerModel, leafId: string): ToolbarPick | null {
  if (leafId === AUDIO_LEAF) return model.audio && !model.audio.taken ? { kind: 'audio' } : null;
  if (leafId.startsWith(ENTITY)) {
    const id = leafId.slice(ENTITY.length);
    const e = model.entities.find((x) => x.id === id);
    return e && !e.taken ? { kind: 'entity', id } : null;
  }
  if (!leafId.startsWith(PARAM)) return null;
  const id = leafId.slice(PARAM.length);
  const find = (nodes: readonly ParamPickNode[]): TrackChoice | null => {
    for (const n of nodes) {
      if (n.kind === 'leaf' && n.id === id) return n.taken ? null : n.choice;
      if (n.kind === 'level') {
        const c = find(n.children);
        if (c) return c;
      }
    }
    return null;
  };
  const choice = find(model.params.tree);
  return choice ? { kind: 'param', choice } : null;
}

/** The property choice of a picked row leaf (null: not one, or taken). */
export function rowPick(groups: readonly BindingTrackGroup[], leafId: string): TrackChoice | null {
  if (!leafId.startsWith(PROP)) return null;
  const id = leafId.slice(PROP.length);
  for (const g of groups)
    for (const it of g.items) if (it.choice.id === id) return it.taken ? null : it.choice;
  return null;
}
