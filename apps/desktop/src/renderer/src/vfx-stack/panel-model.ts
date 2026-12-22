/**
 * The VFX panel's pure helpers (G3-4a, plan g3-vfx-stack-ui.md "UI の置き場" / "ステージごとの
 * レイアウト"): the header's effect options and share count, the effect a selection points at,
 * the module choices of `[+]` and of a single-module row's Select, the errors per module row, and
 * the `⋯` menu items. No React, no store.
 */
import { effectIdOfLane } from '@render-riff/features';
import type { Scene, VfxParamOverrides } from '@render-riff/scene';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import type { MenuItem, SelectOption } from '../kit';
import {
  STACK_STAGES,
  locateVfxError,
  type ModuleRowModel,
  type ParamRowModel,
  type StackDoc,
  type StackModuleInfo,
  type StackStage,
} from './model';

/** The header Select: the project effects, then the built-ins not copied yet ("(built-in)"). */
export function effectOptions(
  effects: readonly VfxListEntry[],
  current: string | null,
): SelectOption[] {
  const out: SelectOption[] = effects.map((e) => ({
    value: e.name,
    label:
      e.status === 'builtin'
        ? `${e.name} (built-in)`
        : e.status === 'bad'
          ? `${e.name} (bad)`
          : e.name,
  }));
  // the shown effect stays choosable while the list catches up (just created / copied)
  if (current !== null && !effects.some((e) => e.name === current))
    out.unshift({ value: current, label: current });
  return out;
}

/** `off`: its particles component is switched off (no lane runs). */
export type EffectUser = { id: string; name: string; off?: true };

const particlesOf = (entity: Scene['entities'][number]) =>
  entity.components.find((x) => x.type === 'particles');

/** The effect id an entity's particles component runs, if it has one (`effectIdOfLane`). */
function effectOf(entity: Scene['entities'][number]): string | null {
  const lane = particlesOf(entity)?.data['lane'];
  return typeof lane === 'string' ? effectIdOfLane(lane) : null;
}

/** The scene entities running effect `name` (its particles component's lane), in scene order. */
export function effectUsers(scene: Scene | null | undefined, name: string | null): EffectUser[] {
  if (!scene || name === null) return [];
  return scene.entities
    .filter((e) => effectOf(e) === name)
    .map((e) => ({
      id: e.id,
      name: e.name,
      ...(particlesOf(e)?.data['enabled'] === false ? { off: true as const } : {}),
    }));
}

/** The effect of the one selected particles entity (null: not exactly one such entity selected). */
export function effectOfSelection(
  scene: Scene | null | undefined,
  selected: readonly { kind: string; id: string }[],
): string | null {
  if (!scene || selected.length !== 1 || selected[0]!.kind !== 'entity') return null;
  const e = scene.entities.find((x) => x.id === selected[0]!.id);
  return e ? effectOf(e) : null;
}

/** U6: the overrides of the entity the panel shows values for. */
export type ShownOverrides = { name: string; params: VfxParamOverrides };

/** The one selected entity's overrides when it runs effect `name` (null: no such entity / none). */
export function shownOverrides(
  scene: Scene | null | undefined,
  selected: readonly { kind: string; id: string }[],
  name: string | null,
): ShownOverrides | null {
  if (name === null || effectOfSelection(scene, selected) !== name) return null;
  const e = scene!.entities.find((x) => x.id === selected[0]!.id)!;
  const params = particlesOf(e)?.data['params'];
  return params ? { name: e.name, params: params as VfxParamOverrides } : null;
}

/**
 * The entity's own value of a param row (null: it uses the effect's). Only a value its lane takes:
 * a param with a literal value, the param's type and range (the lane drops the others).
 */
export function overridingValue(
  own: ShownOverrides | null,
  moduleId: string,
  param: ParamRowModel,
): number | boolean | string | null {
  const v = own?.params[moduleId]?.[param.name];
  if (v === undefined || param.mode !== 'value' || param.codegen) return null;
  if (param.type === 'bool') return typeof v === 'boolean' ? v : null;
  if (param.type === 'enum')
    return typeof v === 'string' && (param.options ?? []).includes(v) ? v : null;
  if (typeof v !== 'number') return null;
  return v < (param.min ?? -Infinity) || v > (param.max ?? Infinity) ? null : v;
}

/** The lane the header's Throttle drives (`off`: its entity is switched off), or why there is none. */
export type ThrottleTarget = { lane: string; off?: true } | { why: string };

/**
 * The lane of effect `name` the Throttle drives: the selected entity's when it runs the effect,
 * else the only user's. Lane id = entity id.
 */
export function throttleTarget(
  name: string | null,
  users: readonly EffectUser[],
  selected: readonly { kind: string; id: string }[],
): ThrottleTarget {
  if (name === null) return { why: 'No effect' };
  if (users.length === 0) return { why: 'No entity uses this effect' };
  const one = selected.length === 1 && selected[0]!.kind === 'entity' ? selected[0]!.id : null;
  const user = users.find((u) => u.id === one) ?? (users.length === 1 ? users[0] : undefined);
  return user
    ? { lane: user.id, ...(user.off ? { off: true as const } : {}) }
    : { why: `Select one of the ${users.length} entities` };
}

/**
 * `[+]` of `stage`: its built-in modules (the position sources are only swapped, never added),
 * then the custom module files (G3-6: the effect's own and `files`, the project's `vfx/*.glsl` the
 * editor knows; a custom module can be in initialize or update), sorted, each once.
 */
export function addChoices(
  modules: readonly StackModuleInfo[],
  stage: StackStage,
  files: readonly string[] = [],
): string[] {
  const custom = (m: string) => m.endsWith('.glsl');
  const builtIn = modules
    .filter((m) => m.stage === stage && !m.positionSource && !custom(m.module))
    .map((m) => m.module);
  const own = modules.filter((m) => custom(m.module)).map((m) => m.module);
  return [...builtIn, ...[...new Set([...own, ...files.filter(custom)])].sort()];
}

/** A single-module row's Select (emitter / render / the position source of initialize). */
export function replaceChoices(
  modules: readonly StackModuleInfo[],
  row: ModuleRowModel,
): SelectOption[] {
  const names = modules
    .filter((m) => m.stage === row.stage && (row.stage !== 'initialize' || m.positionSource))
    .map((m) => m.module);
  if (!names.includes(row.module)) names.unshift(row.module);
  return names.map((n) => ({ value: n, label: n }));
}

export type PlacedErrors = {
  /** Module id -> its error texts (the row's dot). */
  byModule: Map<string, string[]>;
  /** Stage -> how many of its modules have errors (a closed Section's heading). */
  byStage: Map<StackStage, number>;
  /** Errors that name no module of the document (the panel strip, G3-4b). */
  general: string[];
};

/** Place the errors of the last edit, the file's problems and the last rebuild on module rows. */
export function placeErrors(texts: readonly string[], doc: StackDoc | null): PlacedErrors {
  const byModule = new Map<string, string[]>();
  const general: string[] = [];
  for (const text of new Set(texts)) {
    const at = locateVfxError(text, doc);
    if (at.moduleId === undefined) {
      general.push(text);
      continue;
    }
    const list = byModule.get(at.moduleId) ?? [];
    list.push(at.message);
    byModule.set(at.moduleId, list);
  }
  const byStage = new Map<StackStage, number>();
  if (doc)
    // the four stages only: the document also carries capacity, trails, ...
    for (const stage of STACK_STAGES)
      for (const m of doc[stage])
        if (byModule.has(m.id)) byStage.set(stage, (byStage.get(stage) ?? 0) + 1);
  return { byModule, byStage, general };
}

/**
 * The header's `⋯` menu. G3-6: Duplicate as… needs a valid effect (`vfx.create` copies it); Open
 * file needs the effect's project file (shown at all).
 */
export function headerMenuItems(
  get: {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel?: string;
    redoLabel?: string;
    status?: string;
  } | null,
): MenuItem[] {
  const valid = get?.status === 'ok';
  const undo = get?.canUndo ? `Undo ${get.undoLabel ?? ''}`.trim() : 'Undo';
  const redo = get?.canRedo ? `Redo ${get.redoLabel ?? ''}`.trim() : 'Redo';
  return [
    { id: 'undo', label: undo, enabled: !!get?.canUndo, testId: 'vfx-stack-undo' },
    { id: 'redo', label: redo, enabled: !!get?.canRedo, testId: 'vfx-stack-redo' },
    { id: 'sep', label: '', separator: true },
    {
      id: 'duplicate',
      label: 'Duplicate as…',
      enabled: valid,
      testId: 'vfx-stack-duplicate',
      ...(valid ? {} : { reason: 'The effect file does not validate' }),
    },
    {
      id: 'open-file',
      label: 'Open file',
      enabled: get !== null,
      testId: 'vfx-stack-open-file-item',
      ...(get !== null ? {} : { reason: 'No effect shown' }),
    },
  ];
}

/** A row's Menu: the four actions, each enabled only when the row allows it. */
export function rowMenuItems(row: ModuleRowModel): MenuItem[] {
  const a = row.allows;
  return [
    { id: 'moveUp', label: 'Move up', enabled: a.moveUp },
    { id: 'moveDown', label: 'Move down', enabled: a.moveDown },
    { id: 'duplicate', label: 'Duplicate', enabled: a.duplicate },
    { id: 'remove', label: 'Remove', enabled: a.remove },
  ];
}

/** Whether a row has any Menu action (single-module rows have none: the column stays empty). */
export const rowHasMenu = (row: ModuleRowModel): boolean =>
  row.allows.moveUp || row.allows.moveDown || row.allows.duplicate || row.allows.remove;
