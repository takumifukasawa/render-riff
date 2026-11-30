/**
 * EDITOR window: the authoritative scene document (SC01, decision 0014 Q17). A thin layer over
 * `@render-riff/scene`'s `SceneDoc` (two layers, transactions, coalescing, undo / redo) that tells
 * its subscribers what changed: the ops as applied (the output sync sends them on), a commit (the
 * autosave saves after a drag ends) and a reset (a scene was loaded: the sync sends a snapshot).
 *
 * Every edit path (hierarchy, inspector, gizmo, MIDI, undo / redo commands; SC03 onwards) goes
 * through these functions. Plain data + functions.
 */
import {
  adoptPlaySceneDoc,
  applySceneDoc,
  applySceneDocUntracked,
  beginPlaySceneDoc,
  beginSceneTx,
  cancelSceneTx,
  canRedoSceneDoc,
  canUndoSceneDoc,
  commitSceneTx,
  createSceneDoc,
  endPlaySceneDoc,
  entitiesProblem,
  loadSceneDoc,
  redoSceneDoc,
  undoSceneDoc,
  validateScene,
  type Scene,
  type SceneDoc,
  type SceneLayer,
  type SceneOp,
  type ScenePlayState,
} from '@render-riff/scene';
// A401: registers the built-in extensions' scene types before any edit is validated
import { appSceneRegistry } from './app-registry';

export type SceneChange =
  | { kind: 'ops'; layer: SceneLayer; ops: SceneOp[] }
  | { kind: 'commit' }
  | { kind: 'reset' }
  /**
   * P404: Play began (`doc.scene` is now a temporary override) or ended (the authored scene is
   * back in `doc.scene`). The sync sends a snapshot; the autosave saves only the authored scene.
   */
  | { kind: 'play'; playing: boolean };

export type EditorScene = {
  name: string;
  doc: SceneDoc;
  /** P404: set while playing (the authored scene + Edit history kept aside), else null. */
  play: ScenePlayState | null;
  readonly listeners: Set<(c: SceneChange) => void>;
};

export function createEditorScene(
  name: string,
  scene: Scene,
  opts: { limit?: number } = {},
): EditorScene {
  return { name, doc: createSceneDoc(scene, opts), play: null, listeners: new Set() };
}

export function subscribeEditorScene(
  s: EditorScene,
  listener: (c: SceneChange) => void,
): () => void {
  s.listeners.add(listener);
  return () => void s.listeners.delete(listener);
}

function emit(s: EditorScene, c: SceneChange): void {
  for (const l of [...s.listeners]) l(c);
}

/** Apply ops (all or nothing; throws `SceneOpError`). Scene-layer ops join the open transaction. */
export function applyEditorScene(
  s: EditorScene,
  ops: SceneOp | readonly SceneOp[],
  layer: SceneLayer = 'scene',
  label?: string,
): SceneOp[] {
  const applied = applySceneDoc(s.doc, ops, layer, label);
  if (applied.length > 0) emit(s, { kind: 'ops', layer, ops: applied });
  if (layer === 'scene' && !s.doc.open && applied.length > 0) emit(s, { kind: 'commit' });
  return applied;
}

/**
 * PB07 (Q131): apply scene-layer ops outside the undo history (a Project panel Rename's reference
 * rewrite). The output window gets the ops and the autosave a commit, like any edit; Undo / Redo
 * stay as they were. Throws `SceneOpError` (nothing changes) or when a transaction is open.
 */
export function applyEditorSceneUntracked(s: EditorScene, ops: readonly SceneOp[]): SceneOp[] {
  const applied = applySceneDocUntracked(s.doc, ops);
  if (applied.length > 0) {
    emit(s, { kind: 'ops', layer: 'scene', ops: applied });
    emit(s, { kind: 'commit' });
  }
  return applied;
}

/** Open a transaction (one undo step); `coalesce` for drags (many sets -> one entry per path). */
export function beginEditorScene(
  s: EditorScene,
  label: string,
  opts: { coalesce?: boolean } = {},
): void {
  beginSceneTx(s.doc, label, opts);
}

export function commitEditorScene(s: EditorScene): void {
  const wasOpen = s.doc.open !== null;
  commitSceneTx(s.doc);
  if (wasOpen && !s.doc.open) emit(s, { kind: 'commit' });
}

/** Roll the open transaction back (e.g. Escape during a drag). */
export function cancelEditorScene(s: EditorScene): void {
  const ops = cancelSceneTx(s.doc);
  if (ops.length > 0) emit(s, { kind: 'ops', layer: 'scene', ops });
  emit(s, { kind: 'commit' });
}

export function undoEditorScene(s: EditorScene): boolean {
  const ops = undoSceneDoc(s.doc);
  if (!ops) return false;
  emit(s, { kind: 'ops', layer: 'scene', ops });
  emit(s, { kind: 'commit' });
  return true;
}

export function redoEditorScene(s: EditorScene): boolean {
  const ops = redoSceneDoc(s.doc);
  if (!ops) return false;
  emit(s, { kind: 'ops', layer: 'scene', ops });
  emit(s, { kind: 'commit' });
  return true;
}

export const canUndoEditorScene = (s: EditorScene): boolean => canUndoSceneDoc(s.doc);
/**
 * R412: a transaction is open (a gizmo / field drag in progress). Undo / redo and every other
 * edit are refused until it ends (scene-edits.ts); the commands are disabled meanwhile.
 */
export const editorSceneBusy = (s: EditorScene): boolean => s.doc.open !== null;
export const canRedoEditorScene = (s: EditorScene): boolean => canRedoSceneDoc(s.doc);

/**
 * C403 Restart: empty the runtime layer (behaviour-created entities) without touching the authored
 * scene, its history or the autosave: runtime-layer `remove` ops for its roots (a removal takes
 * the children with it), sent on to the output like any runtime change. Nothing to do when empty.
 */
export function clearRuntimeEditorScene(s: EditorScene): void {
  const ids = new Set(s.doc.runtime.entities.map((e) => e.id));
  const roots = s.doc.runtime.entities.filter((e) => e.parent === null || !ids.has(e.parent));
  if (roots.length === 0) return;
  applyEditorScene(
    s,
    roots.map((e): SceneOp => ({ op: 'remove', id: e.id })),
    'runtime',
  );
}

/**
 * P404 Play (decision 0015 Q110-Q112): from now on scene edits (inspector, gizmo, hierarchy, MIDI
 * through ops) are a temporary override of the authored scene: they reach the output like any
 * edit but are never autosaved, and undo / redo cover only them. The runtime layer starts empty.
 * No-op while already playing.
 */
export function beginPlayEditorScene(s: EditorScene): void {
  if (s.play) return;
  s.play = beginPlaySceneDoc(s.doc);
  emit(s, { kind: 'play', playing: true });
}

/**
 * P404 Stop: the override, the runtime layer and the Play-time undo history are discarded; the
 * authored scene and the Edit history are back (the output gets a snapshot). No-op in Edit.
 */
export function endPlayEditorScene(s: EditorScene): void {
  const play = s.play;
  if (!play) return;
  s.play = null;
  endPlaySceneDoc(s.doc, play);
  emit(s, { kind: 'play', playing: false });
}

function adoptedLayers(
  s: EditorScene,
  running: { name: string; scene: unknown; runtime: unknown } | null,
): ScenePlayState | null {
  if (!running || running.name !== s.name) return null;
  const scene = validateScene(running.scene, appSceneRegistry);
  const runtime = validateScene(running.runtime, appSceneRegistry);
  if (!scene.ok || !runtime.ok) return null;
  const ids = new Set(scene.scene.entities.map((e) => e.id));
  if (entitiesProblem(runtime.scene.entities, (id) => ids.has(id), appSceneRegistry)) return null;
  return adoptPlaySceneDoc(s.doc, scene.scene, runtime.scene);
}

/**
 * RV02: join the Play the output is already running (this editor page reloaded / crashed while
 * the output played): Play begins over the authored scene the page loaded, and the output's
 * override + runtime layer (`play.link`) become the scene shown and edited. An override of
 * another scene, or one that does not validate, is not taken (Play still begins, from the
 * authored scene: the next snapshot shows that). No-op while already playing.
 */
export function adoptPlayEditorScene(
  s: EditorScene,
  running: { name: string; scene: unknown; runtime: unknown } | null,
): void {
  if (s.play) return;
  s.play = adoptedLayers(s, running) ?? beginPlaySceneDoc(s.doc);
  emit(s, { kind: 'play', playing: true });
}

export const playingEditorScene = (s: EditorScene): boolean => s.play !== null;

/** The authored scene (what is saved): the Play override's base while playing. */
export const authoredEditorScene = (s: EditorScene): Scene => s.play?.authored ?? s.doc.scene;

/**
 * Load / reload a scene: history and runtime layer are cleared (the "Stop" of decision 0014 Q31).
 * P404: a load while playing ends Play first (the loaded scene is the authored one).
 */
export function loadEditorScene(s: EditorScene, name: string, scene: Scene): void {
  endPlayEditorScene(s);
  s.name = name;
  loadSceneDoc(s.doc, scene);
  emit(s, { kind: 'reset' });
}
