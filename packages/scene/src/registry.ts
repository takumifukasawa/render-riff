/**
 * A401 (decision 0015 "Actor types" / "Extensions"): what actor types, components and Add-menu
 * presets this build knows. Plain data + functions. The core registers its types into the
 * app-wide `sceneRegistry` (`core.ts`); an extension registers more through the same functions
 * (apps/desktop `extensions/`); nothing else knows an extension. Validation, the op applier, the
 * editor (icons, Add menu, inspector header) and the renderers all read the registry, so a type
 * that is not registered is Missing everywhere (kept, not rendered, not editable).
 *
 * Actor types and component types share one id space (a script, the inspector and the
 * validation messages name them by id): registering an id taken by the other kind throws.
 */
import { componentIdFor, componentList } from './components';
import { primaryData, roleOf } from './role';
import type { PropMeta } from './script';
import type { ComponentItem, Entity, JsonObject, Transform } from './types';

/** Why `data` is not this type's (message without the entity, e.g. `color must be ...`), or null. */
export type DataProblem = (data: JsonObject, sub: string | undefined) => string | null;

export type ActorSubTypeDef = {
  id: string;
  label: string;
  /** Icon id (the editor's icon set); absent = the type's. */
  icon?: string;
  /** The data of a new actor of this sub-type; absent = the type's `defaultData`. */
  defaultData?: () => JsonObject;
};

export type ActorTypeDef = {
  id: string;
  label: string;
  /** Icon id (the editor's icon set, hierarchy/actor-icons.tsx). */
  icon: string;
  /** Who registers it: `core` or an extension id (`iphone`). */
  owner: string;
  /** Sub-types (the first is the default). Absent / empty = the type has none. */
  subTypes?: readonly ActorSubTypeDef[];
  /** Components every actor of this type carries (added with it, cannot be removed). */
  requiredComponents?: readonly string[];
  /** The data of a new actor (a fresh object per call). */
  defaultData: (sub: string | undefined) => JsonObject;
  validate?: DataProblem;
  /**
   * Output systems an actor of this type switches on while its data is not `enabled: false`
   * (the stage-3 views know `capture`: the capture background + gizmo). How an extension's actor
   * reaches a core system without the core naming the extension.
   */
  systems?: readonly string[];
  /**
   * C401: the type is a virtual camera (a candidate for the Camera actor's Live). `virtual` = its
   * pose is its world transform (or an Orbit / Follow component) and its lens its data (`fov`,
   * `near`, `far`); `capture` = pose and lens come from the capture (the iPhone extension's
   * iPhone Camera: composited with the real image, usable only while the capture has a pose).
   */
  camera?: 'virtual' | 'capture';
  /**
   * What drives the transform at run time (`capture`): the inspector shows "Driven by <driven>"
   * and the transform read-only; the runtime pose is never saved (decision 0014 Q31).
   */
  driven?: string;
};

export type ComponentTypeDef = {
  id: string;
  label: string;
  icon?: string;
  owner: string;
  /** Listed in the inspector's Add Component menu (false: legacy / required-only components). */
  addable: boolean;
  defaultData: () => JsonObject;
  validate?: (data: JsonObject) => string | null;
  /**
   * SB03: a type defined by a props schema (a script component: `defineComponent`): its props in
   * declaration order. The inspector draws one control per prop from it when the type has no
   * section of its own.
   */
  props?: readonly PropMeta[];
};

/** An Add-menu item: inserts an actor of `actor` (+ `sub`) with its required components. */
export type AddPreset = {
  /** Unique; the menu item's test id suffix (`hierarchy-add-<id>`). */
  id: string;
  label: string;
  /** Menu group (`Mesh`, `Light`, `Effects`, `Input`, ...); groups keep first-registered order. */
  group: string;
  owner: string;
  actor: string;
  sub?: string;
  /**
   * The default scene's entity this preset recreates (R412): a new entity takes this reserved id
   * back while it is free, so a deleted default comes back as it was.
   */
  defaultId?: string;
  /**
   * Overrides of the new entity (transform, data, extra components); absent = identity + the
   * type's default data + its required components (C401: Orbit Camera = Virtual Camera + Orbit).
   */
  make?: () => { transform?: Transform; data?: JsonObject; components?: Entity['components'] };
  /**
   * S401: a bundle. The item adds one entity per member preset (ids of other presets, in this
   * order, each with its own name / reserved id rules) as ONE undoable step; the first member is
   * selected. `actor` / `sub` only give the menu icon. Add > Input > iPhone = iPhone Source +
   * iPhone Camera; neither changes the Main Camera's Live.
   */
  members?: readonly string[];
};

type ActorEntry = Omit<ActorTypeDef, 'subTypes'> & { subTypes: ActorSubTypeDef[] };

export type SceneRegistry = {
  readonly actors: Map<string, ActorEntry>;
  readonly components: Map<string, ComponentTypeDef>;
  readonly presets: AddPreset[];
};

export function createSceneRegistry(): SceneRegistry {
  return { actors: new Map(), components: new Map(), presets: [] };
}

function assertFreeId(r: SceneRegistry, id: string): void {
  if (!id) throw new Error('registry: empty id');
  if (r.actors.has(id)) throw new Error(`registry: ${id} is already an actor type`);
  if (r.components.has(id)) throw new Error(`registry: ${id} is already a component type`);
}

export function registerActorType(r: SceneRegistry, def: ActorTypeDef): void {
  assertFreeId(r, def.id);
  r.actors.set(def.id, { ...def, subTypes: [...(def.subTypes ?? [])] });
}

/** Adds a sub-type to a registered actor type (the list is extendable, e.g. Light Spot). */
export function registerActorSubType(r: SceneRegistry, type: string, sub: ActorSubTypeDef): void {
  const a = r.actors.get(type);
  if (!a) throw new Error(`registry: no actor type ${type}`);
  if (a.subTypes.some((s) => s.id === sub.id))
    throw new Error(`registry: ${type} already has sub-type ${sub.id}`);
  a.subTypes.push(sub);
}

export function registerComponentType(r: SceneRegistry, def: ComponentTypeDef): void {
  assertFreeId(r, def.id);
  r.components.set(def.id, def);
}

/** SB03: removes component type `id` (false when it is not a registered component type). */
export function unregisterComponentType(r: SceneRegistry, id: string): boolean {
  return r.components.delete(id);
}

export function registerAddPreset(r: SceneRegistry, preset: AddPreset): void {
  if (r.presets.some((p) => p.id === preset.id))
    throw new Error(`registry: preset ${preset.id} already registered`);
  r.presets.push(preset);
}

export function actorTypeDef(r: SceneRegistry, type: string): ActorEntry | undefined {
  return r.actors.get(type);
}

export function componentTypeDef(r: SceneRegistry, type: string): ComponentTypeDef | undefined {
  return r.components.get(type);
}

export function actorSubTypeDef(
  r: SceneRegistry,
  type: string,
  sub: string | undefined,
): ActorSubTypeDef | undefined {
  return sub === undefined ? undefined : r.actors.get(type)?.subTypes.find((s) => s.id === sub);
}

/** The entity's actor type is not registered (0015 "Unknown types": Missing). */
export function isMissingActor(r: SceneRegistry, e: Entity): boolean {
  return roleTypeDef(r, e) === undefined;
}

/**
 * v5: the registered actor type of `e`'s role (the Empty is a registered actor type `empty`), with
 * its sub-type; `def` undefined when the type is not registered (Missing).
 */
function roleTypeDef(
  r: SceneRegistry,
  e: Entity,
): { type: string; sub: string | undefined; def: ActorEntry } | undefined {
  const role = roleOf(e, r);
  if (role.kind === 'missing') return undefined;
  const type = role.kind === 'empty' ? 'empty' : role.type;
  const def = r.actors.get(type);
  return def && { type, sub: role.kind === 'primary' ? role.sub : undefined, def };
}

/** Component types on `e` that are not registered (Missing), each once, in list order. */
export function missingComponents(r: SceneRegistry, e: Entity): string[] {
  const out: string[] = [];
  for (const c of e.components)
    if (!r.components.has(c.type) && !out.includes(c.type)) out.push(c.type);
  return out;
}

/** Icon id of an entity's actor (the sub-type's when it has one); `missing` when unknown. */
export function actorIcon(r: SceneRegistry, e: Entity): string {
  const t = roleTypeDef(r, e);
  if (!t) return 'missing';
  return actorSubTypeDef(r, t.type, t.sub)?.icon ?? t.def.icon;
}

/** Display label: `Light` / `Directional Light`, or `Missing: <type> (type not loaded)`. */
export function actorLabel(r: SceneRegistry, e: Entity): string {
  const t = roleTypeDef(r, e);
  if (!t) {
    const role = roleOf(e, r);
    return missingLabel(role.kind === 'missing' ? role.type : 'empty');
  }
  const sub = actorSubTypeDef(r, t.type, t.sub);
  return sub ? `${sub.label} ${t.def.label}` : t.def.label;
}

export const missingLabel = (type: string): string => `Missing: ${type} (type not loaded)`;

/** The data of a new actor of `type` / `sub` (sub-type default, else the type's). */
export function actorDefaultData(
  r: SceneRegistry,
  type: string,
  sub: string | undefined,
): JsonObject {
  const def = r.actors.get(type);
  if (!def) throw new Error(`registry: no actor type ${type}`);
  return actorSubTypeDef(r, type, sub)?.defaultData?.() ?? def.defaultData(sub);
}

/** The default components of a new actor of `type` (its required components, ids `c-<type>`). */
export function requiredComponentsData(r: SceneRegistry, type: string): Entity['components'] {
  const pairs: [string, JsonObject][] = [];
  for (const c of r.actors.get(type)?.requiredComponents ?? []) {
    const def = r.components.get(c);
    if (!def) throw new Error(`registry: ${type} requires unknown component ${c}`);
    pairs.push([c, def.defaultData()]);
  }
  return componentList(...pairs);
}

/** Presets grouped for the Add menu, groups in first-registered order. */
export function presetGroups(r: SceneRegistry): { group: string; presets: AddPreset[] }[] {
  const out: { group: string; presets: AddPreset[] }[] = [];
  for (const p of r.presets) {
    let g = out.find((x) => x.group === p.group);
    if (!g) out.push((g = { group: p.group, presets: [] }));
    g.presets.push(p);
  }
  return out;
}

export function findPreset(r: SceneRegistry, id: string): AddPreset | undefined {
  return r.presets.find((p) => p.id === id);
}

/**
 * `base` plus `extra`: an extra item of a type `base` already holds replaces that item (keeping its
 * id: a preset's `make` overrides a required component's data), others are appended with an id
 * made unique within the list.
 */
function withComponents(base: ComponentItem[], extra: readonly ComponentItem[]): ComponentItem[] {
  const out = base.slice();
  for (const c of extra) {
    const i = out.findIndex((x) => x.type === c.type);
    if (i >= 0) out[i] = { ...c, id: out[i]!.id };
    else
      out.push({
        ...c,
        id: out.some((x) => x.id === c.id)
          ? componentIdFor(c.type, (x) => out.some((y) => y.id === x))
          : c.id,
      });
  }
  return out;
}

const identity = (): Transform => ({ t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] });

/** A new entity from `preset`: its actor (+ sub-type) with data, required components, transform. */
export function presetEntity(
  r: SceneRegistry,
  preset: AddPreset,
  id: string,
  name: string,
  parent: string | null,
): Entity {
  const made = preset.make?.() ?? {};
  const data = made.data ?? actorDefaultData(r, preset.actor, preset.sub);
  return {
    id,
    name,
    parent,
    transform: made.transform ?? identity(),
    actor:
      preset.sub === undefined
        ? { type: preset.actor, data }
        : { type: preset.actor, sub: preset.sub, data },
    components: withComponents(requiredComponentsData(r, preset.actor), made.components ?? []),
  };
}

/**
 * The actor after switching to sub-type `sub` (inspector: one `set ['actor']` op, the entity id /
 * transform / components stay): the new sub-type's default data, with the values of the keys both
 * defaults have taken from the current data (Directional -> Point keeps colour and intensity,
 * drops `castShadows`; back again it is the default `true`).
 */
export function switchedSubActor(r: SceneRegistry, e: Entity, sub: string): Entity['actor'] {
  const role = roleOf(e);
  const type = role.kind === 'empty' ? 'empty' : role.type;
  if (!actorSubTypeDef(r, type, sub)) throw new Error(`registry: ${type} has no sub-type ${sub}`);
  const from = actorDefaultData(r, type, role.kind === 'primary' ? role.sub : undefined);
  const to = actorDefaultData(r, type, sub);
  const current = primaryData(e) ?? {};
  const data: JsonObject = { ...to };
  for (const k of Object.keys(to))
    if (k in from && k in current) data[k] = JSON.parse(JSON.stringify(current[k])) as unknown;
  return { type, sub, data };
}
