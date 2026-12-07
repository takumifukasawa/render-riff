/**
 * SB03b (decision 0022 C): a saved prop value that no longer fits a changed script schema (a number
 * that became an enum, one outside a new range, an enum value that is gone) is reset to the prop's
 * default when the schema loads, with one Console line per value (entity, component, prop, old
 * value -> default), as Unity drops a field whose type changed.
 *
 * Runs in the editor when `scripts.state` arrives (project open, a script saved in Edit), when a
 * scene is (re)loaded and when Play stops. Never while playing (the authored scene is not
 * rewritten by Play: the next trigger after Stop fixes it) nor while a drag holds the scene. The
 * reset is ONE change of the authored scene, applied outside the undo history (like the Project
 * panel's rename rewrite): its inverse would put the misfit back, which the op applier refuses.
 * The output window repairs a snapshot itself (`scene-mirror.ts`), so it never stalls on one.
 *
 * Plain data + functions.
 */
import {
  fixedComponents,
  projectPropFixes,
  SceneOpError,
  type PropFix,
  type SceneOp,
  type SceneRegistry,
} from '@render-riff/scene';
import { appendConsoleLog, getConsoleLog, type ConsoleLog } from '../console/console-log';
import { appSceneRegistry } from '../scene/app-registry';
import {
  applyEditorSceneUntracked,
  editorSceneBusy,
  subscribeEditorScene,
  type EditorScene,
} from '../scene/scene-store';

const show = (v: unknown): string => {
  const t = JSON.stringify(v);
  return t === undefined ? String(v) : t.length > 60 ? `${t.slice(0, 57)}...` : t;
};

/** The Console line of one reset value. */
export function propFixMessage(f: PropFix): string {
  return `${f.entityName}: ${f.label}.${f.key} ${show(f.from)} -> ${show(f.to)} (the saved value no longer fits the script's prop (${f.problem}); reset to its default)`;
}

/** The ops of `fixes`: one `set ['components']` per entity (the applier checks a whole entity). */
export function propFixOps(store: EditorScene, fixes: readonly PropFix[]): SceneOp[] {
  const ops: SceneOp[] = [];
  for (const id of new Set(fixes.map((f) => f.entityId))) {
    const value = fixedComponents(store.doc.scene, id, fixes);
    if (value) ops.push({ op: 'set', id, path: ['components'], value });
  }
  return ops;
}

/**
 * Resets the misfit prop values of the authored scene; returns how many. 0 and nothing changed
 * while playing or while a drag is open (the next trigger retries).
 */
export function repairProjectData(
  store: EditorScene,
  opts: { registry?: SceneRegistry; log?: ConsoleLog } = {},
): number {
  if (store.play || editorSceneBusy(store)) return 0;
  const fixes = projectPropFixes(store.doc.scene, opts.registry ?? appSceneRegistry);
  if (fixes.length === 0) return 0;
  const log = opts.log ?? getConsoleLog();
  try {
    applyEditorSceneUntracked(store, propFixOps(store, fixes));
  } catch (e) {
    if (!(e instanceof SceneOpError)) throw e;
    appendConsoleLog(log, {
      level: 'warn',
      source: 'script',
      message: `could not reset script props that no longer fit: ${e.message}`,
    });
    return 0;
  }
  for (const f of fixes)
    appendConsoleLog(log, { level: 'info', source: 'script', message: propFixMessage(f) });
  return fixes.length;
}

/**
 * Repairs again when a scene is (re)loaded and when Play stops (what `scripts.state` could not
 * fix while it played). Returns the unsubscribe.
 */
export function bindProjectDataRepair(
  store: EditorScene,
  opts: { registry?: SceneRegistry; log?: ConsoleLog } = {},
): () => void {
  return subscribeEditorScene(store, (c) => {
    if (c.kind === 'reset' || (c.kind === 'play' && !c.playing)) repairProjectData(store, opts);
  });
}
