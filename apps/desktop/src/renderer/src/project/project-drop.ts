/**
 * PB04 (decision 0016 Q122-Q123): what a Project panel item does when it is dragged onto the
 * Scene view, the Hierarchy or a Details (inspector) field, and where a LUT double-click applies.
 * Pure: the drag payload (custom MIME data `{kind, path}`), the drop plan (item + target -> ONE
 * edit or the reason it is refused), the Scene view placement point and the LUT target. The DOM
 * side is project-dnd.ts; the edit runs through scene-edits.ts (one transaction, one undo step).
 * vitest `project-drop.test.ts`.
 *
 * - SDF map (`sdf/<name>.glsl`) -> a new SDF Object with that `map`; onto the SDF map field = set it.
 * - LUT (`<folder>/<name>.cube`) -> a new Post Process Volume using it; onto the LUT file field =
 *   set it.
 * - Recording: not placed (the capture playback is one clip for the app, not a scene object; the
 *   iPhone Source actor has no clip field): refused with the double-click hint.
 * - Anything else (shaders, scenes, images, ...): refused (the no-drop cursor).
 */
import {
  isSdfMapFile,
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  postFieldPath,
  postVolumes,
  type Scene,
  type ScenePath,
  type SceneRegistry,
} from '@render-riff/scene';
import type { FileKind, ProjectItem } from './project-model';

/** The custom MIME type of a Project panel drag (the data is `encodeDragPayload`). */
export const PROJECT_ITEM_MIME = 'application/x-render-riff-project-item';

export type ProjectDragPayload = { kind: FileKind; path: string };

const FILE_KINDS: readonly string[] = [
  'shader',
  'sdf',
  'scene',
  'recording',
  'lut',
  'image',
  'other',
];

/** The drag data of an item; folders and project.json are not dragged (null). */
export function dragPayloadOf(item: ProjectItem): ProjectDragPayload | null {
  if (item.kind === 'dir' || item.kind === 'project') return null;
  return { kind: item.kind, path: item.path };
}

export const encodeDragPayload = (p: ProjectDragPayload): string => JSON.stringify(p);

export function decodeDragPayload(text: string): ProjectDragPayload | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v !== 'object' || v === null) return null;
    const { kind, path } = v as Record<string, unknown>;
    if (typeof kind !== 'string' || !FILE_KINDS.includes(kind) || typeof path !== 'string')
      return null;
    return { kind: kind as FileKind, path };
  } catch {
    return null;
  }
}

export type V3 = [number, number, number];

export type ProjectDropTarget =
  /** The Scene view: `point` = the world point to place at (`dropPoint`). */
  | { kind: 'scene-view'; point: V3 }
  /** The Hierarchy: a row (`parent` = its id, the new actor becomes its child) or the empty space (null). */
  | { kind: 'hierarchy'; parent: string | null }
  /** A Details field of entity `entity`. */
  | { kind: 'field'; field: 'lut' | 'sdf-map'; entity: string; readOnly?: boolean };

export type DropPlan =
  | {
      ok: true;
      kind: 'add';
      /** The Add preset (scene-tree.ts `presetOf`). */
      preset: string;
      parent: string | null;
      /** The new actor's position (null = identity: a child keeps its parent's place). */
      position: V3 | null;
      /** Values set in the new actor's data (path inside `actor.data`). */
      data: { path: ScenePath; value: string }[];
    }
  | { ok: true; kind: 'set'; entity: string; path: ScenePath; value: string; label: string }
  | { ok: false; reason: string };

const refuse = (reason: string): DropPlan => ({ ok: false, reason });

/** `sdf/<name>.glsl` -> `<name>.glsl` (the SDF actor's `map`), else the reason. */
function sdfMapOf(p: ProjectDragPayload): { map: string } | { reason: string } {
  const segs = p.path.split('/');
  const name = segs[1] ?? '';
  if (segs.length !== 2 || segs[0] !== 'sdf' || !isSdfMapFile(name))
    return { reason: `${p.path} is not an SDF map (SDF maps are sdf/<name>.glsl)` };
  return { map: name };
}

/** `<folder>/<name>.cube` (the grade LUT loads only that shape), else the reason. */
function lutPathOf(p: ProjectDragPayload): { lut: string } | { reason: string } {
  const segs = p.path.split('/');
  if (segs.length !== 2 || !p.path.toLowerCase().endsWith('.cube'))
    return {
      reason: `${p.path} is not loadable: the grade LUT loads only a .cube one folder under the project`,
    };
  return { lut: p.path };
}

const KIND_NAMES: Record<FileKind, string> = {
  shader: 'a shader',
  sdf: 'an SDF map',
  scene: 'a scene',
  recording: 'a recording',
  lut: 'a LUT',
  image: 'an image',
  project: 'the project file',
  other: 'this file',
};

const LUT_DATA_PATH: ScenePath = postFieldPath(POST_LUT_PATH_ID);

/** What dropping `p` on `target` does: one edit, or why nothing happens (the no-drop cursor). */
export function dropPlan(
  p: ProjectDragPayload,
  target: ProjectDropTarget,
  scene: Scene,
  runtime: Scene,
): DropPlan {
  if (target.kind === 'field') {
    const e = scene.entities.find((x) => x.id === target.entity);
    const want = target.field === 'lut' ? 'lut' : 'sdf';
    if (p.kind !== want)
      return refuse(
        `${KIND_NAMES[p.kind]} cannot go into the ${target.field === 'lut' ? 'LUT file' : 'SDF map'} field`,
      );
    if (!e || target.readOnly) return refuse('this field cannot be edited');
    if (target.field === 'lut') {
      if (e.actor.type !== POST_PROCESS_ACTOR) return refuse('not a Post Process Volume');
      const l = lutPathOf(p);
      if ('reason' in l) return refuse(l.reason);
      return {
        ok: true,
        kind: 'set',
        entity: e.id,
        path: ['actor', 'data', ...LUT_DATA_PATH],
        value: l.lut,
        label: 'Set LUT file',
      };
    }
    if (e.actor.type !== 'sdf') return refuse('not an SDF Object');
    const m = sdfMapOf(p);
    if ('reason' in m) return refuse(m.reason);
    return {
      ok: true,
      kind: 'set',
      entity: e.id,
      path: ['actor', 'data', 'map'],
      value: m.map,
      label: 'Set SDF map',
    };
  }
  // the Scene view / the Hierarchy: place a new actor
  if (p.kind === 'recording')
    return refuse(
      'a recording is not a scene object: double-click it to make it the capture playback clip',
    );
  let parent: string | null = null;
  let position: V3 | null = null;
  if (target.kind === 'hierarchy') {
    if (target.parent !== null && runtime.entities.some((e) => e.id === target.parent))
      return refuse('Runtime objects cannot be parents');
    parent =
      target.parent !== null && scene.entities.some((e) => e.id === target.parent)
        ? target.parent
        : null;
  } else position = target.point;
  if (p.kind === 'sdf') {
    const m = sdfMapOf(p);
    if ('reason' in m) return refuse(m.reason);
    return {
      ok: true,
      kind: 'add',
      preset: 'sdf',
      parent,
      position,
      data: [{ path: ['map'], value: m.map }],
    };
  }
  if (p.kind === 'lut') {
    const l = lutPathOf(p);
    if ('reason' in l) return refuse(l.reason);
    return {
      ok: true,
      kind: 'add',
      preset: 'post-process-volume',
      parent,
      position,
      data: [{ path: LUT_DATA_PATH, value: l.lut }],
    };
  }
  return refuse(`${KIND_NAMES[p.kind]} cannot be placed in the scene (drag an SDF map or a LUT)`);
}

/** World units in front of the camera when the ray misses the ground. */
export const DROP_AHEAD = 5;
/** A ground hit farther than this (near the horizon) counts as a miss. */
export const DROP_MAX = 50;

/**
 * Where a Scene view drop places the new actor: the ground plane (y = 0) under the cursor when
 * the ray hits it (within DROP_MAX), else DROP_AHEAD in front of the camera along the ray; the
 * origin without a frame on screen.
 */
export function dropPoint(ray: { o: readonly number[]; d: readonly number[] } | null): V3 {
  if (!ray) return [0, 0, 0];
  const [ox, oy, oz] = ray.o as [number, number, number];
  const [dx, dy, dz] = ray.d as [number, number, number];
  if (dy < -1e-6) {
    const t = -oy / dy;
    if (t > 0 && t <= DROP_MAX) return [ox + dx * t, 0, oz + dz * t];
  }
  return [ox + dx * DROP_AHEAD, oy + dy * DROP_AHEAD, oz + dz * DROP_AHEAD];
}

/**
 * Q122: the Post Process Volume a double-clicked LUT is applied to: the selected one, else the
 * only one in the scene, else the reason.
 */
export function lutApplyTarget(
  scene: Scene,
  selected: readonly string[],
  r: SceneRegistry,
): { ok: true; id: string } | { ok: false; reason: string } {
  const vols = postVolumes(scene, r);
  const sel = vols.find((v) => selected.includes(v.id));
  if (sel) return { ok: true, id: sel.id };
  if (vols.length === 1) return { ok: true, id: vols[0]!.id };
  if (vols.length === 0)
    return {
      ok: false,
      reason:
        'no Post Process in the scene: drag the LUT into the Scene view or the Hierarchy to add one',
    };
  return {
    ok: false,
    reason: `the scene has ${vols.length} Post Process Volumes: select the one to apply the LUT to`,
  };
}
