/**
 * VM1: what the editor says about the MIDI slots' targets: their names, whether the entity one
 * names is in the scene, and the params a slot can be put on. Pure; the rows (inspector/MidiRows.tsx)
 * and the Show deck draw it.
 */
import { THROTTLE_PARAM } from '@render-riff/features';
import {
  FREE_PARTICLES_LANE,
  firstFreeParticlesEntity,
  rewriteVfxParamId,
  vfxInstancesOf,
  type Scene,
} from '@render-riff/scene';
import type { DeclaredParam } from '../host/protocol';
import type { TreeNode } from '../kit';
import { paramPickTree, type ParamPickNode } from '../timeline/track-menus';
import { isFileParam, vfxTargetOf } from './lane-targets';
import { DEFAULT_MIDI_TARGETS, MIDI_BINDABLE_TARGETS } from './targets';

/** The scene the editor shows: the authored layer and what runs beside it. */
export type TargetScene = { scene: Scene; runtime: Scene };

/** What `vfx.free-particles.*` is called: the ids lead to the first such entity, whichever it is. */
const FIRST_FREE = 'First free particles';

/** `vfx.<entity id>.<param>` with the entity's name in place of the id; another id as it is. */
export function midiTargetText(id: string | null, names: ReadonlyMap<string, string>): string {
  if (id === null) return 'unbound';
  const v = vfxTargetOf(id);
  const name = v && (v.entity === FREE_PARTICLES_LANE ? FIRST_FREE : names.get(v.entity));
  if (!v || !name) return id;
  return `${name} ${v.param === THROTTLE_PARAM ? 'Throttle' : v.param}`;
}

/** What the output has of the project's files (use-file-targets.ts). */
export type FileTargets = {
  /** Its live params `material.<id>.*` and `post.<id>.*`. */
  params: ReadonlySet<string>;
  /** The materials in use (null: not told). */
  materials: ReadonlySet<string> | null;
};

/** Why a param of a material or a post pass is not there (null: it is). */
function fileTargetMissing(id: string, files: FileTargets): string | null {
  const [kind, name = '', ...param] = id.split('.');
  // the params of a material outlive its last mesh
  if (kind === 'material' && files.materials && !files.materials.has(name))
    return `${id}: no mesh of this scene uses a material "${name}"`;
  if (files.params.has(id)) return null;
  const what = kind === 'material' ? 'material' : 'post pass';
  return [...files.params].some((p) => p.startsWith(`${kind}.${name}.`))
    ? `${id}: ${what} "${name}" has no param "${param.join('.')}"`
    : `${id}: no ${what} "${name}" is in use`;
}

/**
 * Why the slot drives nothing in this scene (null: nothing to say, or no scene known yet). A
 * default follows the entity that runs its effect; an assignment (`custom`) is one entity's.
 */
export function midiTargetMissing(
  id: string | null,
  custom: boolean,
  s: TargetScene | null,
  files: FileTargets | null = null,
): string | null {
  if (id !== null && isFileParam(id)) return files && fileTargetMissing(id, files);
  const v = id === null ? null : vfxTargetOf(id);
  if (!id || !v || !s) return null;
  if (v.entity === FREE_PARTICLES_LANE)
    return v.param.startsWith('world.') || firstFreeParticlesEntity(s.scene, s.runtime) !== null
      ? null
      : `${id}: no entity runs the free particles in this scene`;
  const all = { entities: [...s.scene.entities, ...s.runtime.entities] };
  if (custom)
    return vfxInstancesOf(all, { freeParticles: true }).some((i) => i.id === v.entity)
      ? null
      : `${id}: no particles entity "${v.entity}" in this scene`;
  const r = rewriteVfxParamId(id, all, { freeParticles: true });
  return r.ok ? null : r.warning;
}

/** The slot is on a param of a VFX module: its effect file decides whether MIDI can drive it. */
export const isVfxModuleTarget = (id: string | null): id is string => {
  const v = id === null ? null : vfxTargetOf(id);
  return v !== null && v.entity !== FREE_PARTICLES_LANE && v.param !== THROTTLE_PARAM;
};

/** The slot is on a param whose file decides whether MIDI can drive it (and may change its mind). */
export const isDeclaredTarget = (id: string | null): id is string =>
  isVfxModuleTarget(id) || (id !== null && isFileParam(id));

const isNumber = (p: DeclaredParam): boolean => p.type === 'float' || p.type === 'int';

/**
 * Why the slot does nothing though the output has its param: MIDI cannot drive it, as a `Value`
 * whose range was removed (null: it can, or the output did not say).
 */
export function midiTargetDeaf(
  id: string | null,
  declared: readonly DeclaredParam[] | null,
): string | null {
  const p = isDeclaredTarget(id) ? declared?.find((d) => d.id === id) : undefined;
  if (!p || p.midi) return null;
  const fix = isFileParam(p.id)
    ? 'give the param "min" and "max" in its shader'
    : "add it in the VFX panel (a Value's range row)";
  return isNumber(p)
    ? `${id} has no range, and MIDI needs one: ${fix}, or pick another param`
    : `${id} is not a param MIDI can drive: pick another one`;
}

/** What `midiTargetDeaf` says, short, before the target's name in the slot's row. */
export function midiDeafWord(id: string | null, declared: readonly DeclaredParam[] | null): string {
  const p = declared?.find((d) => d.id === id);
  return p && isNumber(p) ? 'No range' : 'Not a MIDI param';
}

/**
 * The params a slot can be put on, sorted as they come: the params outside the VFX lanes that are
 * on a slot by default or listed `bindable`, the first free-particles entity's second id, the
 * Throttle of every particles entity of the scene, every MIDI-bindable param of the running lanes,
 * and (M3R1) of the materials and the post passes, which the output has without the stage-3 view
 * too (`declared`: null = the output has not answered).
 */
export function midiCandidates(
  s: TargetScene | null,
  declared: readonly DeclaredParam[] | null,
  /** The stage-3 view runs (false: what `declared` says of its lanes is old). */
  lanesRunning = true,
): string[] {
  const out = new Set<string>();
  for (const id of [...DEFAULT_MIDI_TARGETS, ...MIDI_BINDABLE_TARGETS]) {
    const v = id === null ? null : vfxTargetOf(id);
    if (id !== null && (v === null || v.entity === FREE_PARTICLES_LANE)) out.add(id);
  }
  for (const i of s ? vfxInstancesOf(s.scene, { freeParticles: true }) : [])
    out.add(`vfx.${i.id}.${THROTTLE_PARAM}`);
  for (const p of declared ?? []) {
    const v = vfxTargetOf(p.id);
    const offered = v ? lanesRunning && v.entity !== FREE_PARTICLES_LANE : isFileParam(p.id);
    if (offered && p.midi && p.aliasOf === undefined) out.add(p.id);
  }
  return [...out];
}

/** The groups of the project's files, as the picker names them. */
const FILE_GROUPS: readonly (readonly [string, string])[] = [
  ['material', 'Material'],
  ['post', 'Post'],
];

const PARAM = 'param:';
export const targetLeafId = (id: string): string => `${PARAM}${id}`;
export const targetOfLeaf = (leaf: string): string | null =>
  leaf.startsWith(PARAM) ? leaf.slice(PARAM.length) : null;

export type TargetPicker = {
  nodes: TreeNode[];
  /** The groups to open so that the current target shows. */
  expanded: string[];
};

/** The picker of a slot whose target is `current` (as the output binds it). */
export function targetPicker(
  candidates: readonly string[],
  names: ReadonlyMap<string, string>,
  current: string | null,
  /** The stage-3 view runs (false: the lanes' own params are not known). */
  lanesRunning: boolean,
): TargetPicker {
  const list = candidates.map((id): DeclaredParam => ({
    id,
    type: 'float',
    range: null,
    tuple: 0,
    value: 0,
  }));
  const shown = new Map(names).set(FREE_PARTICLES_LANE, FIRST_FREE);
  const expanded: string[] = [];
  const walk = (
    nodes: readonly ParamPickNode[],
    prefix = '',
  ): { nodes: TreeNode[]; has: boolean } => {
    let has = false;
    const out = nodes.map((n): TreeNode => {
      if (n.kind === 'leaf') {
        const rawId = prefix + n.id;
        has ||= rawId === current;
        return { id: targetLeafId(rawId), label: n.label, rawId };
      }
      const id = `level:${prefix}${n.key}`;
      const inner = walk(n.children, prefix);
      if (inner.has) expanded.push(id);
      has ||= inner.has;
      return { id, label: n.label, children: inner.nodes };
    });
    return { nodes: out, has };
  };
  const pick = (of: readonly DeclaredParam[]) => paramPickTree(of, { tracks: [] }, shown);
  const { nodes } = walk(pick(list.filter((p) => !isFileParam(p.id))));
  // always Material > <id> > <param>: a group of one is not merged into its name here
  const groups = FILE_GROUPS.flatMap(([kind, label]): TreeNode[] => {
    const ids = [
      ...new Set(
        list
          .map((p) => p.id.split('.'))
          .filter((s) => s[0] === kind)
          .map((s) => s[1]!),
      ),
    ];
    if (ids.length === 0) return [];
    const group = `level:${kind}`;
    const children = ids.sort().map((name): TreeNode => {
      const prefix = `${kind}.${name}.`;
      const own = list.filter((p) => p.id.startsWith(prefix));
      const params = pick(own.map((p) => ({ ...p, id: p.id.slice(prefix.length) })));
      const inner = walk(params, prefix);
      const id = `${group}/${name}`;
      if (inner.has) expanded.push(group, id);
      return { id, label: name, children: inner.nodes };
    });
    return [{ id: group, label, children }];
  });
  nodes.unshift(...groups);
  if (!lanesRunning)
    nodes.push({
      id: 'status',
      label: 'Open Stage 3 to list more VFX params',
      disabled: true,
      unsearched: true,
    });
  return { nodes, expanded };
}
