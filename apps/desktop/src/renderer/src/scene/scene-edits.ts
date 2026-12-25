/**
 * EDITOR window (SC03): the hierarchy's and the inspector's edits, each ONE transaction (one undo
 * step) through the scene store (scene-store.ts). Authored layer only: runtime-layer entities are
 * not edited here. A refused op (`SceneOpError`) leaves the scene unchanged and returns null /
 * false; nothing throws to the UI. R415: the refusal is reported in the Console panel in plain
 * words and kept for the inspector (scene-refusals.ts).
 *
 * R412 rule: while a drag is open (`editorSceneBusy`: the gizmo or a field scrub holds its
 * coalescing transaction) every other edit here is refused (null / false, nothing recorded) and
 * undo / redo are refused by the history (packages/scene history.ts): the drag stays one undo
 * step, its Escape still restores, and a refused edit never cancels it. Unity does the same
 * (the drag owns the scene until the mouse is released).
 */
import {
  applySceneOps,
  componentById,
  componentDefaultData,
  componentEnabled,
  componentTypeDef,
  hasComponent,
  isMissingRole,
  isPlainObject,
  LIVE_NONE,
  newComponentId,
  nextLive,
  primaryComponent,
  primaryData,
  primaryDataPath,
  requiredComponentsOf,
  rewriteSceneHistory,
  isSceneOpError,
  switchedKindData,
  takenComponentIds,
  type ComponentItem,
  type Entity,
  type JsonObject,
  type Scene,
  type SceneOp,
  type ScenePath,
} from '@render-riff/scene';
import {
  renameRefChanges,
  renameRefOps,
  type RenamedItem,
} from '../../../shared/project-rename-refs';
import { appSceneRegistry } from './app-registry';
import { roleSub, roleTypeId } from './role-def';
import {
  applyEditorScene,
  applyEditorSceneUntracked,
  authoredEditorScene,
  beginEditorScene,
  cancelEditorScene,
  commitEditorScene,
  editorSceneBusy,
  type EditorScene,
} from './scene-store';
import { clearSceneRefusal, reportBusyRefusal, reportOpRefusal } from './scene-refusals';
import {
  baseNameOf,
  defaultIdOf,
  duplicateOp,
  entityOfPreset,
  isAddPreset,
  moveOp,
  newEntityId,
  presetOf,
  topLevelIds,
  uniqueName,
  type DropTarget,
  type MoveResult,
} from './scene-tree';

const allIds = (s: EditorScene) =>
  new Set([...s.doc.scene.entities, ...s.doc.runtime.entities].map((e) => e.id));

export const isAuthored = (scene: Scene, id: string): boolean =>
  scene.entities.some((e) => e.id === id);

/**
 * Runs `body` as one transaction; a refused op rolls everything back (returns null). Refused
 * (null, nothing runs) while a drag is open (R412). R415: every refusal is reported (a Console
 * line; busy ones once per drag) and kept for the inspector (scene-refusals.ts); `entity` is the
 * entity the edit is about (null: structural).
 */
function transact<T>(
  s: EditorScene,
  label: string,
  entity: string | null,
  body: () => T,
): T | null {
  if (editorSceneBusy(s)) {
    reportBusyRefusal(s, label, s.doc.open!.tx);
    return null;
  }
  beginEditorScene(s, label);
  try {
    const r = body();
    commitEditorScene(s);
    clearSceneRefusal(s, entity);
    return r;
  } catch (e) {
    cancelEditorScene(s);
    if (isSceneOpError(e)) {
      reportOpRefusal(s, label, e.message, entity);
      return null;
    }
    throw e;
  }
}

/**
 * Add an entity of Add-menu preset `kind` (R412 / A401: the Hierarchy's Add menu, presets from
 * the registry) under `parent` (an authored entity; null / runtime / missing = the root), named
 * "<Label>" (or "<Label> 1", ... unique among the scene's names). A preset with a default entity
 * (lights, grid, particles, iPhone source) takes that default's reserved id back when it is free,
 * so a deleted default comes back as it was; otherwise a fresh id (never a reserved one). One
 * undo step; returns the id. PB04: `opts` (a Project panel drop) sets the first member's position
 * and data values in the same step (a value the actor refuses = nothing added, reported).
 */
export type AddEntityOptions = {
  /** PB04: the new entity's position (`transform.t`; default: the preset's). */
  position?: readonly [number, number, number];
  /** PB04: values set in the first member's primary data (path inside the data), e.g. an SDF map. */
  data?: readonly { path: ScenePath; value: unknown }[];
};

/** A copy of `data` with `value` at `path` (objects created on the way). */
function withValue(data: JsonObject, path: ScenePath, value: unknown): JsonObject {
  const [head, ...rest] = path;
  if (head === undefined) return data;
  const key = String(head);
  const inner = data[key];
  return {
    ...data,
    [key]: rest.length === 0 ? value : withValue(isPlainObject(inner) ? inner : {}, rest, value),
  };
}

export function addEntity(
  s: EditorScene,
  kind: string,
  parent: string | null,
  opts: AddEntityOptions = {},
): string | null {
  if (!isAddPreset(kind)) return null;
  const p = parent !== null && isAuthored(s.doc.scene, parent) ? parent : null;
  const preset = presetOf(kind)!;
  // S401: a bundle adds each member as its own entity in one step; a plain preset is its own member
  const members = (preset.members ?? [kind]).filter(isAddPreset);
  if (members.length === 0) return null;
  const taken = allIds(s);
  const names = s.doc.scene.entities.map((e) => e.name);
  const entities = members.map((m) => {
    const d = defaultIdOf(m);
    const id = d !== null && !taken.has(d) ? d : newEntityId((x) => taken.has(x));
    taken.add(id);
    const name = uniqueName(baseNameOf(m), names);
    names.push(name);
    return entityOfPreset(m, id, name, p);
  });
  const first = entities[0]!;
  if (opts.position) first.transform = { ...first.transform, t: [...opts.position] };
  const primary = primaryComponent(first, appSceneRegistry);
  if (primary)
    for (const d of opts.data ?? []) primary.data = withValue(primary.data, d.path, d.value);
  const base = baseNameOf(kind);
  return transact(s, `Add ${base}`, null, () => {
    applyEditorScene(s, { op: 'add', entities });
    return entities[0]!.id;
  });
}

/** A cube named "Cube" (unique) under `parent` or at the root; its id. */
export const addCube = (s: EditorScene, parent: string | null): string | null =>
  addEntity(s, 'cube', parent);

/** T416: an SDF object (default sphere map) under `parent` (null / runtime = root); its id. */
export const addSdfObject = (s: EditorScene, parent: string | null): string | null =>
  addEntity(s, 'sdf', parent);

/** Delete the authored entities `ids` with their subtrees (one step). */
export function deleteEntities(s: EditorScene, ids: readonly string[]): boolean {
  const top = topLevelIds(s.doc.scene, ids);
  if (top.length === 0) return false;
  return (
    transact(s, top.length > 1 ? 'Delete' : 'Delete entity', null, () => {
      applyEditorScene(
        s,
        top.map((id): SceneOp => ({ op: 'remove', id })),
      );
      return true;
    }) ?? false
  );
}

/**
 * Duplicate the authored entities `ids` with their subtrees, fresh ids (one step). New root ids.
 * A401: a Missing actor is not duplicated (0015: only rename / reparent / delete).
 */
export function duplicateEntities(s: EditorScene, ids: readonly string[]): string[] | null {
  const top = topLevelIds(s.doc.scene, ids).filter((id) => {
    const e = s.doc.scene.entities.find((x) => x.id === id);
    return e !== undefined && !isMissingRole(appSceneRegistry, e);
  });
  if (top.length === 0) return null;
  return transact(s, 'Duplicate', null, () => {
    const roots: string[] = [];
    for (const id of top) {
      const taken = allIds(s);
      const d = duplicateOp(s.doc.scene, id, (t) => newEntityId((x) => t(x) || taken.has(x)));
      if (!d) continue;
      applyEditorScene(s, d.op);
      roots.push(d.root);
    }
    return roots;
  });
}

/** Rename an authored entity; an empty (trimmed) or unchanged name does nothing. */
export function renameEntity(s: EditorScene, id: string, name: string): boolean {
  const e = s.doc.scene.entities.find((x) => x.id === id);
  const n = name.trim();
  if (!e || n === '' || n === e.name) return false;
  return (
    transact(s, 'Rename', id, () => {
      applyEditorScene(s, { op: 'set', id, path: ['name'], value: n });
      return true;
    }) ?? false
  );
}

/** Move (reparent / reorder) an authored entity; a cycle or a no-op is refused, not applied. */
export function moveEntity(s: EditorScene, id: string, target: DropTarget): MoveResult {
  const m = moveOp(s.doc.scene, id, target);
  if (!m.ok) return m;
  const done = transact(s, 'Move', null, () => {
    applyEditorScene(s, m.op);
    return true;
  });
  return done ? m : { ok: false, reason: 'unknown' };
}

/** Set one value of an authored entity (an inspector field's typed entry: one step). */
export function setEntityValue(
  s: EditorScene,
  id: string,
  path: ScenePath,
  value: unknown,
  label = 'Edit',
): boolean {
  if (!isAuthored(s.doc.scene, id)) return false;
  return (
    transact(s, label, id, () => {
      applyEditorScene(s, { op: 'set', id, path, value });
      return true;
    }) ?? false
  );
}

/** `ops` on authored entities as one undo step (nothing, or refused: false). */
export function applyEntityOps(s: EditorScene, label: string, ops: readonly SceneOp[]): boolean {
  const [first] = ops;
  if (!first) return false;
  return (
    transact(s, label, 'id' in first ? (first.id ?? null) : null, () => {
      applyEditorScene(s, ops);
      return true;
    }) ?? false
  );
}

/**
 * Switch the role (primary component) on / off (its `data.enabled`, SC05 / A401: grid, iPhone source, particles,
 * SDF objects): one step. An absent `enabled` counts as on (`componentEnabled`), so setting it on
 * is a no-op there; a no-op, a missing entity or a refused op records nothing.
 */
export function setActorEnabled(s: EditorScene, id: string, enabled: boolean): boolean {
  const e = s.doc.scene.entities.find((x) => x.id === id);
  if (!e || componentEnabled(primaryData(e) ?? {}) === enabled) return false;
  return setEntityValue(
    s,
    id,
    primaryDataPath(e, 'enabled'),
    enabled,
    `${enabled ? 'Enable' : 'Disable'} ${roleTypeId(e)}`,
  );
}

/**
 * Switch a component on / off (`components.<componentId>.data.enabled`): one step, as
 * `setActorEnabled`.
 */
export function setComponentEnabled(
  s: EditorScene,
  id: string,
  componentId: string,
  enabled: boolean,
): boolean {
  const e = s.doc.scene.entities.find((x) => x.id === id);
  const c = e ? componentById(e, componentId) : undefined;
  if (!c || !isPlainObject(c.data) || componentEnabled(c.data) === enabled) return false;
  return setEntityValue(
    s,
    id,
    ['components', componentId, 'data', 'enabled'],
    enabled,
    `${enabled ? 'Enable' : 'Disable'} ${c.type}`,
  );
}

/**
 * A401 / V604: switch the primary's kind (inspector header, e.g. Light Directional -> Point): ONE
 * set of the primary component's whole data (one undo step; decision 0024 A "Kinds": the kind is
 * never written alone); the id, transform and components stay, the data keeps the values both
 * kinds share and takes the new kind's defaults for the rest (`switchedKindData`).
 */
export function setActorSubType(s: EditorScene, id: string, sub: string): boolean {
  const e = s.doc.scene.entities.find((x) => x.id === id);
  if (!e || roleSub(e) === sub || isMissingRole(appSceneRegistry, e)) return false;
  let data;
  try {
    data = switchedKindData(appSceneRegistry, e, sub);
  } catch {
    return false;
  }
  return setEntityValue(s, id, primaryDataPath(e), data, 'Set type');
}

/**
 * C401 / C402: commands `camera.next` / `camera.previous` / `camera.live <name>`: set the rendering
 * Camera's Live (its `data.live`) along [none (the Main Camera's own view), the enabled shots in
 * hierarchy order], or to the one named `name` (`none` clears it; packages/scene `nextLive`). One
 * undo step (a scene edit: it is saved with the scene and syncs to the output like any edit).
 * False when nothing changes.
 */
export function stepCameraLive(s: EditorScene, how: { step: 1 | -1 } | { name: string }): boolean {
  const r = nextLive(s.doc.scene, appSceneRegistry, how);
  if (!r) return false;
  const name =
    r.live === null
      ? LIVE_NONE
      : (s.doc.scene.entities.find((e) => e.id === r.live)?.name ?? r.live);
  const camera = s.doc.scene.entities.find((e) => e.id === r.camera);
  if (!camera) return false;
  return setEntityValue(s, r.camera, primaryDataPath(camera, 'live'), r.live, `Live: ${name}`);
}

/** C402: clear the rendering Camera's Live (inspector "Clear Live"): one step; false if empty. */
export function clearCameraLive(s: EditorScene): boolean {
  return stepCameraLive(s, { name: LIVE_NONE });
}

/**
 * A401: add a registered component (its default data) to an authored entity: one step. SA01: the
 * item gets a fresh id (`newComponentId`) and is appended (`set ['components', <new id>]`). The
 * Add Component menu still offers only types the entity does not carry (one per type in the UI).
 * V604 (decision 0024 Open 4): a primary type too, while the entity has none (Empty -> Light;
 * its default kind's data; the applier refuses it next to a Missing component); one that requires
 * components brings them in the same set.
 */
export function addComponent(s: EditorScene, id: string, type: string): boolean {
  const def = componentTypeDef(appSceneRegistry, type);
  const e = s.doc.scene.entities.find((x) => x.id === id);
  if (!def || !e || hasComponent(e, type)) return false;
  const cid = newComponentId(takenComponentIds(e));
  const item: ComponentItem = { id: cid, type, data: componentDefaultData(appSceneRegistry, type) };
  const required = requiredComponentsOf(appSceneRegistry, type, [...e.components, item]).filter(
    (c) => !hasComponent(e, c.type),
  );
  if (required.length > 0)
    return setEntityValue(
      s,
      id,
      ['components'],
      [...e.components, item, ...required],
      `Add ${def.label}`,
    );
  return setEntityValue(s, id, ['components', cid], item, `Add ${def.label}`);
}

/**
 * A401: remove component `componentId` (one step; SA01: by its item id); the applier refuses a
 * required one (reported).
 */
export function removeComponent(s: EditorScene, id: string, componentId: string): boolean {
  const e = s.doc.scene.entities.find((x) => x.id === id);
  const c = e ? componentById(e, componentId) : undefined;
  if (!c) return false;
  return setEntityValue(s, id, ['components', componentId], undefined, `Remove ${c.type}`);
}

/**
 * A drag on an inspector field (drag-scrub): `begin` opens a coalescing transaction, every
 * `update` sets the value (live in the output), `end` commits ONE undo step, `cancel` (Escape)
 * rolls back to the value before the drag. Null while another drag is open (R412).
 */
export type ValueDrag = {
  /** Writes `value`; false when it was not written (refused, or the drag's transaction is gone). */
  update: (value: unknown) => boolean;
  end: () => void;
  cancel: () => void;
};

export function beginValueDrag(
  s: EditorScene,
  id: string,
  path: ScenePath,
  label = 'Drag',
): ValueDrag | null {
  if (!isAuthored(s.doc.scene, id)) return null;
  if (editorSceneBusy(s)) {
    reportBusyRefusal(s, label, s.doc.open!.tx);
    return null;
  }
  beginEditorScene(s, label, { coalesce: true });
  const tx = s.doc.open!.tx;
  let open = true;
  // still ours: a scene load, Play or Stop (P404) closes the transaction under the drag; it then
  // edits nothing more (RV02: the rest of a drag never lands on the authored scene as new steps)
  const live = () => {
    if (open && s.doc.open?.tx !== tx) open = false;
    return open;
  };
  return {
    update: (value) => {
      if (!live()) return false;
      try {
        applyEditorScene(s, { op: 'set', id, path, value });
        return true;
      } catch (e) {
        if (!isSceneOpError(e)) throw e;
        return false;
      }
    },
    end: () => {
      if (!live()) return;
      open = false;
      commitEditorScene(s);
    },
    cancel: () => {
      if (!live()) return;
      open = false;
      cancelEditorScene(s);
    },
  };
}

/**
 * Decision 0031 D6 (TBR3a): a gesture that does not write the scene (a Record drag writes timeline
 * keys) still holds the scene the way a drag does: an empty coalescing transaction, so
 * `editorSceneBusy` is true and the R412 guards hold (other edits, `scene.apply`, undo / redo and
 * delete are refused until it ends). Null while another drag is open (reported once, R412).
 * `held()` turns false when a scene load, Play or Stop closed the transaction under the gesture.
 */
export type SceneGestureLock = {
  held: () => boolean;
  /** End the lock (nothing is recorded unless another op joined it, which then is one step). */
  release: () => void;
};

export function beginSceneGestureLock(s: EditorScene, label: string): SceneGestureLock | null {
  if (editorSceneBusy(s)) {
    reportBusyRefusal(s, label, s.doc.open!.tx);
    return null;
  }
  beginEditorScene(s, label, { coalesce: true });
  const tx = s.doc.open!.tx;
  let open = true;
  const held = () => {
    if (open && s.doc.open?.tx !== tx) open = false;
    return open;
  };
  return {
    held,
    release: () => {
      if (!held()) return;
      open = false;
      commitEditorScene(s);
    },
  };
}

/**
 * PB06 (Q124 rewrite): why the open scene's references to a renamed project file / folder cannot
 * follow it right now (a reason), or null (they can, or nothing refers to the item). Asked BEFORE
 * the rename so a refusal leaves everything as it was: a new name a reference could not load,
 * playing (the authored scene is kept aside and comes back on Stop; DA2: also when only that one
 * names the file), a drag in progress (R412).
 */
export function renameFileRefsProblem(s: EditorScene, item: RenamedItem): string | null {
  const shown = renameRefChanges(s.doc.scene, item);
  const authored = s.play === null ? shown : renameRefChanges(authoredEditorScene(s), item);
  const problem = shown.problem ?? authored.problem;
  if (problem !== null) return problem;
  if (shown.changes.length === 0 && authored.changes.length === 0) return null;
  if (s.play !== null) return 'the scene is playing: stop Play first';
  if (editorSceneBusy(s)) return 'an edit is in progress: finish it first';
  return null;
}

/** `e` with its references to `item` renamed (the same object: it has none). */
function withRenamedRefs(e: Entity, item: RenamedItem): Entity {
  const one: Scene = { version: 8, entities: [e] };
  const { changes } = renameRefChanges(one, item);
  return changes.length === 0 ? e : applySceneOps(one, renameRefOps(changes)).scene.entities[0]!;
}

/**
 * DA2: the recorded undo / redo steps name the renamed file by its new name too (what Play keeps
 * aside included), or an Undo / Redo would bring back a name that no file has.
 */
function renameHistoryRefs(s: EditorScene, item: RenamedItem): void {
  const rewrite = (e: Entity) => withRenamedRefs(e, item);
  rewriteSceneHistory(s.doc.scene, s.doc, rewrite);
  if (s.play) rewriteSceneHistory(s.play.authored, s.play, rewrite);
}

/**
 * PB06 / PB07 (Q131): the open scene's references to a renamed project file / folder follow the
 * rename (SDF objects' maps, Post Process Volumes' LUTs, meshes' materials; the same ops main applies to the saved
 * scenes, shared/project-rename-refs.ts), OUTSIDE the undo history: Undo does not revert the
 * reference (UE5: a rename is not undone by Ctrl+Z; rename again to go back), so it never leaves
 * an object pointing to a file that no longer exists; the steps recorded before it follow
 * (`renameHistoryRefs`). The autosave still writes the file. `count`
 * 0 = nothing referred to the item; `ok: false` = refused (`renameFileRefsProblem`, or the scene
 * refused the value), nothing changed.
 */
export function renameFileRefs(
  s: EditorScene,
  item: RenamedItem,
): { ok: true; count: number } | { ok: false; reason: string } {
  const blocked = renameFileRefsProblem(s, item);
  if (blocked !== null) return { ok: false, reason: blocked };
  const { changes } = renameRefChanges(s.doc.scene, item);
  try {
    if (changes.length > 0) applyEditorSceneUntracked(s, renameRefOps(changes));
  } catch (e) {
    if (isSceneOpError(e)) return { ok: false, reason: 'the scene refused the new name' };
    throw e;
  }
  renameHistoryRefs(s, item);
  return { ok: true, count: changes.length };
}
