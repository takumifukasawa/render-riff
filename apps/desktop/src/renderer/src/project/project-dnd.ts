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
 * - drop: ONE scene edit (scene-edits.ts: one transaction, one undo step; while playing it goes
 *   into the Play override like every edit, P404), the new actor is selected.
 */
import { addEntity, setEntityValue } from '../scene/scene-edits';
import type { EditorScene } from '../scene/scene-store';
import { getAppSelection, setSelection } from '../selection/selection';
import { entityItems } from '../hierarchy/hierarchy-state';
import {
  PROJECT_ITEM_MIME,
  decodeDragPayload,
  dropPlan,
  encodeDragPayload,
  type DropPlan,
  type ProjectDragPayload,
  type ProjectDropTarget,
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

/** The Project panel item being dragged (null: none, or another kind of drag). */
export function projectDragOf(e: DragLike, dropping = false): ProjectDragPayload | null {
  const dt = e.dataTransfer;
  if (!isProjectDrag(dt)) return null;
  if (dropping) {
    const p = decodeDragPayload(dt.getData(PROJECT_ITEM_MIME));
    if (p) return p;
  }
  return current;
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
  const p = projectDragOf(e);
  if (!p) return null;
  const plan: DropPlan = store
    ? dropPlan(p, target, store.doc.scene, store.doc.runtime)
    : { ok: false, reason: 'the scene is still loading' };
  if (plan.ok) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  } else if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  markTarget(e, plan.ok ? 'ok' : 'refused');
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
  const p = projectDragOf(e, true);
  if (!p) return null;
  e.preventDefault();
  endProjectDrag();
  markTarget(e, null);
  if (!store) return { ok: false, reason: 'the scene is still loading' };
  const plan = dropPlan(p, target, store.doc.scene, store.doc.runtime);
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
