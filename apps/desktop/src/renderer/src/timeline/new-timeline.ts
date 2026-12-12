/**
 * EDITOR window (TB7c, decision 0029 §7 "New timeline", U9): the Timeline panel's New timeline.
 *
 * - The file: `timeline.create` (600 frames at 60 fps, 24000 ticks/s, subFrame; main writes it).
 *   Creating a file is not undoable.
 * - In Edit, the scene part is ONE scene undo step: the new file goes to the director of the
 *   selected entity (else the panel's) when that director has no timeline yet, else a new entity
 *   "Timeline" with a Timeline Director playing it is added (UE "Add Level Sequence").
 * - In Play only the file is created (the scene would not keep a director added there) and the
 *   note says so.
 *
 * Plain data + functions.
 */
import {
  TIMELINE_DIRECTOR_COMPONENT,
  componentDefaultData,
  newComponentId,
  takenComponentIds,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { timelineCreate, type EditorTimelineEditing } from '../api/editor/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import {
  applyEditorScene,
  beginEditorScene,
  cancelEditorScene,
  commitEditorScene,
  editorSceneBusy,
  playingEditorScene,
  type EditorScene,
} from '../scene/scene-store';
import { entityOfPreset, newEntityId, uniqueName } from '../scene/scene-tree';
import type { TimelineDocs } from './docs';
import { entityDirector, type PanelChoice, type PanelDirector } from './panel-model';

export const NEW_TIMELINE_BASE = 'timeline';
export const NEW_TIMELINE_LABEL = 'New timeline';
/** The name of the entity a new director lives on. */
export const NEW_TIMELINE_ENTITY = 'Timeline';

/** `timeline`, else `timeline-2`, `timeline-3`, ... (the first name no file has). */
export function newTimelineName(taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(NEW_TIMELINE_BASE)) return NEW_TIMELINE_BASE;
  for (let i = 2; ; i++) {
    const n = `${NEW_TIMELINE_BASE}-${i}`;
    if (!names.has(n)) return n;
  }
}

export type NewTimelinePlan =
  { kind: 'assign'; entity: string; component: string } | { kind: 'entity' };

/** Where the new file goes in the scene: an empty director (the selected entity's, else the panel's) or a new entity. */
export function newTimelinePlan(
  scene: Scene | null,
  selected: string | null,
  panelDirector: PanelDirector | null,
): NewTimelinePlan {
  const d = entityDirector(scene, selected) ?? panelDirector;
  return d && !d.timeline
    ? { kind: 'assign', entity: d.entity, component: d.component }
    : { kind: 'entity' };
}

/** A new root entity "Timeline" (unique name) with a Timeline Director playing `name`. */
export function newDirectorEntity(scene: Scene, name: string, taken: (id: string) => boolean) {
  const id = newEntityId(taken);
  const e: Entity = entityOfPreset(
    'empty',
    id,
    uniqueName(
      NEW_TIMELINE_ENTITY,
      scene.entities.map((x) => x.name),
    ),
    null,
  );
  const component = newComponentId(takenComponentIds(e));
  e.components = [
    ...e.components,
    {
      id: component,
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: {
        ...componentDefaultData(appSceneRegistry, TIMELINE_DIRECTOR_COMPONENT),
        timeline: name,
      },
    },
  ];
  return { entity: e, component };
}

export type NewTimelineInput = {
  docs: TimelineDocs | null;
  editing: EditorTimelineEditing;
  /** The editor's scene store (null: not loaded: the file only). */
  store: EditorScene | null;
  /** Every timeline file name known (also ones that cannot be read). */
  names: Iterable<string>;
  selected: string | null;
  panelDirector: PanelDirector | null;
};

export type NewTimelineResult = {
  name: string;
  /** What the panel shows next. */
  choice: PanelChoice;
  /** Why only part was done (shown in the toolbar); null: all done. */
  note: string | null;
};

/** Create the file, then (Edit) put it on a director as one scene undo step. Rejects when the file could not be made. */
export async function createNewTimeline(i: NewTimelineInput): Promise<NewTimelineResult> {
  const name = newTimelineName([...i.names, ...(i.docs?.files.keys() ?? [])]);
  await timelineCreate(i.docs, i.editing, { name });
  const file: PanelChoice = { kind: 'file', name };
  const s = i.store;
  if (!s) return { name, choice: file, note: null };
  if (playingEditorScene(s))
    return {
      name,
      choice: file,
      note: `Created ${name}; in Play only the file is made (add a director in Edit)`,
    };
  const scene = s.doc.scene;
  const plan = newTimelinePlan(scene, i.selected, i.panelDirector);
  if (plan.kind === 'assign') {
    const ok = setEntityValue(
      s,
      plan.entity,
      ['components', plan.component, 'data', 'timeline'],
      name,
      NEW_TIMELINE_LABEL,
    );
    return ok
      ? {
          name,
          choice: { kind: 'director', entity: plan.entity, component: plan.component },
          note: null,
        }
      : { name, choice: file, note: `Created ${name}; the director could not be set` };
  }
  if (editorSceneBusy(s))
    return {
      name,
      choice: file,
      note: `Created ${name}; the scene is busy (add a director later)`,
    };
  const taken = new Set([...scene.entities, ...s.doc.runtime.entities].map((e) => e.id));
  const { entity, component } = newDirectorEntity(scene, name, (id) => taken.has(id));
  beginEditorScene(s, NEW_TIMELINE_LABEL);
  try {
    applyEditorScene(s, { op: 'add', entities: [entity] });
    commitEditorScene(s);
  } catch (e) {
    cancelEditorScene(s);
    const why = e instanceof Error ? e.message : String(e);
    return { name, choice: file, note: `Created ${name}; no director added (${why})` };
  }
  return { name, choice: { kind: 'director', entity: entity.id, component }, note: null };
}
