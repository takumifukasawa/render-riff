/**
 * SA03 (decision 0022 B): the script runner. Runs the component instances of the active modules'
 * component definitions (`activeComponentDefinitions`) and the modules' systems
 * (`moduleSystems`) once per host frame, in Play only (Edit runs nothing).
 *
 * - Instances: one per component item whose type an active module defines, keyed by entity id +
 *   component id. `onEnable` then `start` (once per instance) when it first runs enabled;
 *   `onDisable` when its `data.enabled` turns false, `onEnable` when it turns back (no second
 *   `start`); `onDisable` + `onDestroy` when the item / entity goes, on Stop and on Restart.
 *   An instance that never ran enabled is dropped without hooks.
 * - Frame order: lifecycle (destroy / disable, then enable / start) -> update-before systems ->
 *   timeline evaluation (TL05: the injected `evaluateTimeline`) -> onSeek (when it seeked) ->
 *   event handlers of the markers it passed (CA3: `timelineEvents`, Play only) ->
 *   onTimeline (only while it returns a clock) -> (fixedUpdate-before systems -> fixedUpdate
 *   -> fixedUpdate-after systems) x `steps` -> update -> update-after systems -> lateUpdate-before
 *   systems -> lateUpdate -> lateUpdate-after systems. Instances run in scene order, then
 *   component list order.
 * - Clocks: `ctx.time` / `ctx.dt` = the host frame, `ctx.fixedDt` = the fixed step,
 *   `ctx.timeline` = the clock `evaluateTimeline` returned this frame (before the evaluation: the
 *   previous frame's); without an evaluator or when it returns null, the host clock
 *   (`hostTimeline`). `ctx.random` is seeded (mulberry32) and goes back
 *   to the seed on Play and on Restart.
 * - Props are read live from the item's data of this frame with the override patch (an inspector
 *   edit takes effect while running; SA05c: a value another script wrote shows at once, also to a
 *   component running later in the same frame): number param refs through `resolveParam`
 *   (unknown = the prop default; a script-written number replaces the binding while written), ref
 *   props to the entity's view / to the referenced component's instance (null when absent). One
 *   `props` object per instance (no new keys; read tuples are frozen copies).
 * - SA05c: writing another component's props (`spin.props.speed = 2`, also a non-script
 *   component's data view and `ctx.write(e, ['components', id, 'data', key], v)`) goes to the patch,
 *   checked against the prop schema (`propWriteValue`). SB00: a component writes its own props
 *   the same way (`self.props.x = v`, owner = that instance; decision 0022 C, as in Unity / UE).
 * - SB00: `self.state` = the object `state()` of the definition returned when the instance was
 *   created (`{}` without one); one per instance, dropped with it (Stop / Restart / destroy).
 * - SA05 access API (`ctx.getComponent / getComponents / findEntity / getChildren`): entity views
 *   (`EntityView`, one per id, kept while the entity exists) read live (authored entity of the
 *   frame + the patch as it is now) and write through `ctx.write`'s primitive; component lookups
 *   by definition return the instances (`self` objects), by string type id also a frozen data
 *   snapshot of non-script components.
 * - Writes (SA04, `ctx.write`; SA05: entity views call the same primitive): to the output-local
 *   override patch (`override.ts`), owned by the writing instance (`<entity>\0<component>\0<type>`)
 *   or system; `ctx.scene` is the effective scene at the frame's start (authored + patch; from the
 *   timeline evaluation on, under this frame's timeline values). A destroyed /
 *   removed instance's fields are dropped, so are a removed entity's; Stop and Restart clear the
 *   patch. `effectiveScriptRunner(r, scene)` is what the output renders.
 * - A failed instance keeps the values it wrote (its fields stay in the patch) until it is
 *   destroyed (Stop / Restart / its item or entity going), like a disabled one (0022 B: disabled
 *   keeps its writes).
 * - SB05b: `holdProjectScriptRunner(r, true)` (Panic Safe) tears down the instances of non built-in
 *   modules on the next frame (their fields dropped) and skips their systems; `render-riff` ones run on.
 * - An exception in a hook disables only that instance (no further hooks, not even onDisable;
 *   Restart / Stop + Play give it a fresh try) and is reported through `onError`; a throwing
 *   system is skipped until Restart.
 *
 * Plain data + functions; the host (the output window) feeds it `HostFrame`s.
 */
import { componentEnabled } from './hierarchy';
import { localMatrix } from './math';
import { mat4dOf, multiplyPose } from './pose';
import { KIND_KEY } from './registry';
import {
  activeModules,
  isBuiltinModuleName,
  moduleRegistry,
  type ModuleRegistry,
  type SystemDef,
} from './modules';
import {
  clearOverrides,
  createOverrides,
  dropOwnerOverrides,
  effective,
  effectiveEntity,
  mergeOverrideData,
  pruneOverrides,
  writeOverride,
  type OverridePath,
  type Overrides,
} from './override';
import {
  clearTimelineStack,
  createTimelineStack,
  effectiveTimelineStack,
  timelineHeldWarning,
  timelineStackActivation,
  timelineStackActivationRevision,
  timelineStackHasActivationTrack,
  timelineStackActive,
  timelineStackDrives,
  timelineStackEntity,
  timelineStackHolds,
  timelineStackRevision,
  type TimelineLayer,
  type TimelineStack,
} from './timeline-layer';
import { scriptWarnOnce } from './script-warn';
import {
  propWriteValue,
  type AnyComponentDefinition,
  hostTimeline,
  type ComponentHookName,
  type ComponentEventInfo,
  type ComponentSelf,
  type ComponentStageName,
  type EntityRef,
  type EntityView,
  type PropSchema,
  type PropsSchema,
  type ScriptContext,
  type ScriptTimeline,
  type UntypedComponentView,
} from './script';
import {
  SCENE_VERSION,
  type ComponentItem,
  type Entity,
  type JsonObject,
  type Scene,
  type Transform,
} from './types';

/** What one host frame gives the runner (a subset of the app's `HostFrame`). */
export type RunnerFrame = {
  /** Seconds on the host clock (0 at Restart). */
  time: number;
  /** Real seconds since the previous frame. */
  dt: number;
  /** Fixed steps due this frame. */
  steps: number;
  /** Seconds per fixed step. */
  fixedDt: number;
};

export type ScriptErrorReport =
  | {
      kind: 'component';
      type: string;
      entity: string;
      entityName: string;
      component: string;
      stage: ComponentStageName;
      /** CA3: stage `event`: the marker's event name (the handler that threw). */
      event?: string;
      message: string;
      error: unknown;
    }
  | {
      kind: 'system';
      module: string;
      stage: SystemDef['stage'];
      order: SystemDef['order'];
      message: string;
      error: unknown;
    };

export type ScriptRunnerOptions = {
  /** Default: the app-wide `moduleRegistry`. */
  registry?: ModuleRegistry;
  /** `ctx.random`'s seed (default 1). */
  seed?: number;
  onError?: (e: ScriptErrorReport) => void;
  /** A number prop's param ref -> its value (undefined = unknown: the prop default is used). */
  resolveParam?: (id: string) => number | undefined;
  /** TL05: see `ScriptRunner.evaluateTimeline`. */
  evaluateTimeline?: TimelineEvaluator;
  /** CA3: see `ScriptRunner.timelineEvents`. */
  timelineEvents?: TimelineEventSource;
};

/**
 * TL05 (decision 0028 §6): the timeline evaluation of one frame, run after the update-before
 * systems. It writes the timeline values (its own layer, TL08) and returns the main director's
 * clock, or null when there is no director (then `ctx.timeline` is the host clock and no
 * `onTimeline` runs). `seeked`: the director jumped this frame (`onSeek` runs before `onTimeline`).
 */
export type TimelineEvaluator = (ctx: ScriptContext, f: RunnerFrame) => TimelineEvaluation | null;
export type TimelineEvaluation = { clock: ScriptTimeline; seeked?: boolean };

/**
 * CA3 (decision 0037 §6.1, §6.3): one marker the timeline evaluation of this frame passed (the
 * host's `timelineCoreFired` entries fit). Read during the frame only (the host reuses entries);
 * `arg` is the marker's own value: the runner clones it per call.
 */
export type TimelineFiredMarker = {
  readonly director: {
    readonly entity: string;
    readonly component: string;
    readonly timelineName: string;
  };
  readonly tick: number;
  readonly time: number;
  /** The bound entity's id. */
  readonly entity: string;
  readonly event: string;
  readonly arg: unknown;
  readonly trackId: string;
  readonly markerId: string;
};
/** CA3: the markers the last timeline evaluation passed (directors in scene order, then pass order). */
export type TimelineEventSource = () => readonly TimelineFiredMarker[];

type InstanceState = 'enabled' | 'disabled' | 'failed';

type MutableSelf = {
  id: string;
  type: string;
  entity: EntityView;
  props: Readonly<Record<string, unknown>>;
  /** SB00: the private per-instance state. */
  state: object;
};

/** SA05: one entity view and the authored entity it reads (updated every frame). */
type ViewState = { view: EntityView; last: Entity };

type Instance = {
  readonly key: string;
  readonly def: AnyComponentDefinition;
  readonly self: MutableSelf;
  state: InstanceState;
  /** onEnable ran at least once (so onDestroy is due on removal). */
  awake: boolean;
  started: boolean;
  item: ComponentItem;
};

export type ScriptRunner = {
  readonly registry: ModuleRegistry;
  readonly seed: number;
  readonly onError: (e: ScriptErrorReport) => void;
  readonly resolveParam: (id: string) => number | undefined;
  /** TL05: the timeline evaluation (null = none: the host clock, no onTimeline). */
  evaluateTimeline: TimelineEvaluator | null;
  /**
   * CA3 (0037 §6.1): the markers the timeline evaluation passed; read right after it in Play
   * (null = none). Only while `evaluateTimeline` is set.
   */
  timelineEvents: TimelineEventSource | null;
  /** TL05: what `ctx.timeline` reads right now. */
  timeline: ScriptTimeline;
  playing: boolean;
  /**
   * TL08 (0028 §9): Edit Preview is on. While not playing, a frame runs only the timeline
   * evaluation and the `onSeek` / `onTimeline` of the definitions declaring `previewInEdit: true`
   * (no systems, no `start` / `update`); those instances exist only while previewing (Play and
   * Preview off tear them down with the layer and their patch fields).
   */
  preview: boolean;
  /**
   * SB05b: the project's (non built-in) modules are held (Panic Safe): their instances are torn
   * down on the next frame (onDisable / onDestroy, their patch fields dropped) and neither they
   * nor their systems run; built-in modules (`render-riff`, ...) keep running.
   */
  holdProject: boolean;
  /** Scene order (entity, then component list). */
  instances: Map<string, Instance>;
  failedSystems: Set<SystemDef>;
  /** VS1: the entity whose component is being torn down (its writes to a deleted entity do nothing). */
  destroying: string | null;
  rng: number;
  readonly random: () => number;
  /** The last frame's context (teardown hooks on Stop / Restart see it). */
  lastCtx: ScriptContext | null;
  /**
   * RF1: the frame's start under the timeline layer (authored + patch) and the layer revision
   * `lastCtx.scene` was built at: the timeline stage rebuilds `ctx.scene` over it when the
   * evaluation changed the layer (onTimeline and later see this frame's timeline values).
   */
  frameBase: Scene;
  frameLayerRevision: number;
  /** TL20: the stack's activation revision the lifecycle was last synced against. */
  syncedActivationRevision: number;
  /**
   * TL20b: the timeline has been evaluated since Play / Restart. Until then the layer shows no
   * activation yet, so the first lifecycle sync defers the first enable of instances on entities
   * a bound timeline has an activation track for (the sync after the evaluation decides).
   */
  activationSettled: boolean;
  /** SA04: the override patch the scripts write (cleared by Stop / Restart). */
  readonly overrides: Overrides;
  /**
   * TL06 (0028 §5): the timeline layer, on top of the patch (its own write port: the timeline
   * evaluation applies its output here; Stop clears it). Activation `enabled` is read by the
   * instances' onEnable / onDisable.
   */
  readonly timelineLayer: TimelineLayer;
  /**
   * TL17 (0028 §5): the timeline layers of every director, stacked in scene order (a later
   * director on top). Starts with `timelineLayer` as its one layer; the timeline evaluation sets
   * one layer per director (`setTimelineStackLayers`). Everything reads the stack.
   */
  readonly timelineStack: TimelineStack;
  /** Who `ctx.write` writes as right now (an instance / system key; null = outside a hook). */
  owner: string | null;
  /** The frame's authored entities by id, in scene order (`ctx.write` checks values on these). */
  byId: Map<string, Entity>;
  /** SA05: the entity views handed out, by entity id (dropped when the entity goes / on Stop). */
  views: Map<string, ViewState>;
  /** SA05c: the active modules' component definitions by type id (this frame's). */
  defs: Map<string, AnyComponentDefinition>;
  /**
   * V6R01: the stored type + kind of each component with patch fields, as of the end of the last
   * frame (`entity id \0 component id`): a kind switch replaces the whole data (other keys), so
   * the component's fields drop when it changes.
   */
  shapes: Map<string, string>;
};

export type ScriptRunnerStatus = {
  playing: boolean;
  instances: { entity: string; component: string; type: string; state: InstanceState }[];
};

const EMPTY_SCENE: Scene = { version: SCENE_VERSION, entities: [] };

export function createScriptRunner(o: ScriptRunnerOptions = {}): ScriptRunner {
  const seed = (o.seed ?? 1) >>> 0;
  const stack = createTimelineStack();
  const r: ScriptRunner = {
    registry: o.registry ?? moduleRegistry,
    seed,
    onError: o.onError ?? (() => {}),
    resolveParam: o.resolveParam ?? (() => undefined),
    evaluateTimeline: o.evaluateTimeline ?? null,
    timelineEvents: o.timelineEvents ?? null,
    timeline: hostTimeline(0, 0),
    playing: false,
    preview: false,
    holdProject: false,
    instances: new Map(),
    failedSystems: new Set(),
    destroying: null,
    rng: seed,
    random: () => nextRandom(r),
    lastCtx: null,
    frameBase: EMPTY_SCENE,
    frameLayerRevision: 0,
    syncedActivationRevision: 0,
    activationSettled: false,
    overrides: createOverrides(),
    timelineLayer: stack.layers[0]!,
    timelineStack: stack,
    owner: null,
    byId: new Map(),
    views: new Map(),
    defs: new Map(),
    shapes: new Map(),
  };
  return r;
}

/** mulberry32: [0, 1), 32-bit state. */
function nextRandom(r: ScriptRunner): number {
  r.rng = (r.rng + 0x6d2b79f5) >>> 0;
  let t = r.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Play (fresh: the random back to its seed) / Stop (every instance torn down). */
export function setPlayingScriptRunner(r: ScriptRunner, playing: boolean): void {
  if (playing === r.playing) return;
  if (playing) {
    // TL08: the Edit Preview instances (and what they and the layer showed) end with Edit
    if (r.instances.size > 0 || r.preview) teardownScriptRunner(r);
    resetScriptRunner(r);
    r.playing = true;
  } else {
    teardownScriptRunner(r);
    r.playing = false;
  }
}

/** SB05b: hold / release the project's (non built-in) modules; see `ScriptRunner.holdProject`. */
export function holdProjectScriptRunner(r: ScriptRunner, hold: boolean): void {
  r.holdProject = hold;
}

/** Restart: every instance torn down (they start again on the next frame), random reseeded. */
export function restartScriptRunner(r: ScriptRunner): void {
  teardownScriptRunner(r);
  resetScriptRunner(r);
}

/**
 * TL08 (0028 §9): Edit Preview on / off (see `ScriptRunner.preview`). Off in Edit tears the
 * preview instances down (onDisable / onDestroy) and clears their patch fields and the timeline
 * layer: the authored values show again. In Play it only records the choice for the next Edit.
 */
export function setPreviewScriptRunner(r: ScriptRunner, preview: boolean): void {
  if (preview === r.preview) return;
  r.preview = preview;
  if (!preview && !r.playing) {
    teardownScriptRunner(r);
    r.lastCtx = null;
  }
}

/** TL05: sets (or clears with null) the timeline evaluation; see `TimelineEvaluator`. */
export function setTimelineEvaluatorScriptRunner(
  r: ScriptRunner,
  evaluate: TimelineEvaluator | null,
): void {
  r.evaluateTimeline = evaluate;
}

/** CA3: sets (or clears with null) the fired-marker source; see `ScriptRunner.timelineEvents`. */
export function setTimelineEventsScriptRunner(
  r: ScriptRunner,
  source: TimelineEventSource | null,
): void {
  r.timelineEvents = source;
}

/**
 * TL05 (decision 0028 §6): the main director jumped to `clock` outside a frame (a `timeline.seek`
 * handled between frames): `ctx.timeline` becomes `clock` and every enabled instance's `onSeek`
 * runs (scene order). Nothing in Edit (TL08: except during Edit Preview, for its `previewInEdit`
 * instances) or before the first frame.
 */
export function seekScriptRunner(r: ScriptRunner, clock: ScriptTimeline): void {
  if ((!r.playing && !r.preview) || !r.lastCtx) return;
  r.timeline = clock;
  runTimelineHook(r, 'onSeek', r.lastCtx);
}

function runTimelineHook(r: ScriptRunner, hook: 'onTimeline' | 'onSeek', ctx: ScriptContext): void {
  for (const inst of r.instances.values()) {
    if (inst.state !== 'enabled') continue;
    const fn = inst.def[hook];
    if (!fn) continue;
    const t = r.timeline.time;
    guardHook(r, inst, hook, () => fn(inst.self as unknown as ComponentSelf<PropsSchema>, t, ctx));
  }
}

function resetScriptRunner(r: ScriptRunner): void {
  r.timeline = hostTimeline(0, 0);
  r.rng = r.seed;
  r.failedSystems.clear();
  r.activationSettled = false;
}

function teardownScriptRunner(r: ScriptRunner): void {
  const ctx = r.lastCtx ?? makeCtx(r, EMPTY_SCENE, { time: 0, dt: 0, steps: 0, fixedDt: 0 });
  for (const inst of r.instances.values()) destroyInstance(r, inst, ctx);
  r.instances.clear();
  r.views.clear();
  r.shapes.clear();
  clearOverrides(r.overrides);
  clearTimelineStack(r.timelineStack);
  r.activationSettled = false;
}

/** SA04: the scene as it renders (the override patch over `authored`, TL06 the timeline layer on top). */
export function effectiveScriptRunner(r: ScriptRunner, authored: Scene): Scene {
  return effectiveTimelineStack(effective(authored, r.overrides.patch), r.timelineStack);
}

/** TL06: one entity as it renders (patch, then the timeline layer). */
function entityNow(r: ScriptRunner, e: Entity): Entity {
  return timelineStackEntity(effectiveEntity(e, r.overrides.patch), r.timelineStack);
}

/**
 * TL06 (0028 §5): a script write to a field the timeline holds stays in the patch (hidden while
 * held) and warns once per writer type (a component type, a module's systems).
 */
function warnTimelineHeld(r: ScriptRunner, id: string, path: OverridePath): void {
  const stack = r.timelineStack;
  if (!timelineStackActive(stack)) return;
  const fields =
    path.length === 1 ? ['transform.t', 'transform.r', 'transform.s'] : [path.join('.')];
  const field = fields.find((f) => timelineStackHolds(stack, id, f));
  if (field === undefined || r.owner === null) return;
  const parts = r.owner.split('\u0000');
  const who = parts[0] === 'system' ? `the ${parts[1]} system` : `${parts[2]} (a script component)`;
  const type = parts[0] === 'system' ? `system:${parts[1]}` : parts[2]!;
  scriptWarnOnce(`timeline-held:${type}`, timelineHeldWarning(who, id, field));
}

const idOf = (ref: EntityRef): unknown =>
  typeof ref === 'string' ? ref : (ref as { id?: unknown } | null)?.id;

/** The one write primitive (ctx.write and the entity views). */
function writeScriptRunner(
  r: ScriptRunner,
  target: EntityRef,
  path: OverridePath,
  value: unknown,
): void {
  if (r.owner === null) throw new Error('ctx.write: only inside a hook or a system');
  const id = idOf(target);
  const e = typeof id === 'string' ? r.byId.get(id) : undefined;
  if (!e) {
    if (id === r.destroying) return; // its cleanup resets an entity that was deleted: nothing to do
    throw new Error(`ctx.write: no entity ${String(id)} in the scene`);
  }
  warnTimelineHeld(r, e.id, path);
  if (path[0] === 'components') {
    const item = e.components.find((c) => c.id === path[1]);
    const def = item ? r.defs.get(item.type) : undefined;
    if (def) {
      const schema = def.props as PropsSchema;
      // `enabled` is not a prop: writeOverride refuses it with its own message first
      writeOverride(r.overrides, r.owner, e, path, value, (key, v) =>
        propWriteValue(
          def.id,
          key,
          Object.prototype.hasOwnProperty.call(schema, key) ? schema[key] : undefined,
          v,
        ),
      );
      return;
    }
  }
  writeOverride(r.overrides, r.owner, e, path, value);
}

/** SA05c: the stored value of data `key` of component `item` on entity `id` now (patch first). */
function componentDataNow(
  r: ScriptRunner,
  id: string,
  item: ComponentItem,
): (key: string) => { found: boolean; value?: unknown } {
  return (key) => {
    // TL06: a value the timeline layer holds shows over the patch
    const e = timelineStackDrives(r.timelineStack, id) ? r.byId.get(id) : undefined;
    if (e && timelineStackHolds(r.timelineStack, id, `components.${item.id}.data.${key}`)) {
      const c = entityNow(r, e).components.find((x) => x.id === item.id);
      if (c && Object.prototype.hasOwnProperty.call(c.data, key))
        return { found: true, value: c.data[key] };
    }
    const p = Object.prototype.hasOwnProperty.call(r.overrides.patch, id)
      ? r.overrides.patch[id]!.components
      : undefined;
    const d = p && Object.prototype.hasOwnProperty.call(p, item.id) ? p[item.id]!.data : undefined;
    if (d && Object.prototype.hasOwnProperty.call(d, key)) return { found: true, value: d[key] };
    if (Object.prototype.hasOwnProperty.call(item.data, key))
      return { found: true, value: item.data[key] };
    return { found: false };
  };
}

/** A read value a script may keep: tuples and objects as frozen copies. */
function frozenValue<T>(v: T): T {
  if (Array.isArray(v)) return Object.freeze(v.slice()) as T;
  if (typeof v === 'object' && v !== null) return Object.freeze({ ...v }) as T;
  return v;
}

function deepFrozen<T>(v: T): T {
  if (typeof v !== 'object' || v === null) return v;
  for (const x of Object.values(v)) deepFrozen(x);
  return Object.freeze(v);
}

/** SA05: the view of `e` (one per id: the same object every frame). */
function entityViewOf(r: ScriptRunner, e: Entity): EntityView {
  const had = r.views.get(e.id);
  if (had) {
    had.last = e;
    return had.view;
  }
  const st = { last: e } as ViewState;
  st.view = createEntityView(r, st);
  r.views.set(e.id, st);
  return st.view;
}

function createEntityView(r: ScriptRunner, st: ViewState): EntityView {
  const id = st.last.id;
  const cur = (): Entity => entityNow(r, st.last);
  const write = (path: OverridePath, v: unknown): void => writeScriptRunner(r, id, path, v);
  const transform = {} as Transform;
  for (const k of ['t', 'r', 's'] as const) {
    Object.defineProperty(transform, k, {
      enumerable: true,
      get: () => frozenValue(cur().transform[k]),
      set: (v: unknown) => write(['transform', k], v),
    });
  }
  Object.freeze(transform);
  return Object.freeze({
    id,
    get name() {
      return st.last.name;
    },
    get parent() {
      return st.last.parent;
    },
    get transform(): Transform {
      return transform;
    },
    set transform(v: Transform) {
      write(['transform'], v);
    },
    get components() {
      return st.last.components;
    },
  });
}

/** SA06: `ctx.worldMatrix`: the entity's world matrix now (patch included, parents folded in). */
function worldMatrixOf(r: ScriptRunner, ref: EntityRef): Float64Array | null {
  const walk = (id: string, depth: number): Float64Array | null => {
    const e = r.byId.get(id);
    if (!e) return null;
    const local = mat4dOf(localMatrix(entityNow(r, e).transform));
    if (e.parent === null || depth > r.byId.size) return local;
    const parent = walk(e.parent, depth + 1);
    return parent ? multiplyPose(parent, local) : local;
  };
  const id = idOf(ref);
  return typeof id === 'string' ? walk(id, 0) : null;
}

const instanceKey = (entity: string, item: ComponentItem): string =>
  `${entity}\u0000${item.id}\u0000${item.type}`;

/** SA05: the components of type `key` (a definition or a type id) on `ref`, in list order. */
function componentViews(
  r: ScriptRunner,
  ref: EntityRef,
  key: AnyComponentDefinition | string,
): (ComponentSelf | UntypedComponentView)[] {
  const type = typeof key === 'string' ? key : (key as { id?: unknown } | null)?.id;
  if (typeof type !== 'string')
    throw new Error('getComponent: give a component definition or a component type id');
  const id = idOf(ref);
  const e = typeof id === 'string' ? r.byId.get(id) : undefined;
  if (!e) return [];
  const out: (ComponentSelf | UntypedComponentView)[] = [];
  for (const item of e.components) {
    if (item.type !== type) continue;
    const inst = r.instances.get(instanceKey(e.id, item));
    if (inst) out.push(inst.self as unknown as ComponentSelf);
    else if (typeof key === 'string')
      out.push(
        Object.freeze({
          id: item.id,
          type: item.type,
          entity: entityViewOf(r, e),
          props: componentDataView(r, e.id, item),
        }),
      );
  }
  return out;
}

/**
 * SA05c: a non-script component's data as a script sees it (string type id): reads = the stored
 * data with the patch (frozen copies), writes = the patch (checked against the stored shape).
 * SB07: nested data is a view too (`props.cfg.size = 3` writes `data.cfg.size`).
 */
function componentDataView(r: ScriptRunner, id: string, item: ComponentItem): JsonObject {
  return dataView(
    () => {
      // TL06: with the timeline layer on top when it drives this entity
      const e = r.byId.get(id);
      if (e && timelineStackDrives(r.timelineStack, id)) {
        const c = entityNow(r, e).components.find((x) => x.id === item.id);
        if (c) return c.data;
      }
      const p = Object.prototype.hasOwnProperty.call(r.overrides.patch, id)
        ? r.overrides.patch[id]!.components
        : undefined;
      const d =
        p && Object.prototype.hasOwnProperty.call(p, item.id) ? p[item.id]!.data : undefined;
      return d ? mergeOverrideData(item.data, d) : item.data;
    },
    (keys, v) =>
      writeScriptRunner(
        r,
        id,
        ['components', item.id, 'data', ...keys] as unknown as OverridePath,
        v,
      ),
    'component data',
  );
}

/** SB07: a nested data object (a plain object that is not a `{param}` binding). */
const isDataGroup = (v: unknown): v is JsonObject =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  !(Object.keys(v).length === 1 && typeof (v as JsonObject)['param'] === 'string');

/**
 * SB07: a script's view of a data object (actor data, a non-script component's data) at `at`:
 * reads are live (`read()` = the data with the patch now; a leaf as a frozen copy, a group as a
 * nested view of the same kind), an assignment writes the path through `write` (the override
 * patch: checked, owned), keys cannot be deleted or defined.
 */
function dataView(
  read: () => JsonObject,
  write: (keys: string[], v: unknown) => void,
  label: string,
  at: readonly string[] = [],
): JsonObject {
  const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const here = (): JsonObject | undefined => {
    let cur: unknown = read();
    for (const k of at) {
      if (!isDataGroup(cur) || !hasOwn(cur, k)) return undefined;
      cur = cur[k];
    }
    return isDataGroup(cur) ? cur : undefined;
  };
  const children = new Map<string, JsonObject>();
  const valueOf = (k: string | symbol): { found: boolean; value?: unknown } => {
    const h = typeof k === 'string' ? here() : undefined;
    if (!h || !hasOwn(h, k as string)) return { found: false };
    const v = h[k as string];
    if (!isDataGroup(v)) return { found: true, value: deepFrozen(JSON.parse(JSON.stringify(v))) };
    let child = children.get(k as string);
    if (!child) {
      child = dataView(read, write, label, [...at, k as string]);
      children.set(k as string, child);
    }
    return { found: true, value: child };
  };
  return new Proxy(Object.create(null) as JsonObject, {
    get: (_t, k) => valueOf(k).value,
    set: (_t, k, v) => {
      if (typeof k !== 'string') return false;
      write([...at, k], v);
      return true;
    },
    has: (_t, k) => valueOf(k).found,
    ownKeys: () => Object.keys(here() ?? {}),
    getOwnPropertyDescriptor: (_t, k) => {
      const v = valueOf(k);
      return v.found
        ? { value: v.value, writable: true, enumerable: true, configurable: true }
        : undefined;
    },
    deleteProperty: () => {
      throw new Error(`${label}: a script cannot delete a key`);
    },
    defineProperty: () => false,
  });
}

function makeCtx(r: ScriptRunner, scene: Scene, f: RunnerFrame): ScriptContext {
  return {
    scene,
    write: (target, path, value) => writeScriptRunner(r, target, path, value),
    getComponent: ((e: EntityRef, key: AnyComponentDefinition | string) =>
      componentViews(r, e, key)[0] ?? null) as ScriptContext['getComponent'],
    getComponents: ((e: EntityRef, key: AnyComponentDefinition | string) =>
      componentViews(r, e, key)) as ScriptContext['getComponents'],
    findEntity: (name) => {
      for (const e of r.byId.values()) if (e.name === name) return entityViewOf(r, e);
      return null;
    },
    getChildren: (ref) => {
      const id = idOf(ref);
      const out: EntityView[] = [];
      for (const e of r.byId.values()) if (e.parent === id) out.push(entityViewOf(r, e));
      return out;
    },
    worldMatrix: (e) => worldMatrixOf(r, e),
    time: f.time,
    dt: f.dt,
    fixedDt: f.fixedDt,
    get timeline() {
      return r.timeline;
    },
    random: r.random,
  };
}

/** One host frame. Does nothing in Edit. */
export function execScriptRunner(r: ScriptRunner, scene: Scene, f: RunnerFrame): void {
  if (!r.playing) {
    if (r.preview) previewFrame(r, scene, f);
    return;
  }
  const ctx = beginFrame(r, scene, f);
  const modules = activeModules(r.registry).filter(
    (m) => !r.holdProject || isBuiltinModuleName(m.name),
  );
  const defs = new Map<string, AnyComponentDefinition>();
  for (const m of modules) for (const c of m.components) defs.set(c.id, c);
  r.defs = defs;
  const order = syncInstances(r, ctx.scene, defs, ctx, true, !r.activationSettled);
  const runSystems = (stage: SystemDef['stage'], o: SystemDef['order']): void => {
    for (const m of modules) {
      for (const [k, s] of m.systems.entries()) {
        if (s.stage !== stage || s.order !== o || r.failedSystems.has(s)) continue;
        r.owner = `system\u0000${m.name}\u0000${k}`;
        try {
          s.run(ctx);
        } catch (error) {
          r.failedSystems.add(s);
          r.onError({
            kind: 'system',
            module: m.name,
            stage,
            order: o,
            message: messageOf(error),
            error,
          });
        } finally {
          r.owner = null;
        }
      }
    }
  };
  const runHook = (hook: 'fixedUpdate' | 'update' | 'lateUpdate'): void => {
    for (const inst of order) if (inst.state === 'enabled') callHook(r, inst, hook, ctx);
  };

  runSystems('update', 'before');
  evaluateTimelineStage(r, ctx, f);
  for (let i = 0; i < f.steps; i++) {
    runSystems('fixedUpdate', 'before');
    runHook('fixedUpdate');
    runSystems('fixedUpdate', 'after');
  }
  runHook('update');
  runSystems('update', 'after');
  runSystems('lateUpdate', 'before');
  runHook('lateUpdate');
  runSystems('lateUpdate', 'after');
  recordShapes(r);
}

/** The frame's authored entities, the patch pruned, the views updated; the frame's context. */
function beginFrame(r: ScriptRunner, scene: Scene, f: RunnerFrame): ScriptContext {
  r.byId = new Map(scene.entities.map((e) => [e.id, e]));
  pruneOverrides(
    r.overrides,
    (id) => r.byId.has(id),
    (id, cid) => {
      const c = r.byId.get(id)?.components.find((x) => x.id === cid);
      if (!c) return false;
      const was = r.shapes.get(`${id}\u0000${cid}`);
      return was === undefined || was === shapeOf(c);
    },
  );
  for (const [id, st] of r.views) {
    const e = r.byId.get(id);
    if (e) st.last = e;
    else r.views.delete(id);
  }
  // the scripts see the effective scene (their own writes of the previous frames)
  r.frameBase = effective(scene, r.overrides.patch);
  r.frameLayerRevision = timelineStackRevision(r.timelineStack);
  const ctx = makeCtx(r, effectiveTimelineStack(r.frameBase, r.timelineStack), f);
  r.lastCtx = ctx;
  return ctx;
}

/**
 * RF1 (0028 §6, A1-1): `ctx.scene` follows the main director: after the evaluation changed the
 * layer it is the frame's start (authored + the patch at the frame's start) under this frame's
 * timeline values. Script writes made during the frame still show only through the entity views.
 */
function refreshTimelineScene(r: ScriptRunner, ctx: ScriptContext): void {
  const rev = timelineStackRevision(r.timelineStack);
  if (rev === r.frameLayerRevision) return;
  r.frameLayerRevision = rev;
  (ctx as { scene: Scene }).scene = effectiveTimelineStack(r.frameBase, r.timelineStack);
}

/** TL05: timeline evaluation, then onSeek / onTimeline (0028 §6). */
function evaluateTimelineStage(r: ScriptRunner, ctx: ScriptContext, f: RunnerFrame): void {
  const evaluated = r.evaluateTimeline ? r.evaluateTimeline(ctx, f) : null;
  refreshTimelineScene(r, ctx);
  // TL20 (0028 §7): the evaluation changed an activation: onEnable / onDisable (and `start`) run
  // now, before onTimeline / fixedUpdate / update of this frame
  // (TL20b: also the first frame after Play / Restart, whose first enables were deferred)
  if (
    !r.activationSettled ||
    timelineStackActivationRevision(r.timelineStack) !== r.syncedActivationRevision
  ) {
    r.activationSettled = true;
    syncInstances(r, ctx.scene, r.defs, ctx, r.playing, false);
  }
  if (evaluated) {
    r.timeline = evaluated.clock;
    if (evaluated.seeked) runTimelineHook(r, 'onSeek', ctx);
  } else {
    r.timeline = hostTimeline(f.time, f.dt);
  }
  // CA3 (0037 §6.1): Play only (never Edit Preview), also when the main director has no clock
  if (r.playing && r.evaluateTimeline && r.timelineEvents) fireTimelineEvents(r, ctx);
  if (evaluated) runTimelineHook(r, 'onTimeline', ctx);
}

/**
 * CA3 (0037 §6.3-§6.6): calls `events[name]` of every enabled, not failed component of each
 * fired marker's entity (list order). A name no component on the entity declares warns once per
 * (director, track, name). Panic Safe skips the pass (no project definitions).
 */
function fireTimelineEvents(r: ScriptRunner, ctx: ScriptContext): void {
  const fired = r.timelineEvents!();
  if (fired.length === 0 || r.holdProject) return;
  for (const m of fired) {
    const entity = r.byId.get(m.entity);
    let handled = false;
    let info: ComponentEventInfo | null = null;
    for (const item of entity?.components ?? []) {
      const inst = r.instances.get(instanceKey(m.entity, item));
      const def = inst?.def ?? r.defs.get(item.type);
      const fn =
        def?.events && Object.hasOwn(def.events, m.event) ? def.events[m.event] : undefined;
      if (typeof fn !== 'function') continue;
      handled = true;
      if (!inst || inst.state !== 'enabled') continue;
      info ??= eventInfo(m);
      const arg = cloneArg(m.arg);
      const at = info;
      guardHook(
        r,
        inst,
        'event',
        () => fn(inst.self as unknown as ComponentSelf<PropsSchema>, ctx, arg, at),
        m.event,
      );
    }
    if (!handled) {
      const d = m.director;
      scriptWarnOnce(
        `event\u0000${d.entity}\u0000${d.component}\u0000${m.trackId}\u0000${m.event}`,
        `[timeline] no component on ${entity ? entity.name : `entity ${m.entity} (gone)`} handles "${m.event}" (event track ${m.trackId} of timeline ${d.timelineName}, director ${d.entity}/${d.component})`,
      );
    }
  }
}

/** A marker's `arg` (validated JSON, <= 4 KB) as a fresh copy per call (primitives as they are). */
const cloneArg = (v: unknown): unknown =>
  v !== null && typeof v === 'object' ? (JSON.parse(JSON.stringify(v)) as unknown) : v;

function eventInfo(m: TimelineFiredMarker): ComponentEventInfo {
  const d = m.director;
  return Object.freeze({
    tick: m.tick,
    time: m.time,
    director: Object.freeze({ entity: d.entity, component: d.component, timeline: d.timelineName }),
  });
}

/**
 * TL08 (0028 §9): an Edit Preview frame: the instances of the `previewInEdit: true` definitions
 * (onEnable, never `start`), the timeline evaluation and their onSeek / onTimeline. No systems,
 * no fixedUpdate / update / lateUpdate. Panic Safe holds the project's definitions here too.
 */
function previewFrame(r: ScriptRunner, scene: Scene, f: RunnerFrame): void {
  const ctx = beginFrame(r, scene, f);
  const defs = new Map<string, AnyComponentDefinition>();
  for (const m of activeModules(r.registry)) {
    if (r.holdProject && !isBuiltinModuleName(m.name)) continue;
    for (const c of m.components) if (c.previewInEdit === true) defs.set(c.id, c);
  }
  r.defs = defs;
  syncInstances(r, ctx.scene, defs, ctx, false, !r.activationSettled);
  evaluateTimelineStage(r, ctx, f);
  recordShapes(r);
}

/** V6R01: a component's stored type + kind (what its patch fields were written against). */
function shapeOf(c: ComponentItem): string {
  const kind = c.data[KIND_KEY];
  return typeof kind === 'string' ? `${c.type}\u0000${kind}` : c.type;
}

/** V6R01: the shapes of the components that have patch fields now (end of the frame). */
function recordShapes(r: ScriptRunner): void {
  r.shapes.clear();
  for (const [id, p] of Object.entries(r.overrides.patch)) {
    if (!p.components) continue;
    const e = r.byId.get(id);
    for (const cid of Object.keys(p.components)) {
      const c = e?.components.find((x) => x.id === cid);
      if (c) r.shapes.set(`${id}\u0000${cid}`, shapeOf(c));
    }
  }
}

/** Brings the instance set in line with the scene; returns the instances in scene order. */
function syncInstances(
  r: ScriptRunner,
  scene: Scene,
  defs: Map<string, AnyComponentDefinition>,
  ctx: ScriptContext,
  /** False in Edit Preview: instances get no `start` (TL08). */
  start: boolean,
  /** TL20b: the timeline has not been evaluated yet; see `ScriptRunner.activationSettled`. */
  deferActivated = false,
): Instance[] {
  const wanted: {
    key: string;
    entity: Entity;
    item: ComponentItem;
    def: AnyComponentDefinition;
  }[] = [];
  for (const entity of scene.entities) {
    for (const item of entity.components) {
      const def = defs.get(item.type);
      if (def) wanted.push({ key: instanceKey(entity.id, item), entity, item, def });
    }
  }
  const keep = new Map(wanted.map((w) => [w.key, w.def]));
  // gone (or its definition changed): torn down first
  for (const [key, inst] of r.instances) {
    if (keep.get(key) === inst.def) continue;
    destroyInstance(r, inst, ctx);
    r.instances.delete(key);
  }
  // disabled ones next, then the enabled ones (onEnable / start) in scene order
  const next = new Map<string, Instance>();
  const order: Instance[] = [];
  for (const w of wanted) {
    let inst = r.instances.get(w.key);
    if (!inst) {
      inst = {
        key: w.key,
        def: w.def,
        self: {
          id: w.item.id,
          type: w.item.type,
          entity: entityViewOf(r, w.entity),
          props: {},
          // SB00: private state, one object per instance (dropped with it)
          state: {},
        },
        state: 'disabled',
        awake: false,
        started: false,
        item: w.item,
      };
      inst.self.props = createPropsView(r, inst);
      const made = inst;
      const makeState = w.def.state;
      // a throwing `state()` fails this instance alone, as a hook does
      if (makeState) guardHook(r, made, 'state', () => void (made.self.state = makeState()));
    }
    inst.self.entity = entityViewOf(r, w.entity);
    // the AUTHORED item of this frame (`scene` is the effective one): the props read it + the patch
    inst.item = r.byId.get(w.entity.id)?.components.find((c) => c.id === w.item.id) ?? w.item;
    next.set(w.key, inst);
    order.push(inst);
  }
  r.instances = next;
  // TL06 (0028 §7): an activation of the timeline layer gives every component its `enabled`
  const enabledNow = (inst: Instance): boolean =>
    (timelineStackActivation(r.timelineStack, inst.self.entity.id) ??
      componentEnabled(inst.item.data)) &&
    !(
      deferActivated &&
      !inst.awake &&
      timelineStackHasActivationTrack(r.timelineStack, inst.self.entity.id)
    );
  for (const inst of order) {
    if (inst.state === 'enabled' && !enabledNow(inst)) {
      inst.state = 'disabled';
      callHook(r, inst, 'onDisable', ctx);
    }
  }
  for (const inst of order) {
    if (inst.state !== 'disabled' || !enabledNow(inst)) continue;
    inst.state = 'enabled';
    inst.awake = true;
    callHook(r, inst, 'onEnable', ctx);
    if (start && inst.state === 'enabled' && !inst.started) {
      inst.started = true;
      callHook(r, inst, 'start', ctx);
    }
  }
  r.syncedActivationRevision = timelineStackActivationRevision(r.timelineStack);
  return order;
}

function destroyInstance(r: ScriptRunner, inst: Instance, ctx: ScriptContext): void {
  r.destroying = inst.self.entity.id;
  if (inst.state === 'enabled') callHook(r, inst, 'onDisable', ctx);
  // a failed instance (now or before) gets no further hooks
  if (inst.state !== 'failed' && inst.awake) callHook(r, inst, 'onDestroy', ctx);
  r.destroying = null;
  // SA04: its fields go back to the authored values
  dropOwnerOverrides(r.overrides, inst.key);
}

function callHook(
  r: ScriptRunner,
  inst: Instance,
  hook: ComponentHookName,
  ctx: ScriptContext,
): void {
  const fn = inst.def[hook];
  if (!fn) return;
  guardHook(r, inst, hook, () => fn(inst.self as unknown as ComponentSelf<PropsSchema>, ctx));
}

/** Runs one hook of `inst` as its owner; an exception fails the instance and is reported. */
function guardHook(
  r: ScriptRunner,
  inst: Instance,
  hook: ComponentStageName,
  call: () => void,
  /** CA3: stage `event`: the event name (in the report). */
  event?: string,
): void {
  r.owner = inst.key;
  try {
    call();
  } catch (error) {
    inst.state = 'failed';
    r.onError({
      kind: 'component',
      type: inst.def.id,
      entity: inst.self.entity.id,
      entityName: inst.self.entity.name,
      component: inst.self.id,
      stage: hook,
      ...(event !== undefined ? { event } : {}),
      message: messageOf(error),
      error,
    });
  } finally {
    r.owner = null;
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * SA05c: the instance's `props` (one object for its life): each schema key reads live (the
 * item's data of this frame with the patch; absent = the default) and writes the patch.
 */
function createPropsView(r: ScriptRunner, inst: Instance): Readonly<Record<string, unknown>> {
  const out = {};
  for (const [key, p] of Object.entries(inst.def.props as PropsSchema)) {
    Object.defineProperty(out, key, {
      enumerable: true,
      get: () => {
        const v = componentDataNow(r, inst.self.entity.id, inst.item)(key);
        return resolveProp(r, p, v.found ? v.value : p.default);
      },
      set: (v: unknown) =>
        writeScriptRunner(r, inst.self.entity.id, ['components', inst.self.id, 'data', key], v),
    });
  }
  return Object.freeze(out);
}

/** One prop's stored value as a script reads it. */
function resolveProp(r: ScriptRunner, p: PropSchema, v: unknown): unknown {
  switch (p.kind) {
    case 'number':
      return typeof v === 'number'
        ? v
        : typeof v === 'object' &&
            v !== null &&
            typeof (v as { param?: unknown }).param === 'string'
          ? (r.resolveParam((v as { param: string }).param) ?? p.default)
          : p.default;
    case 'ref': {
      const e = typeof v === 'string' ? r.byId.get(v) : undefined;
      if (!e) return null;
      return p.target.kind === 'entity'
        ? entityViewOf(r, e)
        : componentInstanceOf(r, e, p.target.id);
    }
    default:
      return frozenValue(v);
  }
}

/** The first instance of component type `type` on `e` (list order), as a hook sees it. */
function componentInstanceOf(r: ScriptRunner, e: Entity, type: string): ComponentSelf | null {
  for (const item of e.components) {
    if (item.type !== type) continue;
    const inst = r.instances.get(instanceKey(e.id, item));
    if (inst) return inst.self as unknown as ComponentSelf;
  }
  return null;
}

export function statusScriptRunner(r: ScriptRunner): ScriptRunnerStatus {
  return {
    playing: r.playing,
    instances: [...r.instances.values()].map((i) => ({
      entity: i.self.entity.id,
      component: i.self.id,
      type: i.def.id,
      state: i.state,
    })),
  };
}
