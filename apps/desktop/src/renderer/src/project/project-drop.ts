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
 * - PF03 (review authz F3): a payload is accepted only when its kind is known and its path has the
 *   kind's shape (`payloadProblem`: project-relative per `isProjectRelPath`, or an app recording
 *   `/recordings/<file>`); the decoder and the plan both check it.
 * - PF03 (completeness F7): `placePlan` = the context menu's "Place in Scene" (the drop on the
 *   Hierarchy's empty space: at the root, identity transform).
 */
import {
  isSdfMapFile,
  TEXTURES_DIR,
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  postFieldPath,
  postFieldRaw,
  postVolumes,
  primaryData,
  primaryDataPath,
  primaryType,
  type Scene,
  type ScenePath,
  type SceneRegistry,
} from '@render-riff/scene';
import { AUDIO_DIR, isAudioPath } from '../../../shared/audio-files';
import type { FileImportResult } from '../../../shared/file-import';
import { isProjectRelPath, nameProblem } from '../../../shared/project-files';
import { RECORDINGS_FOLDER, type FileKind, type ProjectItem } from './project-model';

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
  'texture',
  'audio',
  'other',
];

/** The drag data of an item; folders and project.json are not dragged (null). */
export function dragPayloadOf(item: ProjectItem): ProjectDragPayload | null {
  if (item.kind === 'dir' || item.kind === 'project') return null;
  // CA2: audio is used from `audio/` only (a file elsewhere is greyed and not dragged)
  if (item.kind === 'audio' && !isAudioPath(item.path)) return null;
  return { kind: item.kind, path: item.path };
}

export const encodeDragPayload = (p: ProjectDragPayload): string => JSON.stringify(p);

/**
 * PF03 (review authz F3): why `p` is not a payload a Project panel item could carry (null = it
 * is): a known kind, and a project-relative path (`isProjectRelPath`: no `..`, no absolute or
 * drive path, no dot-segments) or, for a recording, also `/recordings/<file>` (the app's
 * recordings folder, a plain file name).
 */
export function payloadProblem(p: { kind: unknown; path: unknown }): string | null {
  if (typeof p.kind !== 'string' || !FILE_KINDS.includes(p.kind)) return 'not a Project panel item';
  if (typeof p.path !== 'string') return 'not a Project panel item';
  const prefix = `${RECORDINGS_FOLDER}/`;
  if (p.kind === 'recording' && p.path.startsWith(prefix))
    return nameProblem(p.path.slice(prefix.length)) === null
      ? null
      : `${p.path} is not a recording of the app`;
  return isProjectRelPath(p.path) ? null : `${p.path} is not a project path`;
}

export function decodeDragPayload(text: string): ProjectDragPayload | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v !== 'object' || v === null) return null;
    const { kind, path } = v as Record<string, unknown>;
    if (payloadProblem({ kind, path }) !== null) return null;
    return { kind: kind as FileKind, path: path as string };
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
      /** Values set in the new entity's primary data (path inside its `data`). */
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
  texture: 'a texture',
  audio: 'an audio file',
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
  const bad = payloadProblem(p);
  if (bad) return refuse(bad);
  if (target.kind === 'field') {
    const e = scene.entities.find((x) => x.id === target.entity);
    const want = target.field === 'lut' ? 'lut' : 'sdf';
    if (p.kind !== want)
      return refuse(
        `${KIND_NAMES[p.kind]} cannot go into the ${target.field === 'lut' ? 'LUT file' : 'SDF map'} field`,
      );
    if (!e || target.readOnly) return refuse('this field cannot be edited');
    if (target.field === 'lut') {
      if (primaryType(e) !== POST_PROCESS_ACTOR) return refuse('not a Post Process Volume');
      const l = lutPathOf(p);
      if ('reason' in l) return refuse(l.reason);
      return {
        ok: true,
        kind: 'set',
        entity: e.id,
        path: primaryDataPath(e, ...postFieldPath(POST_LUT_PATH_ID)),
        value: l.lut,
        label: 'Set LUT file',
      };
    }
    if (primaryType(e) !== 'sdf') return refuse('not an SDF Object');
    const m = sdfMapOf(p);
    if ('reason' in m) return refuse(m.reason);
    return {
      ok: true,
      kind: 'set',
      entity: e.id,
      path: primaryDataPath(e, 'map'),
      value: m.map,
      label: 'Set SDF map',
    };
  }
  // the Scene view / the Hierarchy: place a new actor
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
  return addPlan(p, parent, position);
}

/**
 * PF03 (completeness F7): the context menu's "Place in Scene": what a drop on the Hierarchy's
 * empty space does (a new actor at the root, identity transform), or why not.
 */
export function placePlan(p: ProjectDragPayload): DropPlan {
  const bad = payloadProblem(p);
  if (bad) return refuse(bad);
  return addPlan(p, null, null);
}

function addPlan(p: ProjectDragPayload, parent: string | null, position: V3 | null): DropPlan {
  if (p.kind === 'recording')
    return refuse(
      'a recording is not a scene object: double-click it to make it the capture playback clip',
    );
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

/**
 * PF03 (review concurrency C6 remainder): `lutApplyTarget` plus whether that volume already uses
 * `path` (`same`: nothing to edit, so a repeated double-click / Enter adds no second undo step).
 */
export function lutApplyPlan(
  scene: Scene,
  selected: readonly string[],
  r: SceneRegistry,
  path: string,
): { ok: true; id: string; same: boolean } | { ok: false; reason: string } {
  const t = lutApplyTarget(scene, selected, r);
  if (!t.ok) return t;
  const e = scene.entities.find((x) => x.id === t.id);
  const data = e && primaryData(e);
  const now = data ? postFieldRaw(data, POST_LUT_PATH_ID) : undefined;
  return { ok: true, id: t.id, same: now === path };
}

/** "2 images into textures/, 3 audio files into audio/". */
function counts(files: readonly string[]): string {
  const audio = files.filter((f) => f.startsWith(`${AUDIO_DIR}/`)).length;
  const n = (count: number, what: string, dir: string) =>
    count === 0 ? [] : [`${count} ${what}${count === 1 ? '' : 's'} into ${dir}/`];
  return [
    ...n(files.length - audio, 'image', TEXTURES_DIR),
    ...n(audio, 'audio file', AUDIO_DIR),
  ].join(', ');
}

/**
 * CA2 (decision 0037 §2.1): what to tell the user after audio files dropped from the OS were
 * copied into `audio/` (`status`: the copies; `error`: what was refused). Pure.
 */
export function importMessages(r: FileImportResult): {
  status: string | null;
  error: string | null;
} {
  if (!r.ok) return { status: null, error: `import failed: ${r.reason}` };
  const names = r.imported.map((i) => i.file);
  const status =
    names.length === 0
      ? null
      : names.length === 1
        ? `Copied ${names[0]}`
        : `Copied ${counts(names)}`;
  const why = (s: { from: string; reason: string }) =>
    `${s.from.split(/[\\/]/).pop() || s.from}: ${s.reason}`;
  const error =
    r.skipped.length === 0
      ? null
      : r.imported.length === 0 && r.skipped.length === 1
        ? `not copied: ${why(r.skipped[0]!)}`
        : `${r.skipped.length} not copied: ${r.skipped.slice(0, 3).map(why).join('; ')}${r.skipped.length > 3 ? '; ...' : ''}`;
  return { status, error };
}
