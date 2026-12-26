/**
 * The scene paths an inspector row edits, for "Keep after Stop" (SA07, decision 0022 C): what the
 * row's Keep button marks. Pure. A row with no entry has no Keep button (a read-out, a command
 * button, the name). A row stands for ONE path: a whole transform tuple (`transform.t`), a data
 * key of the actor / component section, or (the summary row of a script / unknown component) the
 * component's whole data = all its props.
 */
import {
  postFieldPath,
  primaryDataPath,
  type Entity,
  type ScenePath,
  type SceneRegistry,
} from '@render-riff/scene';
import { recordableField } from '../timeline/record';
import { COMPONENT_ENABLED_ROW, SUMMARY_ROW, type EntitySectionBinding } from './entity-sections';
import { paramKey } from './inspector-model';
import { meshParamOfRow } from './mesh-values';
import { POST_VOLUME_DECLS } from './PostProcessRows';

const TRANSFORM_ROWS: Readonly<Record<string, ScenePath>> = {
  'transform-position': ['transform', 't'],
  'transform-rotation': ['transform', 'r'],
  'transform-scale': ['transform', 's'],
};

/** Actor / component data key of a row key (the section's `data` object). */
const DATA_KEYS: Readonly<Record<string, string>> = {
  'camera-live': 'live',
  'camera-blend': 'blend',
  'camera-blend-in': 'blendIn',
  'mesh-color': 'color',
  'light-color': 'color',
  'light-intensity': 'intensity',
  'light-range': 'range',
  'light-inner-angle': 'innerAngle',
  'light-outer-angle': 'outerAngle',
  'light-cast-shadows': 'castShadows',
  'sdf-map': 'map',
  'sdf-size': 'size',
  'sdf-color': 'color',
  'capture-camera-enabled': 'enabled',
};

const POST_KEYS: ReadonlyMap<string, ScenePath> = new Map(
  POST_VOLUME_DECLS.map(({ id }) => [`post-${paramKey(id)}`, postFieldPath(id)]),
);

/** M1b: rows of a mesh's material params (`data.params.<name>`). */
const MESH_PARAM_ROWS: Readonly<Record<string, string>> = {
  'mesh-roughness': 'roughness',
  'mesh-metallic': 'metallic',
  'mesh-emissive': 'emissive',
  'mesh-emissiveIntensity': 'emissiveIntensity',
  'mesh-uvScale': 'uvScale',
};

/** The data key a row of this section edits, or null. */
function dataKeyOf(b: EntitySectionBinding, key: string): string | null {
  const known = DATA_KEYS[key];
  if (known) return known;
  if (key === COMPONENT_ENABLED_ROW || key.endsWith('-enabled')) return 'enabled';
  // camera / virtual camera lens: `camera-fov`, `vcam-near`, ...
  const lens = /^(?:camera|vcam)-(fov|near|far)$/.exec(key);
  if (lens) return lens[1]!;
  // a mover component's rows: `orbit-distance`, `follow-target`, ...
  const owner = b.component ?? b.actor;
  if (owner && key.startsWith(`${owner}-`)) return key.slice(owner.length + 1);
  return null;
}

/**
 * The path row `key` of the entity section `b` edits (null: nothing to keep). `entity` = the
 * section's entity (required): an actor-section row's path is inside its role data (`primaryDataPath`).
 */
export function keepPathOfRow(
  b: EntitySectionBinding | undefined,
  key: string,
  entity: Entity,
): ScenePath | null {
  if (!b) return null;
  if (b.component === null && b.actor === undefined) return TRANSFORM_ROWS[key] ?? null;
  const base: ScenePath | null =
    b.component !== null
      ? b.componentId !== undefined
        ? ['components', b.componentId, 'data']
        : null
      : primaryDataPath(entity);
  if (!base) return null;
  if (key === SUMMARY_ROW) return b.component !== null ? base : null;
  if (b.component === null && key.startsWith('post-')) {
    const p = POST_KEYS.get(key);
    return p ? [...base, ...p] : null;
  }
  const param = MESH_PARAM_ROWS[key] ?? meshParamOfRow(key);
  if (param) return [...base, 'params', param];
  const k = dataKeyOf(b, key);
  return k ? [...base, k] : null;
}

/**
 * TBK3 (decision 0032 D3): the field path of a row's key marker: the row's Keep path when it is a
 * recordable field (`recordableField`: a transform tuple or a numeric / vec3 / colour prop of a
 * component), else null (no slot: the name, Enabled, a summary row, a non-numeric prop, a nested
 * post-process prop). Decided by the row kind, never by state.
 */
export function fieldPathOfRow(
  b: EntitySectionBinding | undefined,
  key: string,
  entity: Entity,
  registry: SceneRegistry,
): ScenePath | null {
  const path = keepPathOfRow(b, key, entity);
  if (!path || 'problem' in recordableField(entity, registry, path)) return null;
  return path;
}
