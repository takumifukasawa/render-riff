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
 *   (timeline evaluation, onTimeline: F2, no-ops) -> (fixedUpdate-before systems -> fixedUpdate
 *   -> fixedUpdate-after systems) x `steps` -> update -> update-after systems -> lateUpdate-before
 *   systems -> lateUpdate -> lateUpdate-after systems. Instances run in scene order, then
 *   component list order.
 * - Clocks: `ctx.time` / `ctx.dt` = the host frame, `ctx.fixedDt` = the fixed step,
 *   `ctx.timeline.time` = `ctx.time` until F2. `ctx.random` is seeded (mulberry32) and goes back
 *   to the seed on Play and on Restart.
 * - Props are resolved every frame from the item's data (an inspector edit takes effect while
 *   running): number param refs through `resolveParam` (unknown = the prop default), ref props to
 *   the entity / to the referenced component's instance (null when absent).
 * - Writes (SA04, `ctx.write`): to the output-local override patch (`override.ts`), owned by the
 *   writing instance (`<entity>\0<component>\0<type>`) or system; `ctx.scene` / `self.entity` /
 *   ref props are the effective scene at the frame's start (authored + patch). A destroyed /
 *   removed instance's fields are dropped, so are a removed entity's; Stop and Restart clear the
 *   patch. `effectiveScriptRunner(r, scene)` is what the output renders.
 * - An exception in a hook disables only that instance (no further hooks, not even onDisable;
 *   Restart / Stop + Play give it a fresh try) and is reported through `onError`; a throwing
 *   system is skipped until Restart.
 *
 * Plain data + functions; the host (the output window) feeds it `HostFrame`s.
 */
import { componentEnabled } from './hierarchy';
import { activeModules, moduleRegistry, type ModuleRegistry, type SystemDef } from './modules';
import {
  clearOverrides,
  createOverrides,
  dropOwnerOverrides,
  effective,
  pruneOverrides,
  writeOverride,
  type Overrides,
} from './override';
import type {
  AnyComponentDefinition,
  ComponentHookName,
  ComponentSelf,
  PropsSchema,
  ScriptContext,
} from './script';
import type { ComponentItem, Entity, Scene } from './types';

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
      stage: ComponentHookName;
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
};

type InstanceState = 'enabled' | 'disabled' | 'failed';

type MutableSelf = {
  id: string;
  type: string;
  entity: Entity;
  props: Record<string, unknown>;
};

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
  playing: boolean;
  /** Scene order (entity, then component list). */
  instances: Map<string, Instance>;
  failedSystems: Set<SystemDef>;
  rng: number;
  readonly random: () => number;
  /** The last frame's context (teardown hooks on Stop / Restart see it). */
  lastCtx: ScriptContext | null;
  /** SA04: the override patch the scripts write (cleared by Stop / Restart). */
  readonly overrides: Overrides;
  /** Who `ctx.write` writes as right now (an instance / system key; null = outside a hook). */
  owner: string | null;
  /** The frame's authored entities by id (`ctx.write` checks a value against these). */
  byId: Map<string, Entity>;
};

export type ScriptRunnerStatus = {
  playing: boolean;
  instances: { entity: string; component: string; type: string; state: InstanceState }[];
};

const EMPTY_SCENE: Scene = { version: 5, entities: [] };

export function createScriptRunner(o: ScriptRunnerOptions = {}): ScriptRunner {
  const seed = (o.seed ?? 1) >>> 0;
  const r: ScriptRunner = {
    registry: o.registry ?? moduleRegistry,
    seed,
    onError: o.onError ?? (() => {}),
    resolveParam: o.resolveParam ?? (() => undefined),
    playing: false,
    instances: new Map(),
    failedSystems: new Set(),
    rng: seed,
    random: () => nextRandom(r),
    lastCtx: null,
    overrides: createOverrides(),
    owner: null,
    byId: new Map(),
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
    resetScriptRunner(r);
    r.playing = true;
  } else {
    teardownScriptRunner(r);
    r.playing = false;
  }
}

/** Restart: every instance torn down (they start again on the next frame), random reseeded. */
export function restartScriptRunner(r: ScriptRunner): void {
  teardownScriptRunner(r);
  resetScriptRunner(r);
}

function resetScriptRunner(r: ScriptRunner): void {
  r.rng = r.seed;
  r.failedSystems.clear();
}

function teardownScriptRunner(r: ScriptRunner): void {
  const ctx = r.lastCtx ?? makeCtx(r, EMPTY_SCENE, { time: 0, dt: 0, steps: 0, fixedDt: 0 });
  for (const inst of r.instances.values()) destroyInstance(r, inst, ctx);
  r.instances.clear();
  clearOverrides(r.overrides);
}

/** SA04: the scene as it renders (the override patch over `authored`). */
export function effectiveScriptRunner(r: ScriptRunner, authored: Scene): Scene {
  return effective(authored, r.overrides.patch);
}

function writeScriptRunner(
  r: ScriptRunner,
  target: Entity | string,
  path: Parameters<ScriptContext['write']>[1],
  value: unknown,
): void {
  if (r.owner === null) throw new Error('ctx.write: only inside a hook or a system');
  const id = typeof target === 'string' ? target : (target as Entity | null)?.id;
  const e = typeof id === 'string' ? r.byId.get(id) : undefined;
  if (!e) throw new Error(`ctx.write: no entity ${String(id)} in the scene`);
  writeOverride(r.overrides, r.owner, e, path, value);
}

function makeCtx(r: ScriptRunner, scene: Scene, f: RunnerFrame): ScriptContext {
  return {
    scene,
    write: (target, path, value) => writeScriptRunner(r, target, path, value),
    time: f.time,
    dt: f.dt,
    fixedDt: f.fixedDt,
    timeline: { time: f.time },
    random: r.random,
  };
}

/** One host frame. Does nothing in Edit. */
export function execScriptRunner(r: ScriptRunner, scene: Scene, f: RunnerFrame): void {
  if (!r.playing) return;
  r.byId = new Map(scene.entities.map((e) => [e.id, e]));
  pruneOverrides(r.overrides, (id) => r.byId.has(id));
  // the scripts see the effective scene (their own writes of the previous frames)
  const view = effectiveScriptRunner(r, scene);
  const ctx = makeCtx(r, view, f);
  r.lastCtx = ctx;
  const modules = activeModules(r.registry);
  const defs = new Map<string, AnyComponentDefinition>();
  for (const m of modules) for (const c of m.components) defs.set(c.id, c);
  const order = syncInstances(r, view, defs, ctx);
  for (const inst of order) resolveProps(r, inst, view);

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
  // F2: timeline evaluation and onTimeline go here (no-ops in F1)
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
}

/** Brings the instance set in line with the scene; returns the instances in scene order. */
function syncInstances(
  r: ScriptRunner,
  scene: Scene,
  defs: Map<string, AnyComponentDefinition>,
  ctx: ScriptContext,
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
      if (def)
        wanted.push({ key: `${entity.id}\u0000${item.id}\u0000${item.type}`, entity, item, def });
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
        self: { id: w.item.id, type: w.item.type, entity: w.entity, props: {} },
        state: 'disabled',
        awake: false,
        started: false,
        item: w.item,
      };
    }
    inst.self.entity = w.entity;
    inst.item = w.item;
    next.set(w.key, inst);
    order.push(inst);
  }
  r.instances = next;
  for (const inst of order) {
    if (inst.state === 'enabled' && !componentEnabled(inst.item.data)) {
      inst.state = 'disabled';
      callHook(r, inst, 'onDisable', ctx);
    }
  }
  for (const inst of order) {
    if (inst.state !== 'disabled' || !componentEnabled(inst.item.data)) continue;
    resolveProps(r, inst, scene);
    inst.state = 'enabled';
    inst.awake = true;
    callHook(r, inst, 'onEnable', ctx);
    if (inst.state === 'enabled' && !inst.started) {
      inst.started = true;
      callHook(r, inst, 'start', ctx);
    }
  }
  return order;
}

function destroyInstance(r: ScriptRunner, inst: Instance, ctx: ScriptContext): void {
  if (inst.state === 'enabled') callHook(r, inst, 'onDisable', ctx);
  // a failed instance (now or before) gets no further hooks
  if (inst.state !== 'failed' && inst.awake) callHook(r, inst, 'onDestroy', ctx);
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
  r.owner = inst.key;
  try {
    fn(inst.self as unknown as ComponentSelf<PropsSchema>, ctx);
  } catch (error) {
    inst.state = 'failed';
    r.onError({
      kind: 'component',
      type: inst.def.id,
      entity: inst.self.entity.id,
      entityName: inst.self.entity.name,
      component: inst.self.id,
      stage: hook,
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

/** `self.props` from the item's data (absent keys = the defaults). */
function resolveProps(r: ScriptRunner, inst: Instance, scene: Scene): void {
  const data = inst.item.data;
  const out: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(inst.def.props as PropsSchema)) {
    const v = key in data ? data[key] : p.default;
    switch (p.kind) {
      case 'number':
        out[key] =
          typeof v === 'number'
            ? v
            : typeof v === 'object' &&
                v !== null &&
                typeof (v as { param?: unknown }).param === 'string'
              ? (r.resolveParam((v as { param: string }).param) ?? p.default)
              : p.default;
        break;
      case 'ref': {
        const e = typeof v === 'string' ? scene.entities.find((x) => x.id === v) : undefined;
        if (!e) out[key] = null;
        else if (p.target.kind === 'entity') out[key] = e;
        else out[key] = componentInstanceOf(r, e, p.target.id);
        break;
      }
      default:
        out[key] = v;
    }
  }
  inst.self.props = out;
}

/** The first instance of component type `type` on `e` (list order), as a hook sees it. */
function componentInstanceOf(r: ScriptRunner, e: Entity, type: string): ComponentSelf | null {
  for (const item of e.components) {
    if (item.type !== type) continue;
    const inst = r.instances.get(`${e.id}\u0000${item.id}\u0000${item.type}`);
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
