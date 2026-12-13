/**
 * EDITOR window (decision 0031 D6 / D7 / D19, task TBR3a): the record session, the one owner of a
 * record gesture. A field edit the router (edit/field-edit.ts) sends here becomes keys at the
 * playhead on the timeline Record is pinned to, never a scene write (D5).
 *
 * - Typed value (`recordFieldEdit`): pin the target at the press (`beginRecord`, record.ts), one
 *   timeline undo step with the ops of `recordOps`.
 * - Drag (`beginRecordDrag`: inspector scrub, TBR3b gizmo): pins the target, holds the timeline
 *   replace transaction AND a scene gesture lock (`beginSceneGestureLock`: R412 guards hold), at
 *   most one move per animation frame, each from the start document; `end` commits ONE undo step,
 *   `cancel` (Escape) returns the start document (`===`). A refused move keeps the last valid
 *   state. Cancelled on: Record off / suspended (clock runs, link lost, director gone), another
 *   timeline shown / panel closed (Record off), Play / Stop / scene load (the lock is gone), the
 *   file dropped or taken over, the row unmounting (`useFieldDrag`).
 * - Refused (D19, Console + inspector): an open transaction on the file (a lane drag), the
 *   bad-file banner, a scene transaction (another drag); a refusal never cancels the other one.
 *   (`timeline.apply` is synchronous in the editor: it cannot be in flight during a press.)
 * - Local echo (D16): after a keyed edit the inspector shows the written value until a
 *   `script.values` stamped with the key's tick for the director shows it (or 2 s pass).
 *
 * Plain data + functions; `getAppRecorder()` is the page's (record-boot.ts), tests make their own.
 */
import {
  componentEnabled,
  TIMELINE_DIRECTOR_COMPONENT,
  type Entity,
  type Scene,
  type SceneRegistry,
  type ScenePath,
} from '@render-riff/scene';
import {
  createBindingResolver,
  type BindingResolver,
  type TimelineAsset,
} from '@render-riff/timeline';
import { heldEntityOf, stampTickOf, type StampDirector } from '../host/effective-values';
import type { ScriptValuesEvent } from '../host/protocol';
import { beginSceneGestureLock, isAuthored, type SceneGestureLock } from '../scene/scene-edits';
import { editorSceneBusy, subscribeEditorScene, type EditorScene } from '../scene/scene-store';
import {
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocBanner,
  timelineDocFile,
  type TimelineDocs,
} from './docs';
import { docsEditTarget, type EditTarget } from './edit-target';
import {
  beginRecord,
  recordableField,
  recordOps,
  type RecordDirector,
  type RecordGestureKind,
  type RecordTarget,
} from './record';
import {
  recordActive,
  recordOff,
  recordPlayhead,
  recordSuspension,
  setRecordRefusal,
  subscribeRecord,
  type RecordEnv,
  type RecordState,
} from './record-state';

/** How long a local echo waits at most for the output's values (ms). */
export const RECORD_ECHO_MS = 2000;

export type RecorderDeps = {
  state: RecordState;
  /** The page's environment (null: not booted: nothing records). */
  env: () => RecordEnv | null;
  docs: () => TimelineDocs | null;
  registry: SceneRegistry;
  /** One Console line (source `scene`). */
  log: (message: string) => void;
  /** D1: Edit Preview seeks to the key frame first (absent: no seek). */
  seek?: (director: StampDirector, tick: number) => void;
  /** At most one drag move per animation frame (default `requestAnimationFrame`). */
  frame?: (cb: () => void) => unknown;
  cancelFrame?: (handle: unknown) => void;
};

/** D16: a written value shown until the output's values show it. */
export type RecordEcho = {
  readonly entity: string;
  readonly path: ScenePath;
  readonly value: unknown;
  /** The director and the key tick (its values event settles the echo). */
  readonly director: StampDirector;
  readonly tick: number;
  /** The `script.values` event seen when it was written (a newer one can settle it). */
  readonly seen: ScriptValuesEvent | null;
  readonly until: number;
};

export type Recorder = {
  readonly deps: RecorderDeps;
  /** The gesture in progress (one at a time). */
  active: RecordGestureRun | null;
  echoes: readonly RecordEcho[];
  /** The latest `script.values` (record-boot.ts keeps it; echoes compare against it). */
  values: ScriptValuesEvent | null;
  rev: number;
  readonly listeners: Set<() => void>;
};

export function createRecorder(deps: RecorderDeps): Recorder {
  const rec: Recorder = {
    deps,
    active: null,
    echoes: [],
    values: null,
    rev: 0,
    listeners: new Set(),
  };
  // Record off (any reason) ends a gesture and the echoes
  subscribeRecord(deps.state, () => {
    if (!deps.state.on) {
      if (rec.active) cancelRecordGesture(rec, 'Record turned off');
      if (rec.echoes.length > 0) setEchoes(rec, []);
    }
  });
  return rec;
}

export function subscribeRecorder(rec: Recorder, cb: () => void): () => void {
  rec.listeners.add(cb);
  return () => void rec.listeners.delete(cb);
}

function notify(rec: Recorder): void {
  rec.rev++;
  for (const cb of [...rec.listeners]) cb();
}

function setEchoes(rec: Recorder, echoes: readonly RecordEcho[]): void {
  rec.echoes = echoes;
  notify(rec);
}

// ---- routing ------------------------------------------------------------------------------------

/**
 * Does an edit of `path` on entity `id` record now (Record active, the entity authored, the field
 * recordable)? Otherwise it goes to the scene as with Record off.
 */
export function recordRoutes(
  rec: Recorder,
  store: EditorScene,
  id: string,
  path: ScenePath,
): boolean {
  const env = rec.deps.env();
  if (!env || !rec.deps.docs() || !recordActive(rec.deps.state, env)) return false;
  const e = store.doc.scene.entities.find((x) => x.id === id);
  return !!e && !('problem' in recordableField(e, rec.deps.registry, path));
}

/** Can the field at `path` of `entity` record at all (the inspector lifts its read-only lock)? */
export const fieldRecordable = (
  registry: SceneRegistry,
  entity: Entity,
  path: ScenePath,
): boolean => !('problem' in recordableField(entity, registry, path));

// ---- the press ----------------------------------------------------------------------------------

/** What a field row / gizmo gives at the press. */
export type RecordPress = {
  store: EditorScene;
  entity: string;
  path: ScenePath;
  /** The edit's label ("Set Position x"); the timeline step is "Record <label>". */
  label: string;
  /** The field's display step (U4 change tolerance = half of it; default 0). */
  step?: number;
  /** The entity as the row / gizmo shows it (the start values of the change test, U4). */
  shown?: Entity;
};

type Pinned = {
  target: RecordTarget;
  director: StampDirector;
  start: TimelineAsset;
  edit: EditTarget;
  startValue: unknown;
};

/** The directors of `scene` in evaluation order with their documents and resolvers (D23). */
export function recordDirectors(scene: Scene, docs: TimelineDocs): RecordDirector[] {
  const out: RecordDirector[] = [];
  for (const e of scene.entities)
    for (const c of e.components) {
      if (c.type !== TIMELINE_DIRECTOR_COMPONENT) continue;
      const t = (c.data as Record<string, unknown> | undefined)?.['timeline'];
      const file = typeof t === 'string' ? t : '';
      out.push({
        id: e.id,
        enabled: componentEnabled(c.data),
        file,
        asset: file ? timelineDoc(docs, file) : null,
        resolver: createBindingResolver(scene, c.data as never),
      });
    }
  return out;
}

/** D18: the shown director's resolver, cached by (scene, director data). */
let resolverCache: { scene: Scene; data: unknown; resolver: BindingResolver } | null = null;

function directorResolver(scene: Scene, d: StampDirector): BindingResolver | null {
  const c = scene.entities
    .find((e) => e.id === d.entity)
    ?.components.find((x) => x.id === d.component && x.type === TIMELINE_DIRECTOR_COMPONENT);
  if (!c) return null;
  if (resolverCache?.scene !== scene || resolverCache.data !== c.data)
    resolverCache = {
      scene,
      data: c.data,
      resolver: createBindingResolver(scene, c.data as never),
    };
  return resolverCache.resolver;
}

/** Read `path` inside `v` (undefined when absent). */
export function valueAtPath(v: unknown, path: ScenePath): unknown {
  let cur = v;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** A written value as the recorder takes it (a number or a tuple of numbers), else null. */
function numericValue(v: unknown): number | readonly number[] | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)))
    return v as number[];
  return null;
}

function refuse(rec: Recorder, p: RecordPress, reason: string): null {
  rec.deps.log(`${p.label} was not keyed: ${reason}`);
  setRecordRefusal(rec.deps.state, { entity: p.entity, label: p.label, reason });
  return null;
}

/** Pin a gesture at the press (D6), or refuse (reported). */
function press(rec: Recorder, p: RecordPress, kind: RecordGestureKind): Pinned | null {
  const { state } = rec.deps;
  const env = rec.deps.env();
  const docs = rec.deps.docs();
  if (!env || !docs || !state.on || !state.file || !state.director)
    return refuse(rec, p, 'Record is off');
  const suspended = recordSuspension(state, env);
  if (suspended) return refuse(rec, p, `Record is suspended: ${suspended}`);
  const file = state.file;
  const director = state.director;
  const shown = env.shown();
  if (!shown || shown.file !== file || shown.director?.entity !== director.entity) {
    recordOff(state, 'another timeline is shown');
    return refuse(rec, p, 'Record turned off: another timeline is shown');
  }
  // D19: refused, and the other transaction stays as it is
  const f = timelineDocFile(docs, file);
  const start = timelineDoc(docs, file);
  if (!f?.history || !start) return refuse(rec, p, `timeline ${file} is not loaded`);
  if (timelineDocBanner(docs, file))
    return refuse(rec, p, `the file of timeline ${file} cannot be read (Reload it first)`);
  if (f.history.tx !== null) return refuse(rec, p, `a drag is open on timeline ${file}`);
  if (editorSceneBusy(p.store)) return refuse(rec, p, 'a drag is in progress; release it first');
  const scene = p.store.doc.scene;
  const entity = scene.entities.find((e) => e.id === p.entity);
  if (!entity || !isAuthored(scene, p.entity))
    return refuse(rec, p, 'only authored entities can be recorded');
  const resolver = directorResolver(scene, director);
  if (!resolver) return refuse(rec, p, 'the director is not in the scene');
  const playhead = recordPlayhead(state, env);
  if (playhead === null) return refuse(rec, p, 'no timeline state from the output yet');
  const r = beginRecord({
    file,
    asset: start,
    director: director.entity,
    resolver,
    directors: recordDirectors(scene, docs),
    entity,
    registry: rec.deps.registry,
    path: p.path,
    playheadTick: playhead,
    kind,
  });
  if (!r.ok) return refuse(rec, p, r.problem);
  // D1: Edit Preview shows the key frame first (paused Play: no seek)
  const view = env.directorView(director);
  if (!env.playing() && view && view.director.tick !== r.target.tick)
    rec.deps.seek?.(director, r.target.tick);
  return {
    target: r.target,
    director,
    start,
    edit: docsEditTarget(docs, file),
    startValue: valueAtPath(p.shown ?? entity, p.path),
  };
}

function writeOf(pin: Pinned, value: number | readonly number[], step: number) {
  const s = numericValue(pin.startValue);
  return s === null ? { value, step } : { value, start: s, step };
}

function echo(rec: Recorder, pin: Pinned, p: RecordPress, value: unknown): void {
  const env = rec.deps.env();
  const now = env ? env.now() : Date.now();
  const kept = rec.echoes.filter(
    (e) => now < e.until && !(e.entity === p.entity && samePath(e.path, p.path)),
  );
  kept.push({
    entity: p.entity,
    path: p.path.slice(),
    value,
    director: pin.director,
    tick: pin.target.tick,
    seen: rec.values,
    until: now + RECORD_ECHO_MS,
  });
  setEchoes(rec, kept);
}

const samePath = (a: ScenePath, b: ScenePath): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i]);

const stepLabel = (label: string): string => `Record ${label}`;

// ---- typed value --------------------------------------------------------------------------------

/** A typed value of a recordable field: keys at the playhead, one timeline undo step. */
export function recordFieldEdit(rec: Recorder, p: RecordPress, value: unknown): boolean {
  if (rec.active) return refuse(rec, p, 'a record drag is in progress') ?? false;
  const v = numericValue(value);
  if (v === null) return refuse(rec, p, 'only numbers can be recorded') ?? false;
  const pin = press(rec, p, 'typed');
  if (!pin) return false;
  const r = recordOps(pin.start, pin.target, writeOf(pin, v, p.step ?? 0));
  if (!r.ok) return refuse(rec, p, r.problem) ?? false;
  if (r.ops.length === 0) return true; // nothing changed
  const err = pin.edit.apply(r.ops, stepLabel(p.label));
  if (err) return refuse(rec, p, err) ?? false;
  setRecordRefusal(rec.deps.state, null);
  echo(rec, pin, p, value);
  return true;
}

// ---- drag ---------------------------------------------------------------------------------------

/** A record drag (the same shape as the scene's `ValueDrag`). */
export type RecordDrag = {
  /** Takes the newest value (applied at most once per animation frame); false when it is over. */
  update: (value: unknown) => boolean;
  end: () => void;
  cancel: () => void;
  readonly target: RecordTarget;
};

type RecordGestureRun = {
  drag: RecordDrag;
  cancel: (reason: string | null) => void;
};

/** Cancel the gesture in progress (null reason: silent, e.g. Escape). */
export function cancelRecordGesture(rec: Recorder, reason: string | null): void {
  rec.active?.cancel(reason);
}

/**
 * Begin a record drag on a recordable field (D6); null when refused (reported). The caller ends
 * it with `end` / `cancel`; every cancel event above ends it on its own.
 */
export function beginRecordDrag(rec: Recorder, p: RecordPress): RecordDrag | null {
  if (rec.active) return refuse(rec, p, 'a record drag is in progress');
  const pin = press(rec, p, 'drag');
  if (!pin) return null;
  const lock: SceneGestureLock | null = beginSceneGestureLock(p.store, stepLabel(p.label));
  if (!lock) return refuse(rec, p, 'a drag is in progress; release it first');
  if (!pin.edit.begin(stepLabel(p.label))) {
    lock.release();
    return refuse(rec, p, `a drag is open on timeline ${pin.target.file}`);
  }
  const { state } = rec.deps;
  const frame = rec.deps.frame ?? ((cb: () => void) => requestAnimationFrame(cb));
  const cancelFrame = rec.deps.cancelFrame ?? ((h: unknown) => cancelAnimationFrame(h as number));
  const step = p.step ?? 0;
  let done = false;
  let pending: number | readonly number[] | null = null;
  let last: unknown = undefined;
  let handle: unknown = null;
  const unsubs: (() => void)[] = [];

  const finish = () => {
    done = true;
    if (handle !== null) cancelFrame(handle);
    handle = null;
    for (const u of unsubs) u();
    if (rec.active === run) rec.active = null;
  };
  const stillOk = (): string | null => {
    const env = rec.deps.env();
    if (!lock.held()) return 'the scene changed (load, Play or Stop)';
    if (!env || !state.on || state.file !== pin.target.file) return 'Record turned off';
    const s = recordSuspension(state, env);
    return s ? `Record is suspended: ${s}` : null;
  };
  const flush = () => {
    handle = null;
    if (done || pending === null) return;
    const v = pending;
    pending = null;
    const r = recordOps(pin.start, pin.target, writeOf(pin, v, step));
    if (!r.ok) {
      setRecordRefusal(state, { entity: p.entity, label: p.label, reason: r.problem });
      return; // the last valid state stays
    }
    const err = pin.edit.replace(r.ops);
    if (err) setRecordRefusal(state, { entity: p.entity, label: p.label, reason: err });
    else last = v;
  };
  const cancel = (reason: string | null) => {
    if (done) return;
    finish();
    pin.edit.cancel();
    lock.release();
    if (reason) rec.deps.log(`${p.label} was not keyed: ${reason}`);
  };
  const drag: RecordDrag = {
    target: pin.target,
    update: (value) => {
      if (done) return false;
      const why = stillOk();
      if (why) {
        cancel(why);
        return false;
      }
      const v = numericValue(value);
      if (v === null) return false;
      pending = v;
      if (handle === null) handle = frame(flush);
      return true;
    },
    end: () => {
      if (done) return;
      const why = stillOk();
      if (why) {
        cancel(why);
        return;
      }
      if (handle !== null) cancelFrame(handle);
      flush();
      finish();
      const err = pin.edit.commit();
      lock.release();
      if (err) {
        refuse(rec, p, err);
        return;
      }
      if (last !== undefined) {
        setRecordRefusal(state, null);
        echo(rec, pin, p, last);
      }
    },
    cancel: () => cancel(null),
  };
  const run: RecordGestureRun = { drag, cancel };
  rec.active = run;
  // the cancel events (D6) that do not pass through `update`
  unsubs.push(
    subscribeEditorScene(p.store, (c) => {
      if (c.kind === 'play' || c.kind === 'reset') cancel('the scene changed (load, Play or Stop)');
    }),
  );
  const docs = rec.deps.docs();
  if (docs)
    unsubs.push(
      subscribeTimelineDocs(docs, (c) => {
        if (c.kind === 'removed' && c.name === pin.target.file) cancel('the timeline file is gone');
        else if (c.kind === 'ops' && c.name === pin.target.file && c.source === 'takeover')
          cancel('the timeline file changed on disk');
        else if (
          c.kind === 'status' &&
          c.name === pin.target.file &&
          timelineDocBanner(docs, c.name)
        )
          cancel('the timeline file cannot be read');
      }),
    );
  return drag;
}

// ---- local echo (D16) ---------------------------------------------------------------------------

/**
 * The echo still shows: not timed out, and no values event newer than the write shows the key's
 * tick for the director with the written value (`entity`: the entity as the output reported it).
 */
export function echoLive(
  e: RecordEcho,
  entity: Entity,
  values: ScriptValuesEvent | null,
  now: number,
): boolean {
  if (now >= e.until) return false;
  if (!values || values === e.seen) return true;
  const eff = values.effective;
  if (!eff || stampTickOf(eff.stamp, e.director) !== e.tick) return true;
  return !sameValue(valueAtPath(heldEntityOf(entity, eff.held), e.path), e.value);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  return a === b;
}

/** A copy of `v` with `value` at `path` (objects / arrays copied on the way). */
function withValueAt(v: unknown, path: ScenePath, value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  const inner =
    v !== null && typeof v === 'object' ? (v as Record<string | number, unknown>)[head] : undefined;
  const next = withValueAt(inner, rest, value);
  if (Array.isArray(v)) {
    const out = v.slice();
    out[head as number] = next;
    return out;
  }
  return { ...(v !== null && typeof v === 'object' ? v : {}), [head]: next };
}

/**
 * D16: `entity` (as shown: authored + the output's values) with the live echoes of `echoes` on
 * top; `entity` itself when none applies.
 */
export function echoedEntity(
  entity: Entity,
  echoes: readonly RecordEcho[],
  values: ScriptValuesEvent | null,
  now: number,
): Entity {
  let out = entity;
  for (const e of echoes)
    if (e.entity === entity.id && echoLive(e, entity, values, now))
      out = withValueAt(out, e.path, e.value) as Entity;
  return out;
}

// ---- the page's recorder ------------------------------------------------------------------------

let appRecorder: Recorder | null = null;

/** The editor window's recorder (null until record-boot.ts made it; tests set their own). */
export const getAppRecorder = (): Recorder | null => appRecorder;
export function setAppRecorder(rec: Recorder | null): void {
  appRecorder = rec;
}
