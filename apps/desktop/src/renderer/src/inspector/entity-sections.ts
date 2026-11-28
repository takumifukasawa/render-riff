/**
 * The inspector sections of a selected scene entity (SC03, decision 0013: the selection's
 * sections first, then the global ones). Pure. Fixed sections: Entity (name) and Transform
 * (position, rotation in Euler degrees, scale). Then one section per component, in the entity's
 * key order, from a small registry keyed by component type: a component type registers its
 * section (title + rows; the React side renders each row by key), so a new type (grid, capture
 * source, ...) only adds a registration. A type without one shows a read-only summary row.
 *
 * Section ids: `entity`, `entity-transform`, `entity-c-<type>` (the inspector remembers open /
 * closed per id, so it is the same for every entity).
 */
import type { Entity } from '@render-riff/scene';
import type { CustomRowSpec, SectionSpec } from './inspector-model';

export type EntityRowDef<R> = {
  key: string;
  label: string;
  keywords?: readonly string[];
  /** The row's control (React side: a render function). */
  render: R;
};

export type ComponentSectionDef<R> = {
  /** Component type (key in `entity.components`). */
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
  /** Null for the fixed Entity / Transform sections. */
  component: string | null;
  /** The component type has no registered section: rows = one read-only summary. */
  unknown?: boolean;
};

export const ENTITY_SECTION = 'entity';
export const TRANSFORM_SECTION = 'entity-transform';
export const componentSectionId = (type: string) => `entity-c-${type}`;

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

/** The sections of `entity`, in order: Entity, Transform, then its components. */
export function entitySectionSpecs<R>(
  entity: Entity,
  reg: ComponentSectionRegistry<R>,
): (SectionSpec & { entity: EntitySectionBinding })[] {
  const out: (SectionSpec & { entity: EntitySectionBinding })[] = [
    {
      id: ENTITY_SECTION,
      title: 'Entity',
      rows: [row('entity-name', 'Name')],
      entity: { id: entity.id, component: null },
    },
    {
      id: TRANSFORM_SECTION,
      title: 'Transform',
      rows: [
        row('transform-position', 'Position', ['translate', 'move']),
        row('transform-rotation', 'Rotation', ['euler', 'rotate']),
        row('transform-scale', 'Scale', ['size']),
      ],
      entity: { id: entity.id, component: null },
    },
  ];
  for (const type of Object.keys(entity.components)) {
    const def = findComponentSection(reg, type);
    out.push(
      def
        ? {
            id: componentSectionId(type),
            title: def.title,
            rows: def.rows.map((r) => row(r.key, r.label, r.keywords)),
            entity: { id: entity.id, component: type },
          }
        : {
            id: componentSectionId(type),
            title: type,
            rows: [row(SUMMARY_ROW, type)],
            entity: { id: entity.id, component: type, unknown: true },
          },
    );
  }
  return out;
}
