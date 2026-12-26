/**
 * The inspector sections of a selected scene entity (SC03, decision 0013: the selection's
 * sections first, then the global ones). Pure. A401 (decision 0015 actors):
 * - Entity: the header row (actor type icon + label, a sub-type dropdown when the type has more
 *   than one, e.g. Light Directional / Point), the name, and "Add Component" (the registry's
 *   addable components; empty state when there are none).
 * - Transform (position, rotation in Euler degrees, scale).
 * - The actor's own section (its data; title = the type label), then one section per extra
 *   component in the entity's list order (SA01: one section per item), each with a Remove row unless the actor type requires
 *   it. Sections come from a small registry keyed by type id (actor and component types share one
 *   id space): a type registers its section (title + rows; the React side renders each row by
 *   key). A registered type without a section shows a read-only summary row.
 * - A Missing component (not registered, 0015 "Unknown types"): titled "Missing: <type> (type not
 *   loaded)", a read-only summary and Remove.
 * - V604 (decision 0024 A): the "actor section" is the entity's PRIMARY component's (the role);
 *   it is not listed again among the components, and it has a Remove row (-> Empty; the applier
 *   refuses it next to a Missing component). An entity without a registered primary but with a
 *   Missing component has a Missing role (header Missing); it has no role section, its Missing
 *   component is listed like any other.
 *
 * - C401 cameras: an actor type that is `driven` (the iPhone Camera, `driven: 'capture'`) gets a
 *   "Driven by" row first in Transform and its transform rows are read-only
 *   (`EntitySectionBinding.driven`); a capture camera type without its own section uses the
 *   generic `CAPTURE_CAMERA_SECTION` one (the core never names the extension). With the scene
 *   given, an entity whose camera settings break the line-up with the real image gets a "Camera
 *   warnings" section right after Entity (`cameraWarnings`, packages/scene).
 * - SA04: in Play, fields the scripts' override patch holds (`scriptFields`, from the output's
 *   `script.overrides`) put a "Driven by script" row first in Transform (transform fields) and in
 *   the role section (its data keys: `components.<primary id>.data.<key>`). SA04b (decision 0023): the row is labelled "Driven by
 *   script" and its value names the fields; the rows of those fields show the effective values,
 *   read-only (EntityRows.tsx `fieldReadOnly`); the other rows stay editable. SA05c: a component
 *   section gets the row too for its props a script writes (`components.<id>.data.<key>`; its
 *   summary shows the effective data).
 * - SB03: a component type defined by a props schema (a project script component, registered
 *   from `scripts.state`) without its own section gets one row per prop (`propRowKey`; binding
 *   `schema`); while a script was saved during Play (`scriptsChanged`) its section starts with
 *   "changed: Restart to apply". When its type is gone it is Missing like any other.
 *
 * Section ids: `entity`, `entity-camera-warnings`, `entity-transform`, `entity-a-<type>`,
 * `entity-c-<type>` (the inspector remembers open / closed per id, so it is the same for every
 * entity of that type).
 */
import {
  takesMaterial,
  roleLabel,
  TIMELINE_DIRECTOR_COMPONENT,
  cameraKindOf,
  cameraLive,
  cameraWarnings,
  drivenBy,
  liveLockNote,
  liveShotOf,
  isMissingRole,
  missingLabel,
  PROJECT_COMPONENT_OWNER,
  primaryData,
  roleOf,
  type ComponentTypeEntry,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import type { CustomRowSpec, SectionSpec } from './inspector-model';
import { componentFieldKeys } from '../scripts/script-overrides';
import { roleSub, roleTypeId } from '../scene/role-def';
import { meshParamNames, meshParamRowKey } from './mesh-values';

export type EntityRowDef<R> = {
  key: string;
  label: string;
  keywords?: readonly string[];
  /** A402: only shown for an actor of one of these sub-types (absent = every sub-type). */
  subs?: readonly string[];
  /** The row's control (React side: a render function). */
  render: R;
};

export type ComponentSectionDef<R> = {
  /** Actor type (`entity.actor.type`) or component type (key in `entity.components`). */
  type: string;
  title: string;
  rows: readonly EntityRowDef<R>[];
};

export type ComponentSectionRegistry<R> = { sections: Map<string, ComponentSectionDef<R>> };

export function createComponentSections<R>(): ComponentSectionRegistry<R> {
  return { sections: new Map() };
}

/** Adds a component type's section; throws when the type is taken. Returns the unregister. */
export function registerComponentSection<R>(
  reg: ComponentSectionRegistry<R>,
  def: ComponentSectionDef<R>,
): () => void {
  if (reg.sections.has(def.type))
    throw new Error(`component section already registered: ${def.type}`);
  reg.sections.set(def.type, def);
  return () => {
    if (reg.sections.get(def.type) === def) reg.sections.delete(def.type);
  };
}

export function findComponentSection<R>(
  reg: ComponentSectionRegistry<R>,
  type: string,
): ComponentSectionDef<R> | undefined {
  return reg.sections.get(type);
}

/** The row key of an unregistered component type's summary. */
export const SUMMARY_ROW = 'summary';

/** What an inspector section of an entity is bound to (absent on the global sections). */
export type EntitySectionBinding = {
  id: string;
  /** The component type of a component section; null for the fixed and the actor sections. */
  component: string | null;
  /** SA01: the component item of a component section (its stable id). */
  componentId?: string;
  /** The actor type of the actor section. */
  actor?: string;
  /** The type has no registered section: rows = one read-only summary. */
  unknown?: boolean;
  /**
   * SC04: the module that defines this component is disabled (project.json `settings.modules`):
   * the data is kept, read-only, nothing runs it (row `INACTIVE_ROW`; Remove still works).
   */
  inactive?: string;
  /** A registered actor type without a section whose data has `enabled`: an Enabled toggle. */
  autoEnabled?: boolean;
  /** C401: what drives the transform at run time (`capture`): Transform rows are read-only. */
  driven?: string;
  /**
   * C402: the Main Camera while a Live shot drives it ("Live: <name> drives the camera"):
   * Transform rows are read-only, the first row shows this note and a Clear Live button.
   */
  lock?: string;
  /** C401: the registered section the rows come from when not the type's own (capture camera). */
  sectionType?: string;
  /** C401: the section shows these camera warnings (row `CAMERA_WARNINGS_ROW`). */
  warnings?: readonly string[];
  /**
   * SA04: the fields of this section a script overrides (Transform: `transform.t|r|s`; the actor
   * section: data keys; SA05c: a component section: its data keys), row `SCRIPT_DRIVEN_ROW`.
   */
  script?: readonly string[];
  /** TL11: the fields of this section the timeline layer holds (row `TIMELINE_DRIVEN_ROW`). */
  timeline?: readonly string[];
  /**
   * SB03: a component type defined by a props schema (a project script component) without its
   * own section: one row per prop (`<type>-<prop key>`, EntityRows.tsx draws the control).
   */
  schema?: boolean;
};

export const ENTITY_SECTION = 'entity';
export const TRANSFORM_SECTION = 'entity-transform';
export const CAMERA_WARNINGS_SECTION = 'entity-camera-warnings';
export const CAMERA_WARNINGS_ROW = 'camera-warnings';
export const DRIVEN_ROW = 'transform-driven';
/** SA04: "Driven by script" (Transform / the actor section). */
export const SCRIPT_DRIVEN_ROW = 'script-driven';
/** TL11 (decision 0028 §5): "Driven by timeline" (same places as the script row). */
export const TIMELINE_DRIVEN_ROW = 'timeline-driven';
/** SB03: a project component's section while a script was saved during Play (Restart to apply). */
export const SCRIPT_CHANGED_ROW = 'script-changed';
/** SC04: the first row of a component section whose plugin module is disabled. */
export const INACTIVE_ROW = 'component-inactive';
/** SB06: a project component's "Open in editor" row (its script file in the OS's default app). */
export const SCRIPT_OPEN_ROW = 'script-open';
/** SB03: the row key of prop `key` of a schema-defined component `type`. */
/** TL21: the Timeline Director's Edit Preview row (no `timelineDirector-` prefix: not a data key, no Keep button). */
export const DIRECTOR_PREVIEW_ROW = 'director-edit-preview';
export const propRowKey = (type: string, key: string) => `${type}-${key}`;
/** C402: the Transform section's Live note (+ Clear Live) on the Main Camera under a Live shot. */
export const LIVE_LOCK_ROW = 'transform-live-lock';
/** C401: the section key of a capture camera type without its own (the iPhone Camera). */
export const CAPTURE_CAMERA_SECTION = 'camera:capture';
export const actorSectionId = (type: string) => `entity-a-${type}`;
/**
 * SA01: the section id of the `n`th (0-based) component of `type` on an entity: the first keeps
 * `entity-c-<type>`, further ones of the same type get `-2`, `-3`...
 */
export const componentSectionId = (type: string, n = 0) =>
  n === 0 ? `entity-c-${type}` : `entity-c-${type}-${n + 1}`;
/** Row keys of the Entity section's header / Add Component and a component's Remove. */
export const TYPE_ROW = 'entity-type';
export const ADD_COMPONENT_ROW = 'entity-add-component';
export const REMOVE_COMPONENT_ROW = 'component-remove';
/** SA05b: the first row of every component section: its enabled toggle (`data.enabled`, absent = on). */
export const COMPONENT_ENABLED_ROW = 'component-enabled';
export const ENABLED_KEYWORDS: readonly string[] = ['on', 'off', 'visible', 'show', 'hide'];

const row = (key: string, label: string, keywords?: readonly string[]): CustomRowSpec => ({
  kind: 'custom',
  key,
  label,
  ...(keywords ? { keywords } : {}),
});

/**
 * A401 / V604 (decision 0024 Open 4): the types "Add Component" offers `entity`, in registry
 * order: the addable types it does not carry yet; the primary (role) types only while it has no
 * role at all (an Empty: Empty -> Light; never next to a Missing role).
 */
export function addableComponentTypes(
  registry: SceneRegistry,
  entity: Entity,
): ComponentTypeEntry[] {
  const empty = roleOf(entity, registry).kind === 'empty';
  return [...registry.components.values()].filter(
    (c) => c.addable && (!c.primary || empty) && !entity.components.some((x) => x.type === c.id),
  );
}

/** Short one-line text of a component value (unknown types' summary row). */
export function componentSummary(value: unknown, max = 80): string {
  let s: string;
  try {
    s = JSON.stringify(value) ?? String(value);
  } catch {
    s = String(value);
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The sections of `entity`, in order: Entity, (C401: camera warnings, with `scene`), Transform,
 * its actor, then its components.
 */
export function entitySectionSpecs<R>(
  entity: Entity,
  reg: ComponentSectionRegistry<R>,
  registry: SceneRegistry,
  scene?: Scene,
  o: {
    scriptFields?: readonly string[];
    /** TL11: the fields the timeline layer holds on this entity. */
    timelineFields?: readonly string[];
    scriptsChanged?: boolean;
    /** SC04: component type id -> the disabled module that defines it. */
    inactiveTypes?: ReadonlyMap<string, string>;
  } = {},
): (SectionSpec & { entity: EntitySectionBinding })[] {
  const missing = isMissingRole(registry, entity);
  const role = roleOf(entity, registry);
  const primaryId = role.kind === 'primary' ? role.id : undefined;
  const scriptA =
    primaryId === undefined ? [] : componentFieldKeys(o.scriptFields ?? [], primaryId);
  const scriptRow = row(SCRIPT_DRIVEN_ROW, 'Driven by script', ['script', 'override', 'play']);
  const timelineRow = row(TIMELINE_DRIVEN_ROW, 'Driven by timeline', [
    'timeline',
    'held',
    'read-only',
  ]);
  const timeA =
    primaryId === undefined ? [] : componentFieldKeys(o.timelineFields ?? [], primaryId);
  const timeT = (o.timelineFields ?? []).filter((f) => f.startsWith('transform.'));
  // RC02 CC1: a disabled module's actor drives nothing: no "Driven by" note, no read-only transform
  const inactiveActor = role.kind === 'primary' ? o.inactiveTypes?.get(role.type) : undefined;
  const driven = missing || inactiveActor !== undefined ? undefined : drivenBy(registry, entity);
  // SC04: a capture-driven transform shows "Driven by capture" only: the iPhone module's component
  // writes it through the script patch too, which is not a second driver to show
  const scriptT =
    driven !== undefined ? [] : (o.scriptFields ?? []).filter((f) => f.startsWith('transform.'));
  const warnings = scene ? cameraWarnings(scene, registry, entity.id) : [];
  // RC02 CC1: Live on a shot of a disabled module falls back to the Main Camera's own view: say so
  const deadShot =
    scene && !missing ? deadLiveShot(scene, registry, entity, o.inactiveTypes) : null;
  if (deadShot) warnings.push(deadShot);
  const lock = scene && !missing && !deadShot ? liveLockNote(scene, registry, entity.id) : null;
  const out: (SectionSpec & { entity: EntitySectionBinding })[] = [
    {
      id: ENTITY_SECTION,
      title: 'Entity',
      rows: [
        row(TYPE_ROW, 'Type', ['actor', 'kind', 'sub-type', 'missing']),
        row('entity-name', 'Name'),
        row(ADD_COMPONENT_ROW, 'Components', ['add component']),
      ],
      entity: { id: entity.id, component: null },
    },
    ...(warnings.length > 0
      ? [
          {
            id: CAMERA_WARNINGS_SECTION,
            title: 'Camera warnings',
            rows: [row(CAMERA_WARNINGS_ROW, 'Line-up', ['warning', 'real image', 'composite'])],
            entity: { id: entity.id, component: null, warnings },
          },
        ]
      : []),
    {
      id: TRANSFORM_SECTION,
      title: 'Transform',
      rows: [
        ...(scriptT.length > 0 ? [scriptRow] : []),
        ...(timeT.length > 0 ? [timelineRow] : []),
        ...(driven !== undefined ? [row(DRIVEN_ROW, 'Driven by', ['runtime', 'read-only'])] : []),
        ...(lock !== null ? [row(LIVE_LOCK_ROW, 'Live', ['clear live', 'read-only', 'shot'])] : []),
        row('transform-position', 'Position', ['translate', 'move']),
        row('transform-rotation', 'Rotation', ['euler', 'rotate']),
        row('transform-scale', 'Scale', ['size']),
      ],
      entity: {
        id: entity.id,
        component: null,
        ...(driven !== undefined ? { driven } : {}),
        ...(lock !== null ? { lock } : {}),
        ...(scriptT.length > 0 ? { script: scriptT } : {}),
        ...(timeT.length > 0 ? { timeline: timeT } : {}),
      },
    },
  ];
  const type = roleTypeId(entity);
  const sub = roleSub(entity);
  const ownDef = findComponentSection(reg, type);
  const sectionType =
    !ownDef && !missing && cameraKindOf(registry, entity) === 'capture'
      ? CAPTURE_CAMERA_SECTION
      : undefined;
  const actorDef = ownDef ?? (sectionType ? findComponentSection(reg, sectionType) : undefined);
  // V604: the primary can be removed (Light -> Empty), as in Unity (decision 0024 Open 4)
  const removePrimary = [row(REMOVE_COMPONENT_ROW, 'Remove', ['delete'])];
  const roleBind = { id: entity.id, component: null, actor: type, componentId: primaryId };
  if (primaryId === undefined) {
    // an Empty or a Missing role: no role section (a Missing component is listed below)
  } else if (
    !actorDef &&
    typeof entity.components.find((c) => c.id === primaryId)?.data['enabled'] === 'boolean'
  )
    out.push({
      id: actorSectionId(type),
      title: roleLabel(registry, entity),
      rows: [row(`${type}-enabled`, 'Enabled', ENABLED_KEYWORDS), ...removePrimary],
      entity: { ...roleBind, autoEnabled: true },
    });
  else if (!actorDef)
    out.push({
      id: actorSectionId(type),
      title: roleLabel(registry, entity),
      rows: [row(SUMMARY_ROW, type), ...removePrimary],
      entity: { ...roleBind, unknown: true },
    });
  else
    out.push({
      id: actorSectionId(type),
      title: sectionType ? roleLabel(registry, entity) : actorDef.title,
      rows: [
        ...actorDef.rows
          .filter((r) => !r.subs || (sub !== undefined && r.subs.includes(sub)))
          .map((r) => row(r.key, r.label, r.keywords)),
        // M2b-3: the params the material of the mesh (M4S: or SDF object) declares
        ...(takesMaterial(type)
          ? meshParamNames(primaryData(entity) ?? {}, registry, type).map((name) =>
              row(meshParamRowKey(name), name, ['material', 'param']),
            )
          : []),
        ...removePrimary,
      ],
      entity: { ...roleBind, ...(sectionType ? { sectionType } : {}) },
    });
  // SA04: the actor section (the last one pushed, if any) shows the script-driven data keys
  const actorSection = out.at(-1);
  if (scriptA.length > 0 && actorSection && actorSection.id === actorSectionId(type)) {
    actorSection.rows = [scriptRow, ...actorSection.rows];
    actorSection.entity = { ...actorSection.entity, script: scriptA };
  }
  if (timeA.length > 0 && actorSection && actorSection.id === actorSectionId(type)) {
    actorSection.rows = [timelineRow, ...actorSection.rows];
    actorSection.entity = { ...actorSection.entity, timeline: timeA };
  }
  const required = new Set(
    entity.components.flatMap((c) => registry.components.get(c.type)?.requires ?? []),
  );
  const seen = new Map<string, number>();
  for (const item of entity.components) {
    if (item.id === primaryId) continue; // the role section above
    const ctype = item.type;
    const n = seen.get(ctype) ?? 0;
    seen.set(ctype, n + 1);
    const typeDef = registry.components.get(ctype);
    const known = typeDef !== undefined;
    const def = known ? findComponentSection(reg, ctype) : undefined;
    // SB03: a project component: "changed: Restart to apply" after a save during Play
    const project = typeDef?.owner === PROJECT_COMPONENT_OWNER;
    const changedFirst =
      project && o.scriptsChanged
        ? [row(SCRIPT_CHANGED_ROW, 'Script', ['changed', 'restart', 'saved'])]
        : [];
    // a required type: its first item cannot be removed (further ones can)
    const remove =
      required.has(ctype) && n === 0 ? [] : [row(REMOVE_COMPONENT_ROW, 'Remove', ['delete'])];
    // SA05c: the props of this component a script writes
    const scriptC = componentFieldKeys(o.scriptFields ?? [], item.id);
    const openFirst = project ? [row(SCRIPT_OPEN_ROW, 'Script', ['open', 'editor', 'file'])] : [];
    // TL11: the props the timeline holds
    const timeC = componentFieldKeys(o.timelineFields ?? [], item.id);
    const scriptFirst = [
      ...openFirst,
      ...changedFirst,
      ...(scriptC.length > 0 ? [scriptRow] : []),
      ...(timeC.length > 0 ? [timelineRow] : []),
    ];
    const bind = {
      id: entity.id,
      component: ctype,
      componentId: item.id,
      ...(scriptC.length > 0 ? { script: scriptC } : {}),
      ...(timeC.length > 0 ? { timeline: timeC } : {}),
    };
    const props = !def && typeDef?.props ? typeDef.props : null;
    if (props) {
      out.push({
        id: componentSectionId(ctype, n),
        title: typeDef!.label,
        rows: [
          ...scriptFirst,
          row(COMPONENT_ENABLED_ROW, 'Enabled', ENABLED_KEYWORDS),
          // `enabled` is the generic Enabled row above
          ...props
            .filter((m) => m.key !== 'enabled')
            .flatMap((m) => [
              row(propRowKey(ctype, m.key), m.label, [m.key, m.kind]),
              ...(ctype === TIMELINE_DIRECTOR_COMPONENT && m.key === 'timeline'
                ? [row(DIRECTOR_PREVIEW_ROW, 'Edit Preview', ['preview', 'timeline', 'edit'])]
                : []),
            ]),
          ...remove,
        ],
        entity: { ...bind, schema: true },
      });
      continue;
    }
    out.push(
      def
        ? {
            id: componentSectionId(ctype, n),
            title: def.title,
            rows: [
              ...scriptFirst,
              row(COMPONENT_ENABLED_ROW, 'Enabled', ENABLED_KEYWORDS),
              ...def.rows.map((r) => row(r.key, r.label, r.keywords)),
              ...remove,
            ],
            entity: bind,
          }
        : {
            id: componentSectionId(ctype, n),
            title: known ? (registry.components.get(ctype)?.label ?? ctype) : missingLabel(ctype),
            rows: [
              ...scriptFirst,
              row(COMPONENT_ENABLED_ROW, 'Enabled', ENABLED_KEYWORDS),
              row(SUMMARY_ROW, ctype),
              ...remove,
            ],
            entity: { ...bind, unknown: true },
          },
    );
  }
  return o.inactiveTypes && o.inactiveTypes.size > 0
    ? markInactive(out, entity, o.inactiveTypes)
    : out;
}

/** RC02 CC1: the warning when the Main Camera's Live names a shot whose module is disabled. */
function deadLiveShot(
  scene: Scene,
  registry: SceneRegistry,
  entity: Entity,
  inactive: ReadonlyMap<string, string> | undefined,
): string | null {
  if (!inactive || inactive.size === 0) return null;
  const shot = liveShotOf(scene, registry, entity.id);
  if (!shot) return null;
  const role = roleOf(shot, registry);
  const module = role.kind === 'primary' ? inactive.get(role.type) : undefined;
  if (module === undefined || cameraLive(entity) === null) return null;
  return `Live: ${shot.name} is inactive (${module} is disabled): the Main Camera's own view renders.`;
}

/** SC04: the sections of components whose module is disabled: a first row says so. */
function markInactive(
  sections: (SectionSpec & { entity: EntitySectionBinding })[],
  entity: Entity,
  inactive: ReadonlyMap<string, string>,
): (SectionSpec & { entity: EntitySectionBinding })[] {
  return sections.map((s) => {
    const cid = s.entity.componentId;
    const type = cid === undefined ? undefined : entity.components.find((c) => c.id === cid)?.type;
    const module = type === undefined ? undefined : inactive.get(type);
    if (module === undefined) return s;
    return {
      ...s,
      title: `${s.title} (inactive)`,
      rows: [row(INACTIVE_ROW, 'Inactive', ['disabled', 'module', 'plugin']), ...s.rows],
      entity: { ...s.entity, inactive: module },
    };
  });
}
