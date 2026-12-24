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
import { vfxTargetOf } from './lane-targets';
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

/**
 * Why the slot drives nothing in this scene (null: nothing to say, or no scene known yet). A
 * default follows the entity that runs its effect; an assignment (`custom`) is one entity's.
 */
export function midiTargetMissing(
  id: string | null,
  custom: boolean,
  s: TargetScene | null,
): string | null {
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

/**
 * Why the slot does nothing though the output has its param: MIDI cannot drive it, as a `Value`
 * whose range was removed (null: it can, or the output did not say).
 */
export function midiTargetDeaf(
  id: string | null,
  declared: readonly DeclaredParam[] | null,
): string | null {
  const p = isVfxModuleTarget(id) ? declared?.find((d) => d.id === id) : undefined;
  if (!p || p.midi) return null;
  return p.type === 'float' || p.type === 'int'
    ? `${id} has no range, and MIDI needs one: add it in the VFX panel (a Value's range row), or pick another param`
    : `${id} is not a param MIDI can drive: pick another one`;
}

/**
 * The params a slot can be put on, sorted as they come: the params outside the VFX lanes that are
 * on a slot by default or listed `bindable`, the first free-particles entity's second id, the
 * Throttle of every particles entity of the scene, and every MIDI-bindable param of the running
 * lanes (`declared`: null = the output has not answered).
 */
export function midiCandidates(
  s: TargetScene | null,
  declared: readonly DeclaredParam[] | null,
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
    if (v && v.entity !== FREE_PARTICLES_LANE && p.midi && p.aliasOf === undefined) out.add(p.id);
  }
  return [...out];
}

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
  const walk = (nodes: readonly ParamPickNode[]): { nodes: TreeNode[]; has: boolean } => {
    let has = false;
    const out = nodes.map((n): TreeNode => {
      if (n.kind === 'leaf') {
        has ||= n.id === current;
        return { id: targetLeafId(n.id), label: n.label, rawId: n.id };
      }
      const id = `level:${n.key}`;
      const inner = walk(n.children);
      if (inner.has) expanded.push(id);
      has ||= inner.has;
      return { id, label: n.label, children: inner.nodes };
    });
    return { nodes: out, has };
  };
  const { nodes } = walk(paramPickTree(list, { tracks: [] }, shown));
  if (!lanesRunning)
    nodes.push({
      id: 'status',
      label: 'Open Stage 3 to list more VFX params',
      disabled: true,
      unsearched: true,
    });
  return { nodes, expanded };
}
