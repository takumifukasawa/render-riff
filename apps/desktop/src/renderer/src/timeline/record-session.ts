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
 *   `script.values` stamped with the key's frame for the director shows it (or 2 s pass; the
 *   expiry re-renders on its own). A drag that keyed nothing (released at its start value)
 *   leaves no echo, so no "Keyed" notice either.
 * - Paused Play (0031 amendment, review spec M1): no seek (D1); the key goes to the frame the
 *   paused tick rounds to, and a picture stamped with any tick of that frame counts as showing it.
 * - D12: only the primary (first) selected entity records; another one edits as with Record off.
 * - Lost pointer capture (window blur, ...) CANCELS a record drag (D6, `RecordDrag.lost`); a scene
 *   drag keeps what was done (R412).
 *
 * Plain data + functions; `getAppRecorder()` is the page's (record-boot.ts), tests make their own.
 */
import {
  sceneRegistry,
  unstoredDataValue,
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
  type DocOp,
  type DocStep,
  type TimelineAsset,
} from '@render-riff/timeline';
import {
  heldEntityOf,
  stampTickOf,
  type StampDirector,
  type StampGuard,
} from '../host/effective-values';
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
import { assetTicksPerFrame, type KeyRef } from './gesture-refs';
import { holdingDirector, keyFieldOps, markerField, type KeyFieldRefusal } from './key-field';
import {
  beginRecord,
  keyFrameShown,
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
import { isScriptDrivenPath } from '../scripts/script-overrides';
import { playheadTick } from './state';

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
  /**
   * 0032 L5: the fields the scripts write on an entity (`script.overrides`); a key of one is
   * refused like the marker's `script-driven` block (absent: none).
   */
  scriptFields?: (entity: string) => readonly string[];
  /** D12: the primary (first) selected entity id (absent: not checked). */
  primary?: () => string | null;
  /** U2: the second ids of params (param-aliases.ts; absent: none). */
  aliases?: () => ReadonlyMap<string, string>;
  /** RR4: the timeline version the editor last sent (a stamp must be at least that; absent: not checked). */
  syncSeq?: () => number | null;
  /** The echo expiry timer (default `setTimeout` / `clearTimeout`). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

/** One keyed record step: what the notice's Undo inverts (review state M1). */
export type RecordStep = {
  readonly file: string;
  readonly label: string;
  /** The document the step was computed from and its ops (the inverse is derived from them). */
  readonly start: TimelineAsset;
  readonly ops: readonly DocOp[];
  /** The history step it made (the newest one right after; a plain `timeline.undo` then). */
  readonly docStep: DocStep | null;
};

/** D16: a written value shown until the output's values show it. */
export type RecordEcho = {
  readonly entity: string;
  readonly path: ScenePath;
  readonly value: unknown;
  /** The director and the key tick (its values event settles the echo). */
  readonly director: StampDirector;
  readonly tick: number;
  /** The pinned target (its frame rule: `keyFrameShown`). */
  readonly target: RecordTarget;
  /** Edit Preview (seeked to the key tick): only that tick shows the key; paused Play: its frame. */
  readonly exact: boolean;
  /** The value shown before the edit (paused Play off the key tick settles on a change from it). */
  readonly before: unknown;
  /** The keyed step (the notice's Undo). */
  readonly step: RecordStep;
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
  /** The pending echo expiry (review state L1: an expired echo re-renders the inspector). */
  echoTimer: unknown;
  rev: number;
  readonly listeners: Set<() => void>;
  /** 0032 D11: every keyed step, record or click (the notice listens here). */
  readonly stepListeners: Set<(s: PublishedRecordStep) => void>;
};

/** Who made a timeline step through the recorder (0032 D11). */
export type RecordStepOrigin = 'record' | 'click';

/** A step the recorder made, published to its step listeners (the notice, 0032 D11). */
export type PublishedRecordStep = {
  readonly origin: RecordStepOrigin;
  readonly step: RecordStep;
  /** The entity id (its name is looked up for the text). */
  readonly entity: string;
  /** The field's text: the path for a record ("transform.t.0"), the row label for a click. */
  readonly field: string;
  /** The key tick (absolute). */
  readonly tick: number;
  readonly action: 'add' | 'remove';
  /** M2: the clip ease the U7 extension removed. */
  readonly easeRemoved: 'in' | 'out' | null;
};

export function createRecorder(deps: RecorderDeps): Recorder {
  const rec: Recorder = {
    deps,
    active: null,
    echoes: [],
    values: null,
    echoTimer: null,
    rev: 0,
    listeners: new Set(),
    stepListeners: new Set(),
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

/** 0032 D11: listen to every keyed step (record and click). */
export function subscribeRecordSteps(
  rec: Recorder,
  cb: (s: PublishedRecordStep) => void,
): () => void {
  rec.stepListeners.add(cb);
  return () => void rec.stepListeners.delete(cb);
}

/** Publish a keyed step to the step listeners. */
export function publishRecordStep(rec: Recorder, s: PublishedRecordStep): void {
  for (const cb of [...rec.stepListeners]) cb(s);
}

function notify(rec: Recorder): void {
  rec.rev++;
  for (const cb of [...rec.listeners]) cb();
}

function setEchoes(rec: Recorder, echoes: readonly RecordEcho[]): void {
  rec.echoes = echoes;
  scheduleEchoExpiry(rec);
  notify(rec);
}

/** Review state L1: when the first echo times out, drop the expired ones and notify. */
function scheduleEchoExpiry(rec: Recorder): void {
  const clear = rec.deps.clearTimer ?? ((h: unknown) => clearTimeout(h as number));
  const set = rec.deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  if (rec.echoTimer !== null) clear(rec.echoTimer);
  rec.echoTimer = null;
  if (rec.echoes.length === 0) return;
  const now = nowOf(rec);
  const first = Math.min(...rec.echoes.map((e) => e.until));
  rec.echoTimer = set(
    () => {
      rec.echoTimer = null;
      const t = nowOf(rec);
      setEchoes(
        rec,
        rec.echoes.filter((e) => t < e.until),
      );
    },
    Math.max(0, first - now),
  );
}

const nowOf = (rec: Recorder): number => rec.deps.env()?.now() ?? Date.now();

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
  // D12: the primary selected entity only (another one edits as with Record off)
  if (rec.deps.primary && rec.deps.primary() !== id) return false;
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
  /** Edit Preview (seeked to the key tick, D1) vs paused Play (no seek: the key's frame). */
  exact: boolean;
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

/**
 * 0032 L4: the director entity whose timeline holds `path` of `entityId` (the last one), for the
 * `scene.apply` hint's `commandArgs`; undefined when the editor has no scene / docs / holder.
 */
export function holdingDirectorOf(
  rec: Recorder,
  scene: Scene,
  entityId: string,
  path: ScenePath,
): string | undefined {
  const docs = rec.deps.docs();
  const entity = scene.entities.find((e) => e.id === entityId);
  if (!docs || !entity) return undefined;
  const field = markerField({ kind: 'path', entity, registry: rec.deps.registry, path });
  if ('problem' in field) return undefined;
  return holdingDirector(recordDirectors(scene, docs), entity, field);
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

/** Read `path` inside `v` (undefined when absent; a string key into an array = the item's id). */
export function valueAtPath(v: unknown, path: ScenePath): unknown {
  let cur = v;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur =
      Array.isArray(cur) && typeof k === 'string'
        ? cur.find((x) => (x as { id?: unknown } | null)?.id === k)
        : (cur as Record<string | number, unknown>)[k];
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

/** The typed-value change tolerance (float noise only: a typed value is the key value, D4). */
export const TYPED_TOLERANCE = 1e-6;

function refuse(rec: Recorder, p: RecordPress, reason: string): null {
  rec.deps.log(`${p.label} was not keyed: ${reason}`);
  setRecordRefusal(rec.deps.state, { entity: p.entity, label: p.label, reason });
  return null;
}

/**
 * RR4: what a stamp must agree with to be fresh now: the editor's timeline version (a record
 * commit / Undo / lane edit since is in the picture) and its primary selected entity.
 */
export function recordStampGuard(rec: Recorder): StampGuard {
  return { seq: rec.deps.syncSeq?.() ?? null, selected: rec.deps.primary?.() ?? null };
}

/**
 * RR4: the entity a press starts its values from. The inspector's `shown` (the output's held
 * values laid on) only while the output's stamp is fresh for the director; else the document's
 * entity (a picture older than the last timeline edit / for another selection is not a start).
 */
function startEntityOf(
  rec: Recorder,
  p: RecordPress,
  entity: Entity,
  director: StampDirector,
): Entity {
  if (!p.shown) return entity;
  const eff = rec.values?.effective;
  if (!eff) return p.shown;
  return stampTickOf(eff.stamp, director, recordStampGuard(rec)) === null ? entity : p.shown;
}

type PressTail = {
  start: TimelineAsset;
  scene: Scene;
  entity: Entity;
  resolver: BindingResolver;
};

/**
 * The checks a record press and a click share (in this order, texts pinned by the press tests):
 * the file loaded, not bad, no transaction on it (D19), no scene drag, the entity authored, the
 * director in the scene. A refusal never cancels the other transaction.
 */
function pressTail(
  docs: TimelineDocs,
  store: EditorScene,
  entityId: string,
  file: string,
  director: StampDirector,
): PressTail | string {
  const f = timelineDocFile(docs, file);
  const start = timelineDoc(docs, file);
  if (!f?.history || !start) return `timeline ${file} is not loaded`;
  if (timelineDocBanner(docs, file))
    return `the file of timeline ${file} cannot be read (Reload it first)`;
  if (f.history.tx !== null) return `a drag is open on timeline ${file}`;
  if (editorSceneBusy(store)) return 'a drag is in progress; release it first';
  const scene = store.doc.scene;
  const entity = scene.entities.find((e) => e.id === entityId);
  if (!entity || !isAuthored(scene, entityId)) return 'only authored entities can be recorded';
  const resolver = directorResolver(scene, director);
  if (!resolver) return 'the director is not in the scene';
  return { start, scene, entity, resolver };
}

/** Pin a gesture at the press (D6), or refuse (reported). */
function press(rec: Recorder, p: RecordPress, kind: RecordGestureKind): Pinned | null {
  const { state } = rec.deps;
  // L5: a new gesture clears the last refusal (a refusal below sets it again)
  setRecordRefusal(state, null);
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
  const t = pressTail(docs, p.store, p.entity, file, director);
  if (typeof t === 'string') return refuse(rec, p, t);
  const { start, entity, resolver, scene } = t;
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
  // D1: Edit Preview shows the key frame first (paused Play: no seek, the key goes to the frame
  // the paused tick rounds to: 0031 amendment, review spec M1)
  const exact = !env.playing();
  const view = env.directorView(director);
  if (exact && view && view.director.tick !== r.target.tick)
    rec.deps.seek?.(director, r.target.tick);
  return {
    target: r.target,
    director,
    start,
    edit: docsEditTarget(docs, file),
    startValue: shownFieldValue(startEntityOf(rec, p, entity, director), p.path),
    exact,
  };
}

function writeOf(pin: Pinned, value: number | readonly number[], step: number) {
  const s = numericValue(pin.startValue);
  return s === null ? { value, step } : { value, start: s, step };
}

/** The record step just made (the history's newest step is the one `apply` / `commit` pushed). */
function stepOf(rec: Recorder, pin: Pinned, p: RecordPress, ops: readonly DocOp[]): RecordStep {
  const docs = rec.deps.docs();
  const h = docs ? timelineDocFile(docs, pin.target.file)?.history : null;
  return {
    file: pin.target.file,
    label: stepLabel(p.label),
    start: pin.start,
    ops,
    docStep: h?.undo.at(-1) ?? null,
  };
}

function echo(
  rec: Recorder,
  pin: Pinned,
  p: RecordPress,
  value: unknown,
  ops: readonly DocOp[],
): void {
  const step = stepOf(rec, pin, p, ops);
  const now = nowOf(rec);
  const kept = rec.echoes.filter(
    (e) => now < e.until && !(e.entity === p.entity && samePath(e.path, p.path)),
  );
  kept.push({
    entity: p.entity,
    path: p.path.slice(),
    value,
    director: pin.director,
    tick: pin.target.tick,
    target: pin.target,
    exact: pin.exact,
    before: pin.startValue,
    step,
    seen: rec.values,
    until: now + RECORD_ECHO_MS,
  });
  setEchoes(rec, kept);
  publishRecordStep(rec, {
    origin: 'record',
    step,
    entity: p.entity,
    field: p.path.join('.'),
    tick: pin.target.tick,
    action: 'add',
    easeRemoved: pin.target.easeRemoved,
  });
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
  // review spec L3: a typed value is the key value (D4): any change keys, however small (the U4
  // half-step tolerance is for drags); only float noise counts as no change
  const r = recordOps(pin.start, pin.target, writeOf(pin, v, 2 * TYPED_TOLERANCE));
  if (!r.ok) return refuse(rec, p, r.problem) ?? false;
  if (r.ops.length === 0) return true; // the value shown, typed again: nothing to key
  const err = pin.edit.apply(r.ops, stepLabel(p.label));
  if (err) return refuse(rec, p, err) ?? false;
  setRecordRefusal(rec.deps.state, null);
  echo(rec, pin, p, value, r.ops);
  return true;
}

// ---- click-to-key (decision 0032, task TBK2) ----------------------------------------------------

/** Where a marker click / `timeline.keyField` keys (0032 D1). */
export type KeyTarget = {
  readonly file: string;
  readonly director: StampDirector;
  /** Record is on (its pinned target) vs the timeline the panel shows. */
  readonly record: boolean;
};

/**
 * 0032 D1: Record on: its pinned `(file, director)`; else the timeline the panel shows with its
 * director (also a panel behind another tab); null: the panel is closed or shows no director.
 */
export function targetOf(rec: Recorder): KeyTarget | null {
  const { state } = rec.deps;
  if (state.on && state.file && state.director)
    return { file: state.file, director: state.director, record: true };
  const shown = rec.deps.env()?.shown();
  return shown?.director ? { file: shown.file, director: shown.director, record: false } : null;
}

/** The row a click keys: a field of the entity or a numeric param (U4 b). */
export type KeyFieldRow =
  | { readonly kind: 'path'; readonly path: ScenePath }
  | { readonly kind: 'param'; readonly param: string; readonly channel?: number };

export type KeyFieldRequest = {
  store: EditorScene;
  /** The primary selected entity (D2); the `entity` of `timeline.keyField`. */
  entity: string;
  row: KeyFieldRow;
  /** Captured at pointerdown (never a toggle, 0032 "Rejected"). */
  action: 'add' | 'remove';
  /** The row's label ("Position"): the Console line, the notice, the undo step. */
  label: string;
  /** The value the row shows (U1 a: used where the track has no curve value at the tick). */
  shown: number | readonly number[] | null;
};

/** Why a click was refused, for the API's error code. */
export type KeyFieldRefusalKind = 'busy' | 'disabled' | 'invalid';

export type KeyFieldAnswer =
  | {
      readonly ok: true;
      readonly file: string;
      readonly director: StampDirector;
      readonly tick: number;
      readonly frame: number;
      readonly action: 'add' | 'remove';
      /** The keys added / removed (empty with `note`: already keyed, nothing changed). */
      readonly keys: readonly KeyRef[];
      readonly note?: 'already keyed';
    }
  | {
      readonly ok: false;
      readonly kind: KeyFieldRefusalKind;
      readonly reason:
        KeyFieldRefusal | 'script-driven' | 'target' | 'output' | 'clock' | 'press' | 'apply';
      readonly problem: string;
    };

export type KeyFieldAt = {
  readonly target: KeyTarget;
  /** `api`: no seek; the tick is `frame` or the director's current key frame (0032 D13). */
  readonly source?: 'api';
  /** A display frame (API); absent: the director's playhead (D1 key frame). */
  readonly frame?: number;
  /** The key value as is (API `value`): every keyed channel, an existing key's value replaced. */
  readonly value?: number | readonly number[];
};

const keyStepLabel = (action: 'add' | 'remove', label: string): string =>
  action === 'add' ? `Key ${label}` : `Remove key ${label}`;

/**
 * A key added / removed at the playhead of the click target (0032 D1 / D4 / D10 / D11): one
 * timeline undo step, never a scene write (U1 a), with Record on or off. Refusals go to the
 * Console and the inspector note (D10) and never cancel another transaction. The step is
 * published with origin `click` (the notice and its Undo).
 */
export function keyFieldAt(rec: Recorder, req: KeyFieldRequest, at: KeyFieldAt): KeyFieldAnswer {
  const { state } = rec.deps;
  setRecordRefusal(state, null);
  const refused = (
    kind: KeyFieldRefusalKind,
    reason: Extract<KeyFieldAnswer, { ok: false }>['reason'],
    problem: string,
  ): KeyFieldAnswer => {
    rec.deps.log(
      req.action === 'add'
        ? `${req.label} was not keyed: ${problem}`
        : `${req.label}: the key was not removed: ${problem}`,
    );
    setRecordRefusal(state, { entity: req.entity, label: req.label, reason: problem });
    return { ok: false, kind, reason, problem };
  };
  const env = rec.deps.env();
  const docs = rec.deps.docs();
  if (!env || !docs) return refused('disabled', 'target', 'the timeline is not loaded');
  const { file, director } = at.target;
  // the output's state: needed for the playhead (an API `frame` does not need it)
  const view = env.directorView(director);
  if (at.frame === undefined) {
    if (!env.linked()) return refused('disabled', 'output', 'no output window linked');
    if (!view) return refused('disabled', 'output', 'the director is disabled or not running');
    if (view.director.playing) return refused('disabled', 'clock', 'pause to key');
  }
  const t = pressTail(docs, req.store, req.entity, file, director);
  if (typeof t === 'string')
    return refused(
      t.startsWith('a drag') ? 'busy' : t.startsWith('only authored') ? 'invalid' : 'disabled',
      'press',
      t,
    );
  const field = markerField(
    req.row.kind === 'path'
      ? { kind: 'path', entity: t.entity, registry: rec.deps.registry, path: req.row.path }
      : {
          kind: 'param',
          param: req.row.param,
          ...(req.row.channel === undefined ? {} : { channel: req.row.channel }),
        },
  );
  if ('problem' in field) return refused('invalid', 'press', field.problem);
  if (
    req.row.kind === 'path' &&
    isScriptDrivenPath(rec.deps.scriptFields?.(req.entity), req.row.path)
  )
    return refused('disabled', 'script-driven', 'a script drives this field');
  const tpf = assetTicksPerFrame(t.start);
  if (tpf === undefined)
    return refused('disabled', 'time-model', 'the timeline time model is invalid');
  const tick =
    at.frame !== undefined ? at.frame * tpf : view ? playheadTick(view, env.now()) : null;
  if (tick === null) return refused('disabled', 'output', 'no timeline state from the output yet');
  // the API names no row: the value shown is the entity's (the output's held values when fresh)
  const shown =
    at.value ??
    req.shown ??
    (at.source === 'api' && req.row.kind === 'path'
      ? numericValue(shownFieldValue(apiShownEntity(rec, t.entity, director), req.row.path))
      : null);
  const r = keyFieldOps({
    index: {
      asset: t.start,
      file,
      director: director.entity,
      resolver: t.resolver,
      entity: t.entity,
      directors: recordDirectors(t.scene, docs),
      ...(rec.deps.aliases ? { aliases: rec.deps.aliases() } : {}),
    },
    field,
    tick,
    action: req.action,
    shown,
    ...(at.value !== undefined ? { replace: true } : {}),
  });
  if (!r.ok)
    return refused(
      r.reason === 'value' || r.reason === 'no-key' ? 'invalid' : 'disabled',
      r.reason,
      r.problem,
    );
  const answer = {
    ok: true as const,
    file,
    director,
    tick: r.tick,
    frame: r.frame,
    action: r.action,
    keys: r.keys,
  };
  if (r.ops.length === 0) return { ...answer, ...(r.note ? { note: r.note } : {}) };
  const edit = docsEditTarget(docs, file);
  const label = keyStepLabel(req.action, req.label);
  const err = edit.apply(r.ops, label);
  if (err) return refused('busy', 'apply', err);
  const h = timelineDocFile(docs, file)?.history;
  publishRecordStep(rec, {
    origin: 'click',
    step: { file, label, start: t.start, ops: r.ops, docStep: h?.undo.at(-1) ?? null },
    entity: req.entity,
    field: req.label,
    tick: r.tick,
    action: r.action,
    easeRemoved: r.easeRemoved,
  });
  // D1: Edit Preview shows the key frame (paused Play and the API: no seek)
  if (at.source !== 'api' && !env.playing() && view && view.director.tick !== r.tick)
    rec.deps.seek?.(director, r.tick);
  return answer;
}

/** The entity as the output shows it when its stamp is fresh for `director` (RR4), else authored. */
function apiShownEntity(rec: Recorder, entity: Entity, director: StampDirector): Entity {
  const eff = rec.values?.effective;
  if (!eff || stampTickOf(eff.stamp, director, recordStampGuard(rec)) === null) return entity;
  return heldEntityOf(entity, eff.held);
}

/** A marker click (0032 D1): the target is `targetOf`, the tick the director's playhead. */
export function keyFieldAtPlayhead(rec: Recorder, req: KeyFieldRequest): KeyFieldAnswer {
  const target = targetOf(rec);
  if (!target) {
    const problem = 'no timeline shown in the Timeline panel';
    rec.deps.log(`${req.label} was not keyed: ${problem}`);
    setRecordRefusal(rec.deps.state, { entity: req.entity, label: req.label, reason: problem });
    return { ok: false, kind: 'disabled', reason: 'target', problem };
  }
  return keyFieldAt(rec, req, { target });
}

// ---- drag ---------------------------------------------------------------------------------------

/** A record drag (the same shape as the scene's `ValueDrag`). */
export type RecordDrag = {
  /** Takes the newest value (applied at most once per animation frame); false when it is over. */
  update: (value: unknown) => boolean;
  end: () => void;
  cancel: () => void;
  /** The pointer capture was lost (window blur, ...): cancelled (D6), unlike a scene drag. */
  lost: () => void;
  /** Does a picture stamped `stampTick` (pinned director) show the key frame (start values)? */
  shows: (stampTick: number) => boolean;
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
  /** The last value applied and its ops (undefined: the document is the start one). */
  let last: { value: unknown; ops: readonly DocOp[] } | undefined = undefined;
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
    // review state M2: back at the start value (no ops): nothing to key, no echo / notice
    else last = r.ops.length > 0 ? { value: v, ops: r.ops } : undefined;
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
        echo(rec, pin, p, last.value, last.ops);
      }
    },
    cancel: () => cancel(null),
    lost: () => cancel('the pointer was lost (the window lost focus?); nothing was keyed'),
    shows: (stampTick) => keyFrameShown(pin.target, stampTick, pin.exact),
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
  const at = eff ? stampTickOf(eff.stamp, e.director) : null;
  if (!eff || at === null || !keyFrameShown(e.target, at, e.exact)) return true;
  const shown = shownFieldValue(heldEntityOf(entity, eff.held), e.path);
  if (sameValue(shown, e.value)) return false;
  // paused Play off the key tick (review spec M1): the picture shows the curve between frames,
  // not the key value; a value that moved from the one shown before is the output's answer
  return at === e.tick || sameValue(shown, e.before);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  return a === b;
}

/**
 * M1c: the value the field at `path` of `entity` shows: the stored one, else the material's for a
 * mesh value the entity does not store (undefined: none).
 */
export function shownFieldValue(
  entity: Entity,
  path: ScenePath,
  registry: SceneRegistry = sceneRegistry,
): unknown {
  const stored = valueAtPath(entity, path);
  if (stored !== undefined || path[0] !== 'components' || path[2] !== 'data') return stored;
  const item = entity.components.find((c) => c.id === path[1]);
  if (!item) return undefined;
  const last = path[path.length - 1];
  const keys = path.slice(3, typeof last === 'number' ? -1 : undefined).map(String);
  const v = unstoredDataValue(item, keys, registry);
  return typeof last === 'number' ? valueAtPath(v, [last]) : v;
}

/** A copy of `v` with `value` at `path` (objects / arrays copied on the way). */
function withValueAt(v: unknown, path: ScenePath, value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (Array.isArray(v)) {
    // a component is addressed by its id (as `valueAtPath` reads it)
    const at = typeof head === 'number' ? head : v.findIndex((x) => x?.id === head);
    if (at < 0) return v;
    const out = v.slice();
    out[at] = withValueAt(v[at], rest, value);
    return out;
  }
  const inner =
    v !== null && typeof v === 'object' ? (v as Record<string | number, unknown>)[head] : undefined;
  const next = withValueAt(inner, rest, value);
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
