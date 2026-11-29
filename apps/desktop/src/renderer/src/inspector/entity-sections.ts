/**
 * The inspector sections of a selected scene entity (SC03, decision 0013: the selection's
 * sections first, then the global ones). Pure. A401 (decision 0015 actors):
 * - Entity: the header row (actor type icon + label, a sub-type dropdown when the type has more
 *   than one, e.g. Light Directional / Point), the name, and "Add Component" (the registry's
 *   addable components; empty state when there are none).
 * - Transform (position, rotation in Euler degrees, scale).
 * - The actor's own section (its data; title = the type label), then one section per extra
 *   component in the entity's key order, each with a Remove row unless the actor type requires
 *   it. Sections come from a small registry keyed by type id (actor and component types share one
 *   id space): a type registers its section (title + rows; the React side renders each row by
 *   key). A registered type without a section shows a read-only summary row.
 * - A Missing actor type / component (not registered, 0015 "Unknown types"): titled
 *   "Missing: <type> (extension not loaded)", a read-only summary; a Missing actor's other rows are
 *   read-only except the name (`EntitySectionBinding.missing`).
 *
 * Section ids: `entity`, `entity-transform`, `entity-a-<type>`, `entity-c-<type>` (the inspector
 * remembers open / closed per id, so it is the same for every entity of that type).
 */
import {
  actorLabel,
  isMissingActor,
  missingLabel,
  type Entity,
  type SceneRegistry,
} from '@render-riff/scene';
import type { CustomRowSpec, SectionSpec } from './inspector-model';

export type EntityRowDef<R> = {
  key: string;
  label: string;
  keywords?: readonly string[];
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
  /** The actor type of the actor section. */
  actor?: string;
  /** The type has no registered section: rows = one read-only summary. */
  unknown?: boolean;
  /** The entity's actor type is Missing: every row but the name is read-only. */
  missing?: boolean;
  /** A registered actor type without a section whose data has `enabled`: an Enabled toggle. */
  autoEnabled?: boolean;
};

export const ENTITY_SECTION = 'entity';
export const TRANSFORM_SECTION = 'entity-transform';
export const actorSectionId = (type: string) => `entity-a-${type}`;
export const componentSectionId = (type: string) => `entity-c-${type}`;
/** Row keys of the Entity section's header / Add Component and a component's Remove. */
export const TYPE_ROW = 'entity-type';
export const ADD_COMPONENT_ROW = 'entity-add-component';
export const REMOVE_COMPONENT_ROW = 'component-remove';
export const ENABLED_KEYWORDS: readonly string[] = ['on', 'off', 'visible', 'show', 'hide'];

const row = (key: string, label: string, keywords?: readonly string[]): CustomRowSpec => ({
  kind: 'custom',
  key,
  label,
  ...(keywords ? { keywords } : {}),
});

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

/** The sections of `entity`, in order: Entity, Transform, its actor, then its components. */
export function entitySectionSpecs<R>(
  entity: Entity,
  reg: ComponentSectionRegistry<R>,
  registry: SceneRegistry,
): (SectionSpec & { entity: EntitySectionBinding })[] {
  const missing = isMissingActor(registry, entity);
  const m = missing ? { missing: true } : {};
  const out: (SectionSpec & { entity: EntitySectionBinding })[] = [
    {
      id: ENTITY_SECTION,
      title: 'Entity',
      rows: [
        row(TYPE_ROW, 'Type', ['actor', 'kind', 'sub-type', 'missing']),
        row('entity-name', 'Name'),
        row(ADD_COMPONENT_ROW, 'Components', ['add component']),
      ],
      entity: { id: entity.id, component: null, ...m },
    },
    {
      id: TRANSFORM_SECTION,
      title: 'Transform',
      rows: [
        row('transform-position', 'Position', ['translate', 'move']),
        row('transform-rotation', 'Rotation', ['euler', 'rotate']),
        row('transform-scale', 'Scale', ['size']),
      ],
      entity: { id: entity.id, component: null, ...m },
    },
  ];
  const type = entity.actor.type;
  const actorDef = findComponentSection(reg, type);
  if (!missing && !actorDef && typeof entity.actor.data['enabled'] === 'boolean')
    out.push({
      id: actorSectionId(type),
      title: actorLabel(registry, entity),
      rows: [row(`${type}-enabled`, 'Enabled', ENABLED_KEYWORDS)],
      entity: { id: entity.id, component: null, actor: type, autoEnabled: true },
    });
  else if (missing || !actorDef)
    out.push({
      id: actorSectionId(type),
      title: missing ? missingLabel(type) : actorLabel(registry, entity),
      rows: [row(SUMMARY_ROW, type)],
      entity: { id: entity.id, component: null, actor: type, unknown: true, ...m },
    });
  else if (actorDef.rows.length > 0)
    out.push({
      id: actorSectionId(type),
      title: actorDef.title,
      rows: actorDef.rows.map((r) => row(r.key, r.label, r.keywords)),
      entity: { id: entity.id, component: null, actor: type },
    });
  const required = new Set(registry.actors.get(type)?.requiredComponents ?? []);
  for (const ctype of Object.keys(entity.components)) {
    const known = registry.components.has(ctype);
    const def = known ? findComponentSection(reg, ctype) : undefined;
    const remove = required.has(ctype) ? [] : [row(REMOVE_COMPONENT_ROW, 'Remove', ['delete'])];
    out.push(
      def
        ? {
            id: componentSectionId(ctype),
            title: def.title,
            rows: [...def.rows.map((r) => row(r.key, r.label, r.keywords)), ...remove],
            entity: { id: entity.id, component: ctype, ...m },
          }
        : {
            id: componentSectionId(ctype),
            title: known ? (registry.components.get(ctype)?.label ?? ctype) : missingLabel(ctype),
            rows: [row(SUMMARY_ROW, ctype), ...remove],
            entity: { id: entity.id, component: ctype, unknown: true, ...m },
          },
    );
  }
  return out;
}
