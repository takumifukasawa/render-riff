/**
 * TBK3 (decision 0032 D3 / D5 / D6): the Inspector's key markers as data.
 *
 * - Which rows have a marker: `markerFieldOfRow` (an entity row whose `fieldPathOfRow` is a
 *   recordable field) and `markerFieldOfParam` (a numeric `ParamRow`, U4 b). Built once per row.
 */
import type { Entity, SceneRegistry } from '@render-riff/scene';
import { markerField, type MarkerField } from '../timeline/key-field';
import type { EntitySectionBinding } from './entity-sections';
import { fieldPathOfRow } from './keep-paths';

/** The marker field of an entity row (null: the row has no slot, D3). */
export function markerFieldOfRow(
  b: EntitySectionBinding | undefined,
  key: string,
  entity: Entity,
  registry: SceneRegistry,
): MarkerField | null {
  const path = fieldPathOfRow(b, key, entity, registry);
  if (!path) return null;
  const f = markerField({ kind: 'path', entity, registry, path });
  return 'problem' in f ? null : f;
}

/** The marker field of a numeric param row (`channel`: one slider of a colour / vector param). */
export function markerFieldOfParam(param: string, channel?: number): MarkerField {
  const f = markerField({ kind: 'param', param, ...(channel === undefined ? {} : { channel }) });
  return f as MarkerField;
}
