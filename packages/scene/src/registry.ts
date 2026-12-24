/**
 * A401 (decision 0015) / V604 (decision 0024 A, scene version 6): what component types and
 * Add-menu presets this build knows. Plain data + functions. The core registers its types into the
 * app-wide `sceneRegistry` (`core.ts`); an extension registers more through the same functions
 * (apps/desktop `shared/extensions/`); nothing else knows an extension. Validation, the op applier, the
 * editor (icons, Add menu, inspector header) and the renderers all read the registry, so a type
 * that is not registered is Missing everywhere (kept, not rendered, not editable).
 *
 * V604: one registry kind. A type marked `primary` gives an entity its role (Mesh, Light,
 * Camera, ...: the v5 actor types); the entity's primary is its first component of a registered
 * primary type (`role.ts`), at most one per entity. A primary type may have kinds (Light
 * `directional` / `point` / `spot`), stored in its data as `kind`.
 */
import { componentIdFor } from './components';
import type { MaterialLookup } from './mesh-material';
import { roleOf } from './role';
import type { PropMeta } from './script';
import type { ComponentItem, Entity, JsonObject, Transform } from './types';

/** V604: the data key that holds a component's kind (a type registered with `kinds`). */
export const KIND_KEY = 'kind';
/** V604: the data key every component may carry (absent = on; decision 0024 Open 3). */
export const ENABLED_KEY = 'enabled';

/** Why `data` is not this type's (message without the entity, e.g. `color must be ...`), or null. */
export type DataProblem = (data: JsonObject, kind?: string) => string | null;

/** A kind of a component type (Light `point`): the Add menu, the icon, the inspector's switch. */
export type ComponentKindDef = {
  id: string;
  label: string;
  /** Icon id (the editor's icon set); absent = the type's. */
  icon?: string;
  /** The data of a new component of this kind (without `kind`); absent = the type's `defaultData`. */
  defaultData?: () => JsonObject;
};

export type ComponentTypeDef = {
  id: string;
  label: string;
  /** Icon id (the editor's icon set, hierarchy/actor-icons.tsx). */
  icon?: string;
  /** Who registers it: `core`, an extension id (`iphone`) or `project` (script components). */
  owner: string;
  /**
   * Listed in the inspector's Add Component menu (false: legacy / required-only components). A
   * primary type is listed only while the entity has no primary (decision 0024 Open 4).
   */
  addable: boolean;
  /** The data of a new component (a fresh object per call; without `kind`). */
  defaultData: (kind?: string) => JsonObject;
  validate?: DataProblem;
  /**
   * SB03: a type defined by a props schema (a script component: `defineComponent`): its props in
   * declaration order. The inspector draws one control per prop from it when the type has no
   * section of its own.
   */
  props?: readonly PropMeta[];
  /** V604: the type gives an entity its role (the v5 actor types). */
  primary?: boolean;
  /** V604: kinds (the first is the default), stored as `data.kind`. Absent / empty = none. */
  kinds?: readonly ComponentKindDef[];
  /** Components an entity with this component carries (added with it, cannot be removed). */
  requires?: readonly string[];
  /**
   * X1 (decision 0030 §2): the renderer feature that gives this component meaning (a feature id
   * of `@render-riff/features`, e.g. `sdf`, `vfx.lane`); absent = every renderer draws or reads it
   * (core). An export target without the feature keeps the component's data unchanged and reports
   * it (F6). Not `requires` (that names components). The ids are checked by the features package's
   * coverage test (C8).
   */
  feature?: string;
  /**
   * Output systems an entity with this primary switches on while its data is not
   * `enabled: false` (the stage-3 views know `capture`: the capture background + gizmo). How an
   * extension's type reaches a core system without the core naming the extension.
   */
  systems?: readonly string[];
  /**
   * C401: the type is a virtual camera (a candidate for the Camera's Live). `virtual` = its pose
   * is its world transform (or an Orbit / Follow component) and its lens its data (`fov`, `near`,
   * `far`); `capture` = pose and lens come from the capture (the iPhone extension's iPhone
   * Camera: composited with the real image, usable only while the capture has a pose).
   */
  camera?: 'virtual' | 'capture';
  /**
   * What drives the transform at run time (`capture`): the inspector shows "Driven by <driven>"
   * and the transform read-only; the runtime pose is never saved (decision 0014 Q31).
   */
  driven?: string;
};

/** An Add-menu item: inserts an entity with a component of `component` (+ `kind`). */
export type AddPreset = {
  /** Unique; the menu item's test id suffix (`hierarchy-add-<id>`). */
  id: string;
  label: string;
  /** Menu group (`Mesh`, `Light`, `Effects`, `Input`, ...); groups keep first-registered order. */
  group: string;
  owner: string;
  /** The primary component type (put first); absent = an Empty. */
  component?: string;
  kind?: string;
  /**
   * The default scene's entity this preset recreates (R412): a new entity takes this reserved id
   * back while it is free, so a deleted default comes back as it was.
   */
  defaultId?: string;
  /**
   * Overrides of the new entity (transform, the primary's data, extra components); absent =
   * identity + the type's default data + its required components (C401: Orbit Camera = Virtual
   * Camera + Orbit).
   */
  make?: () => { transform?: Transform; data?: JsonObject; components?: Entity['components'] };
  /**
   * S401: a bundle. The item adds one entity per member preset (ids of other presets, in this
   * order, each with its own name / reserved id rules) as ONE undoable step; the first member is
   * selected. `component` / `kind` only give the menu icon. Add > Input > iPhone = iPhone Source +
   * iPhone Camera; neither changes the Main Camera's Live.
   */
  members?: readonly string[];
};

export type ComponentTypeEntry = Omit<ComponentTypeDef, 'kinds'> & { kinds: ComponentKindDef[] };

export type SceneRegistry = {
  readonly components: Map<string, ComponentTypeEntry>;
  readonly presets: AddPreset[];
  /**
   * M2b-3: the project's material files, set by the window that knows them (the output reads the
   * files, the editor is told). Absent: every mesh counts as having the built-in material.
   */
  materials?: MaterialLookup | null;
};

export function createSceneRegistry(): SceneRegistry {
  return { components: new Map(), presets: [] };
}

/**
 * The app-wide registry: the core types (`core.ts` registers them when it loads; the package
 * index loads it), plus what the app's extensions register at start (apps/desktop
 * `shared/extensions/`, in the renderer and in main). Every function that takes a registry defaults to it. It lives here, not in
 * `core.ts`, so `role.ts` can default to it without importing the core types (an import cycle).
 */
export const sceneRegistry: SceneRegistry = createSceneRegistry();

export function registerComponentType(r: SceneRegistry, def: ComponentTypeDef): void {
  if (!def.id) throw new Error('registry: empty id');
  if (r.components.has(def.id)) throw new Error(`registry: ${def.id} is already a component type`);
  r.components.set(def.id, { ...def, kinds: [...(def.kinds ?? [])] });
}

/** Adds a kind to a registered component type (the list is extendable, e.g. Light Spot). */
export function registerComponentKind(
  r: SceneRegistry,
  type: string,
  kind: ComponentKindDef,
): void {
  const a = r.components.get(type);
  if (!a) throw new Error(`registry: no component type ${type}`);
  if (a.kinds.some((s) => s.id === kind.id))
    throw new Error(`registry: ${type} already has kind ${kind.id}`);
  a.kinds.push(kind);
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

export function componentTypeDef(r: SceneRegistry, type: string): ComponentTypeEntry | undefined {
  return r.components.get(type);
}

/** The registered PRIMARY type `type` (undefined when it is not registered or not primary). */
export function primaryTypeDef(r: SceneRegistry, type: string): ComponentTypeEntry | undefined {
  const def = r.components.get(type);
  return def?.primary ? def : undefined;
}

/** `type` is a registered primary type. */
export const isPrimaryType = (r: SceneRegistry, type: string): boolean =>
  r.components.get(type)?.primary === true;

export function componentKindDef(
  r: SceneRegistry,
  type: string,
  kind: string | undefined,
): ComponentKindDef | undefined {
  return kind === undefined ? undefined : r.components.get(type)?.kinds.find((s) => s.id === kind);
}

/** The kind stored in `data` of a type with kinds (undefined for a type without kinds). */
export function kindOfData(
  def: Pick<ComponentTypeEntry, 'kinds'> | undefined,
  data: JsonObject,
): string | undefined {
  if (!def || def.kinds.length === 0) return undefined;
  const k = data[KIND_KEY];
  return typeof k === 'string' ? k : undefined;
}

/**
 * Why `data` is not a valid component of the registered `def` (message without the entity,
 * prefixed with the type: `light.color must be ...`), or null: the kind (one of the type's kinds),
 * the generic `enabled` flag (a boolean) and the type's own check.
 */
export function componentDataProblem(def: ComponentTypeEntry, data: JsonObject): string | null {
  if (def.kinds.length > 0) {
    const k = data[KIND_KEY];
    if (!def.kinds.some((s) => s.id === k))
      return `${def.id}.kind must be one of ${def.kinds.map((s) => s.id).join(', ')}`;
  }
  if (ENABLED_KEY in data && typeof data[ENABLED_KEY] !== 'boolean')
    return `${def.id}.enabled must be a boolean`;
  const p = def.validate?.(data, kindOfData(def, data));
  return p ? `${def.id}.${p}` : null;
}

/** The entity's role is Missing: no registered primary, but a Missing component (decision 0024 A). */
export function isMissingRole(r: SceneRegistry, e: Entity): boolean {
  return roleOf(e, r).kind === 'missing';
}

/** Component types on `e` that are not registered (Missing), each once, in list order. */
export function missingComponents(r: SceneRegistry, e: Entity): string[] {
  const out: string[] = [];
  for (const c of e.components)
    if (!r.components.has(c.type) && !out.includes(c.type)) out.push(c.type);
  return out;
}

/** The empty role's icon / label (an entity with no primary component). */
export const EMPTY_ROLE = { icon: 'empty', label: 'Empty' } as const;

/** Icon id of an entity's role (the kind's when it has one); `missing` when unknown. */
export function roleIcon(r: SceneRegistry, e: Entity): string {
  const role = roleOf(e, r);
  if (role.kind === 'missing') return 'missing';
  if (role.kind === 'empty') return EMPTY_ROLE.icon;
  const def = r.components.get(role.type);
  return componentKindDef(r, role.type, role.sub)?.icon ?? def?.icon ?? role.type;
}

/** Display label: `Light` / `Directional Light` / `Empty`, or `Missing: <type> (type not loaded)`. */
export function roleLabel(r: SceneRegistry, e: Entity): string {
  const role = roleOf(e, r);
  if (role.kind === 'missing') return missingLabel(role.type);
  if (role.kind === 'empty') return EMPTY_ROLE.label;
  const def = r.components.get(role.type);
  const kind = componentKindDef(r, role.type, role.sub);
  const label = def?.label ?? role.type;
  return kind ? `${kind.label} ${label}` : label;
}

export const missingLabel = (type: string): string => `Missing: ${type} (type not loaded)`;

/**
 * The data of a new component of `type` / `kind` (the kind's default, else the type's), with
 * `kind` set for a type with kinds (absent `kind` = the first kind).
 */
export function componentDefaultData(r: SceneRegistry, type: string, kind?: string): JsonObject {
  const def = r.components.get(type);
  if (!def) throw new Error(`registry: no component type ${type}`);
  if (def.kinds.length === 0) return def.defaultData();
  const k = kind ?? def.kinds[0]!.id;
  const data = componentKindDef(r, type, k)?.defaultData?.() ?? def.defaultData(k);
  return { [KIND_KEY]: k, ...data };
}

/** The required components of a new `type` component (its `requires`, ids `c-<type>`, made free in `taken`). */
export function requiredComponentsOf(
  r: SceneRegistry,
  type: string,
  taken: readonly ComponentItem[] = [],
): ComponentItem[] {
  const out: ComponentItem[] = [];
  for (const c of r.components.get(type)?.requires ?? []) {
    const def = r.components.get(c);
    if (!def) throw new Error(`registry: ${type} requires unknown component ${c}`);
    out.push({
      id: componentIdFor(c, (x) => taken.some((y) => y.id === x) || out.some((y) => y.id === x)),
      type: c,
      data: componentDefaultData(r, c),
    });
  }
  return out;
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

const identity = (): Transform => ({ t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] });

/**
 * A new entity from `preset`: its primary component first (+ kind, with data), then the
 * primary's required components and the preset's extra ones; its transform.
 */
export function presetEntity(
  r: SceneRegistry,
  preset: AddPreset,
  id: string,
  name: string,
  parent: string | null,
): Entity {
  const made = preset.make?.() ?? {};
  const base: ComponentItem[] = [];
  if (preset.component !== undefined) {
    const data = made.data
      ? kindedData(r, preset.component, preset.kind, made.data)
      : componentDefaultData(r, preset.component, preset.kind);
    base.push({ id: componentIdFor(preset.component, () => false), type: preset.component, data });
    base.push(...requiredComponentsOf(r, preset.component, base));
  }
  return {
    id,
    name,
    parent,
    transform: made.transform ?? identity(),
    components: withComponents(base, made.components ?? []),
  };
}

/** `data` with the kind set for a type with kinds (a preset's own data). */
function kindedData(
  r: SceneRegistry,
  type: string,
  kind: string | undefined,
  data: JsonObject,
): JsonObject {
  const def = r.components.get(type);
  if (!def || def.kinds.length === 0) return data;
  return { [KIND_KEY]: kind ?? def.kinds[0]!.id, ...data };
}

/**
 * The primary's data after switching to kind `kind` (inspector: one `set ['components', <id>,
 * 'data']` op, the entity id / transform / other components stay): the new kind's default data,
 * with the values of the keys both defaults have taken from the current data (Directional ->
 * Point keeps colour and intensity, drops `castShadows`; back again it is the default `true`). A key
 * that no kind of the type has a default for (an optional one) belongs to the type and is kept (M1a:
 * a mesh's shape change loses nothing).
 * The kind is never written alone (decision 0024 A "Kinds").
 */
export function switchedKindData(r: SceneRegistry, e: Entity, kind: string): JsonObject {
  const role = roleOf(e, r);
  if (role.kind !== 'primary') throw new Error(`registry: ${e.id} has no primary component`);
  const type = role.type;
  if (!componentKindDef(r, type, kind)) throw new Error(`registry: ${type} has no kind ${kind}`);
  const from = componentDefaultData(r, type, role.sub);
  const to = componentDefaultData(r, type, kind);
  const current = e.components.find((c) => c.id === role.id)?.data ?? {};
  const data: JsonObject = { ...to };
  const kindKeys = new Set(
    r.components.get(type)!.kinds.flatMap((k) => Object.keys(componentDefaultData(r, type, k.id))),
  );
  for (const k of Object.keys(current)) {
    if (k === KIND_KEY) continue;
    if (k === ENABLED_KEY || !kindKeys.has(k) || (k in from && k in to))
      data[k] = JSON.parse(JSON.stringify(current[k])) as unknown;
  }
  return data;
}
