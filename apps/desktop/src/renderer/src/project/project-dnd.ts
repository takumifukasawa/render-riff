/**
 * PB04 (decision 0016 Q123): the DOM side of dragging a Project panel item (HTML5 drag and drop,
 * custom MIME type `PROJECT_ITEM_MIME` carrying `{kind, path}`) onto the Scene view, the Hierarchy
 * or a Details field. The plan (what the drop does, or why not) is the pure project-drop.ts.
 *
 * - The browser hides the drag data until the drop (dragover sees only the types), so the payload
 *   of the drag in progress is also kept here (`startProjectDrag` .. `endProjectDrag`): every drop
 *   target is in this window.
 * - dragover: an accepted plan calls preventDefault (the drop is allowed, copy cursor); a refused
 *   one sets dropEffect `none` (the no-drop cursor: the drop never fires; dockview itself calls
 *   preventDefault on every dragover over its panels, so the drop effect is what decides). The
 *   hovered target is marked `data-project-drop="ok" | "refused"` until the drag leaves / drops.
 * - PB05: while such a drag hovers a dock tab header ~500 ms the tab activates (shell/spring-tabs.ts,
 *   `isProjectDrag` decides which drags count).
 * - PF03 (review authz F3): only a drag that started on a Project panel item of this window counts
 *   (`current`); one carrying the MIME type from elsewhere (another Chromium window keeps custom
 *   drag types) is refused with a reason, and its data is never read. The payload is validated
 *   again by the plan (project-drop.ts `payloadProblem`).
 * - PF03 (completeness F7): `placeProjectItem` = the context menu's "Place in Scene", the same edit
 *   as a drop on the Hierarchy's empty space.
 * - drop: ONE scene edit (scene-edits.ts: one transaction, one undo step; while playing it goes
 *   into the Play override like every edit, P404), the new actor is selected.
 */
import { addEntity, setEntityValue } from '../scene/scene-edits';
import type { EditorScene } from '../scene/scene-store';
import { getAppSelection, setSelection } from '../selection/selection';
import { entityItems } from '../hierarchy/hierarchy-state';
import { hasAudioExtension } from '../../../shared/audio-files';
import type { FileImportResult } from '../../../shared/file-import';
import { textureOfPath } from '../../../shared/project-texture-refs';
import {
  PROJECT_ITEM_MIME,
  dropPlan,
  encodeDragPayload,
  type DropPlan,
  type ProjectDragPayload,
  type ProjectDropTarget,
  placePlan,
} from './project-drop';

/** The part of a (React or DOM) drag event used here. */
export type DragLike = {
  dataTransfer: DataTransfer | null;
  /** The drop target element: it gets `data-project-drop="ok" | "refused"` while hovered. */
  currentTarget?: EventTarget | null;
  preventDefault(): void;
};

/** The hovered target's mark (`data-project-drop`): styling hook + what tests read. */
function markTarget(e: DragLike, mark: 'ok' | 'refused' | null): void {
  const el = e.currentTarget;
  if (!(el instanceof HTMLElement)) return;
  if (mark === null) delete el.dataset['projectDrop'];
  else el.dataset['projectDrop'] = mark;
}

/** dragleave on a target (not into one of its children): drop the mark. */
export function leaveProjectDrop(e: DragLike & { relatedTarget?: EventTarget | null }): void {
  const el = e.currentTarget;
  const to = e.relatedTarget;
  if (el instanceof Node && to instanceof Node && el.contains(to)) return;
  markTarget(e, null);
}

let current: ProjectDragPayload | null = null;

/** dragstart on a Project panel item. */
export function startProjectDrag(e: DragLike, p: ProjectDragPayload): void {
  current = p;
  const dt = e.dataTransfer;
  if (!dt) return;
  dt.setData(PROJECT_ITEM_MIME, encodeDragPayload(p));
  dt.effectAllowed = 'copy';
}

/** dragend (or a drop): the drag is over. */
export function endProjectDrag(): void {
  current = null;
}

/**
 * Whether `dt` is a Project panel drag (its MIME type is among the types; the data itself is
 * hidden until the drop). PB05: the dock's spring-loaded tabs react to this kind of drag only.
 */
export function isProjectDrag(dt: DataTransfer | null): dt is DataTransfer {
  return !!dt && Array.from(dt.types).includes(PROJECT_ITEM_MIME);
}

/** Why a drag with the Project MIME type that did not start in this window is refused. */
export const FOREIGN_DRAG_REASON = 'only items dragged from this Project panel can be dropped here';

/**
 * The Project panel item being dragged: null = not a Project panel drag (left to others); a
 * reason = the MIME type is there but the drag did not start on an item of this window (PF03).
 */
export function projectDragOf(e: DragLike): ProjectDragPayload | { reason: string } | null {
  if (!isProjectDrag(e.dataTransfer)) return null;
  return current ?? { reason: FOREIGN_DRAG_REASON };
}

/** The plan for the drag of `e` on `target` (null: not a Project panel drag). */
function planOf(
  e: DragLike,
  target: ProjectDropTarget,
  store: EditorScene | null,
): DropPlan | null {
  const p = projectDragOf(e);
  if (!p) return null;
  if ('reason' in p) return { ok: false, reason: p.reason };
  return store
    ? dropPlan(p, target, store.doc.scene, store.doc.runtime)
    : { ok: false, reason: 'the scene is still loading' };
}

/**
 * dragover / dragenter on a drop target: the plan for `target`, with the cursor set from it.
 * Null = not a Project panel drag (left to others).
 */
export function overProjectDrop(
  e: DragLike,
  target: ProjectDropTarget,
  store: EditorScene | null,
): DropPlan | null {
  const plan = planOf(e, target, store);
  if (!plan) return null;
  if (plan.ok) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  } else if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  markTarget(e, plan.ok ? 'ok' : 'refused');
  return plan;
}

/** Runs a plan (one undo step) and selects the new actor; `ok` false = nothing changed. */
function runPlan(plan: DropPlan, store: EditorScene): DropPlan {
  if (!plan.ok) return plan;
  if (plan.kind === 'add') {
    const id = addEntity(store, plan.preset, plan.parent, {
      ...(plan.position ? { position: plan.position } : {}),
      data: plan.data,
    });
    if (id === null) return { ok: false, reason: 'the scene refused the new actor (see Console)' };
    setSelection(getAppSelection(), entityItems([id]));
    return plan;
  }
  if (!setEntityValue(store, plan.entity, plan.path, plan.value, plan.label))
    return { ok: false, reason: 'the scene refused the value (see Console)' };
  return plan;
}

/**
 * drop on a target: runs the plan (one undo step) and selects the new actor / the edited entity.
 * Returns the plan (null: not a Project panel drag); `ok` false = nothing changed (its reason).
 */
export function dropProject(
  e: DragLike,
  target: ProjectDropTarget,
  store: EditorScene | null,
): DropPlan | null {
  const plan = planOf(e, target, store);
  if (!plan) return null;
  e.preventDefault();
  endProjectDrag();
  markTarget(e, null);
  return store ? runPlan(plan, store) : plan;
}

/**
 * PF03 (completeness F7): "Place in Scene" from the context menu: the same edit as a drop on the
 * Hierarchy's empty space (one undo step, the new actor selected), or why not.
 */
export function placeProjectItem(p: ProjectDragPayload, store: EditorScene | null): DropPlan {
  if (!store) return { ok: false, reason: 'the scene is still loading' };
  return runPlan(placePlan(p), store);
}

/**
 * PB04: the drag handlers of a Details field that takes a Project panel item (the SDF map field,
 * the LUT file field): a matching item sets the field (one undo step), any other shows no-drop.
 */
export function fieldDropProps(target: ProjectDropTarget, store: EditorScene) {
  const over = (e: DragLike) => void overProjectDrop(e, target, store);
  return {
    onDragEnter: over,
    onDragOver: over,
    onDragLeave: leaveProjectDrop,
    onDrop: (e: DragLike) => void dropProject(e, target, store),
  };
}

/** CA2: an OS drag (Finder) carrying files, not a drag of a Project panel item. */
export function isOsFileDrag(dt: DataTransfer | null): dt is DataTransfer {
  if (!dt) return false;
  const types = Array.from(dt.types);
  return types.includes('Files') && !types.includes(PROJECT_ITEM_MIME);
}

/** dragover on the Project panel with files from the OS: allowed (copy cursor), marked `ok`. */
export function overOsFiles(e: DragLike): boolean {
  if (!isOsFileDrag(e.dataTransfer)) return false;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  markTarget(e, 'ok');
  return true;
}

const IMAGE = /\.(png|jpe?g|webp)$/i;

/**
 * drop of OS files on the Project panel: main copies the audio files into `audio/` and (M4U) the
 * images into `textures/`. Null = not an OS file drop (left to others) or this window has no API.
 */
export async function dropOsFiles(e: DragLike): Promise<FileImportResult | null> {
  const dt = e.dataTransfer;
  if (!isOsFileDrag(dt)) return null;
  e.preventDefault();
  markTarget(e, null);
  const api = window.api;
  if (!api?.audioFiles || !api.textures) return null;
  const paths = api.audioFiles.pathsOf(Array.from(dt.files));
  if (paths.length === 0) return { ok: false, reason: 'no file paths in the drop' };
  const images = paths.filter((p) => IMAGE.test(p));
  const audio = paths.filter((p) => hasAudioExtension(p));
  const done: Extract<FileImportResult, { ok: true }> = {
    ok: true,
    imported: [],
    skipped: paths
      .filter((p) => !IMAGE.test(p) && !hasAudioExtension(p))
      .map((from) => ({
        from,
        reason: 'not an image (png, jpg, jpeg, webp) or an audio file (wav, flac, ogg, mp3, m4a)',
      })),
  };
  for (const [group, importFiles] of [
    [images, api.textures.importFiles],
    [audio, api.audioFiles.importFiles],
  ] as const) {
    if (group.length === 0) continue;
    const r = await importFiles(group);
    if (r.ok) {
      done.imported.push(...r.imported);
      done.skipped.push(...r.skipped);
    } else done.skipped.push(...group.map((from) => ({ from, reason: r.reason })));
  }
  return done;
}

/**
 * M4U: the drag handlers of a texture row: `take` gets the file name of an image of `textures/`,
 * any other Project panel item shows no-drop.
 */
export function textureDropProps(take: ((file: string) => void) | null) {
  const fileOf = (e: DragLike): string | null => {
    const p = projectDragOf(e);
    return p && 'kind' in p && p.kind === 'texture' ? textureOfPath(p.path) : null;
  };
  const over = (e: DragLike) => {
    if (!isProjectDrag(e.dataTransfer)) return;
    const ok = take !== null && fileOf(e) !== null;
    if (ok) e.preventDefault();
    e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
    markTarget(e, ok ? 'ok' : 'refused');
  };
  return {
    onDragEnter: over,
    onDragOver: over,
    onDragLeave: leaveProjectDrop,
    onDrop: (e: DragLike) => {
      const file = fileOf(e);
      markTarget(e, null);
      if (file === null || take === null) return;
      e.preventDefault();
      endProjectDrag();
      take(file);
    },
  };
}
