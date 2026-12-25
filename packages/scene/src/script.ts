/**
 * SA02 (decision 0022 A / B): a script is a user-defined component type. `defineComponent` returns
 * a plain definition value (id, props schema, lifecycle hooks, events); the props schema builders
 * (`prop.number`, ...) give the defaults, the inspector metadata and the inferred TS types.
 * Definitions only: the runner that calls the hooks is SA03, the override patch SA04.
 *
 * Stored data (the scene's component item `data`) is plain JSON: a number prop may be a param ref
 * (`Animatable<number>`, props are Animatable), a ref prop holds an entity id or null. Scripts see
 * the resolved values (`Props<P>`): numbers, the referenced entity, or the referenced component.
 */
import { finiteTuple, isAnimatableNumber, isId, isPlainObject } from './checks';
import type { ComponentTypeDef } from './registry';
import { overrideWriteError, type OverridePath } from './override';
import type {
  Animatable,
  ComponentItem,
  EntityToken,
  JsonObject,
  Scene,
  Transform,
  Vec3,
} from './types';

// --- props schema ------------------------------------------------------------------------------

type PropMetaBase = {
  /** Inspector label; absent = the key. */
  label?: string;
  /** Inspector tooltip. */
  hint?: string;
};

export type NumberProp = PropMetaBase & {
  kind: 'number';
  default: number;
  min?: number;
  max?: number;
  step?: number;
};
export type BooleanProp = PropMetaBase & { kind: 'boolean'; default: boolean };
export type StringProp = PropMetaBase & { kind: 'string'; default: string };
/** sRGB-authored 0..1, like the core actors' `color`. */
export type ColorProp = PropMetaBase & { kind: 'color'; default: Vec3 };
export type Vec3Prop = PropMetaBase & { kind: 'vec3'; default: Vec3 };
export type EnumProp<O extends string = string> = PropMetaBase & {
  kind: 'enum';
  options: readonly O[];
  default: O;
};
/** What a ref prop picks: an entity, or an entity carrying a component of that definition. */
export type RefTarget = EntityToken | AnyComponentDefinition;
export type RefProp<T extends RefTarget = RefTarget> = PropMetaBase & {
  kind: 'ref';
  target: T;
  default: null;
};

export type PropSchema =
  NumberProp | BooleanProp | StringProp | ColorProp | Vec3Prop | EnumProp | RefProp;
export type PropsSchema = { readonly [key: string]: PropSchema };
type NoProps = Record<never, never>;

type Opts<P extends PropSchema> = Partial<Omit<P, 'kind'>>;

function checkedNumber(o: Opts<NumberProp>): NumberProp {
  const p: NumberProp = { ...o, kind: 'number', default: o.default ?? 0 };
  if (!Number.isFinite(p.default)) throw new Error('prop.number: default must be a finite number');
  if (!numberInRange(p, p.default))
    throw new Error(`prop.number: default ${p.default} is outside [${p.min}, ${p.max}]`);
  return p;
}

function checkedTuple(kind: 'color' | 'vec3', v: Vec3): Vec3 {
  if (!finiteTuple(v, 3)) throw new Error(`prop.${kind}: default must be 3 finite numbers`);
  return [v[0], v[1], v[2]];
}

/** The props schema builders (one per prop kind). Every option is optional. */
export const prop = {
  number: (o: Opts<NumberProp> = {}): NumberProp => checkedNumber(o),
  boolean: (o: Opts<BooleanProp> = {}): BooleanProp => ({
    ...o,
    kind: 'boolean',
    default: o.default ?? false,
  }),
  string: (o: Opts<StringProp> = {}): StringProp => ({
    ...o,
    kind: 'string',
    default: o.default ?? '',
  }),
  color: (o: Opts<ColorProp> = {}): ColorProp => ({
    ...o,
    kind: 'color',
    default: checkedTuple('color', o.default ?? [1, 1, 1]),
  }),
  vec3: (o: Opts<Vec3Prop> = {}): Vec3Prop => ({
    ...o,
    kind: 'vec3',
    default: checkedTuple('vec3', o.default ?? [0, 0, 0]),
  }),
  /** The first option is the default unless `default` names another. */
  enum: <const O extends string>(
    options: readonly O[],
    o: PropMetaBase & { default?: NoInfer<O> } = {},
  ): EnumProp<O> => {
    if (options.length === 0) throw new Error('prop.enum: needs at least one option');
    if (new Set(options).size !== options.length)
      throw new Error('prop.enum: options must be unique');
    const def = o.default ?? options[0]!;
    if (!options.includes(def)) throw new Error(`prop.enum: default ${def} is not an option`);
    return { ...o, kind: 'enum', options: [...options], default: def };
  },
  /** `ref(Entity)` or `ref(<definition>)`; stored as an entity id (null = none). */
  ref: <T extends RefTarget>(target: T, o: PropMetaBase = {}): RefProp<T> => ({
    ...o,
    kind: 'ref',
    target,
    default: null,
  }),
};

function numberInRange(p: NumberProp, v: number): boolean {
  return (p.min === undefined || v >= p.min) && (p.max === undefined || v <= p.max);
}

// --- inferred types ----------------------------------------------------------------------------

type RefValue<T> = T extends EntityToken
  ? EntityView
  : T extends ComponentDefinition<infer Q>
    ? ComponentHandle<Q>
    : never;

/** What a script sees for one prop. */
export type PropValue<P> = P extends NumberProp
  ? number
  : P extends BooleanProp
    ? boolean
    : P extends StringProp
      ? string
      : P extends ColorProp | Vec3Prop
        ? Vec3
        : P extends EnumProp<infer O>
          ? O
          : P extends RefProp<infer T>
            ? RefValue<T> | null
            : never;

/** What the scene stores for one prop (plain JSON). */
export type PropDataValue<P> = P extends NumberProp
  ? Animatable<number>
  : P extends RefProp
    ? string | null
    : PropValue<P>;

/**
 * The resolved props a script reads and writes (`self.props`, and the props of another component
 * reached with `getComponent` / `getComponents` / ref(<definition>)). Public fields as in Unity /
 * UE (decision 0022 C, SB00): a write goes to the override patch (`components.<id>.data.<key>`,
 * schema-checked, owned by the writing instance; 0023 applies). A ref prop takes an entity view /
 * a component (stored as its entity id), an id or null.
 */
export type Props<P extends PropsSchema> = { -readonly [K in keyof P]: PropValue<P[K]> };
/** SA05c name of the same type, kept for the handles of other components. */
export type PropsWrite<P extends PropsSchema> = Props<P>;
/** SB00: the private per-instance state (`state: () => ({...})`); a component without one has `{}`. */
export type NoState = Record<never, never>;
/** The component item's stored `data`. */
export type PropsData<P extends PropsSchema> = { [K in keyof P]: PropDataValue<P[K]> };

// --- definitions -------------------------------------------------------------------------------

/** SA05: an entity given by its view, a scene entity or its id. */
export type EntityRef = { readonly id: string } | string;

/**
 * SA05: an entity as a script sees it (`self.entity`, ref(Entity) props, `findEntity`, ...). One
 * object per entity id for the whole Play. Reads are LIVE: the authored entity of this frame with
 * the override patch as it is now (a write earlier in the frame shows at once); read tuples are
 * frozen copies (assign a whole tuple, do not mutate one in place). Writes go to the override
 * patch, through the same primitive as `ctx.write` (owned by the writing instance / system; only
 * inside a hook or a system; a value of the wrong shape throws):
 * `e.transform = {t, r, s}`, `e.transform.t | r | s = [...]`. `components` are the authored
 * items (the scripts' views: `ctx.getComponent`). V604 (decision 0024 A): there is no `actor`;
 * the role is the primary component, reached like any other (`ctx.getComponent(e, 'light')`).
 * V605 (decision 0024 B): `e.transform.r` is Euler degrees `[x, y, z]` (order YXZ: roll, then
 * pitch, then yaw), written as a whole tuple; a quaternion goes through `fromQuat(q)` /
 * `toQuat(r)` from `render-riff` (a 4-number `r` throws). There is no per-axis write.
 */
export type EntityView = {
  readonly id: string;
  readonly name: string;
  readonly parent: string | null;
  transform: Transform;
  readonly components: readonly ComponentItem[];
};

/**
 * SA05: a component reached by a string type id (the untyped escape hatch). A script component's
 * id gives its instance (as `ComponentHandle`); any other component (no active definition) gives
 * a view of its data as `props` (reads: the stored data with the override patch, read values are
 * frozen copies). SA05c: both write to the override patch (a non-script component's value is
 * checked against the stored value's shape).
 */
export type UntypedComponentView = {
  readonly id: string;
  readonly type: string;
  readonly entity: EntityView;
  readonly props: Record<string, unknown>;
};

/**
 * Passed to every hook and system (decision 0022 B). `time` / `dt` = the host frame, `fixedDt` =
 * the fixed step, `timeline.time` = the timeline clock (F2; equal to `time` until then),
 * `random` = seeded, reset by Restart. Filled by the runner (SA03).
 *
 * SA04: `scene` is the EFFECTIVE scene at the start of the frame (authored + the override patch:
 * what renders); from the timeline evaluation on (`onSeek`, `onTimeline`, the later hooks) it also
 * carries this frame's timeline values (RF1, 0028 §6). `write` is the one write primitive: it sets a transform field or a component
 * data key of an entity in the output-local override patch (never the authored scene; Stop / Restart
 * drop it). The writing instance owns the field until it is destroyed or another instance writes
 * it. A path that cannot be written or a value of the wrong shape throws (the hook's instance
 * turns off). SA05: scripts normally write through entity views (`EntityView`), which call it.
 *
 * SA05 access API (decision 0022 C): `getComponent(e, Def)` = the first instance of that
 * definition's type on `e` (list order), typed by the definition, null when there is none (the
 * entity / the component is missing or the type's module is not active); `getComponents` = all of
 * them. SA05c: their props are writable (`spin.props.speed = 2`: the override patch, path
 * `['components', <component id>, 'data', <key>]`, checked against the prop schema; read live, so
 * a component running later in the same frame reads the written value). A string type id instead of a definition is the untyped escape hatch
 * (`UntypedComponentView`). `findEntity(name)` = the first entity of that name in scene order (or
 * null), `getChildren(e)` = its direct children in scene order.
 */
export type ScriptContext = {
  readonly scene: Scene;
  readonly write: (target: EntityRef, path: OverridePath, value: unknown) => void;
  readonly getComponent: {
    <P extends PropsSchema>(e: EntityRef, def: ComponentDefinition<P>): ComponentHandle<P> | null;
    (e: EntityRef, type: string): UntypedComponentView | null;
  };
  readonly getComponents: {
    <P extends PropsSchema>(e: EntityRef, def: ComponentDefinition<P>): ComponentHandle<P>[];
    (e: EntityRef, type: string): UntypedComponentView[];
  };
  readonly findEntity: (name: string) => EntityView | null;
  readonly getChildren: (e: EntityRef) => EntityView[];
  /**
   * SA06: the world matrix (column-major, 16 numbers, a fresh copy) of an entity as it renders
   * right now: the authored entity with the override patch as it is now (earlier writes of this
   * frame show) through its parents (SC01: the iPhone Camera's capture pose is a write of the
   * iPhone module's `IphoneCamera` like any other). Null when the entity does not exist.
   */
  readonly worldMatrix: (e: EntityRef) => Float64Array | null;
  readonly time: number;
  readonly dt: number;
  readonly fixedDt: number;
  /**
   * TL05 (decision 0028 §6): the main director's clock (the first enabled `timelineDirector`).
   * Without one (or before a director is wired) it follows the host clock: `time` = `ctx.time`,
   * `dt` = `ctx.dt`, `tick` / `frame` at the default rates (24000 ticks/s, 60 fps),
   * `playing` = true while Play runs.
   */
  readonly timeline: ScriptTimeline;
  readonly random: () => number;
};

/** TL05: `ctx.timeline` (decision 0028 §6). */
export type ScriptTimeline = {
  /** Seconds (`tick / tickResolution`). */
  readonly time: number;
  /** Display frames (`tick / ticksPerFrame`, unrounded). */
  readonly frame: number;
  /** Ticks (may be unrounded: the audio clock). */
  readonly tick: number;
  /**
   * Seconds the playhead advanced since the previous frame; 0 on pause, on a seek frame and once
   * the clock has ended (the frame that reaches the end has the time up to the end).
   */
  readonly dt: number;
  readonly playing: boolean;
};

/** TL05: the default tick resolution (ticks per second) and display rate (decision 0028 §1). */
export const DEFAULT_TICK_RESOLUTION = 24000;
export const DEFAULT_DISPLAY_RATE = 60;

/** TL05: `ctx.timeline` while no director drives it: the host clock at the default rates. */
export function hostTimeline(time: number, dt: number): ScriptTimeline {
  return {
    time,
    frame: time * DEFAULT_DISPLAY_RATE,
    tick: time * DEFAULT_TICK_RESOLUTION,
    dt,
    playing: true,
  };
}

/**
 * One component instance as its own hooks see it (`self`): the same object for the instance's
 * whole life; `props` read live (the stored data of this frame with the override patch).
 */
export type ComponentSelf<P extends PropsSchema = PropsSchema, S extends object = NoState> = {
  /** The component item id (stable within the entity). */
  readonly id: string;
  readonly type: string;
  readonly entity: EntityView;
  readonly props: Props<P>;
  /**
   * SB00: the instance's private fields (Unity `private`): created by `state()` when the instance
   * is created (Play / Restart / added during Play), writable, any values; dropped on Stop /
   * destroy, never saved, never in the override patch, never in the inspector.
   */
  readonly state: S;
};

/**
 * SA05c: a component instance as OTHER scripts reach it (`getComponent`, `getComponents`,
 * ref(<definition>) props): the same object as its `self` at run time, typed with writable props
 * (`PropsWrite`; the private `state` is not part of the handle).
 */
export type ComponentHandle<P extends PropsSchema = PropsSchema> = {
  readonly id: string;
  readonly type: string;
  readonly entity: EntityView;
  readonly props: PropsWrite<P>;
};

export type ComponentHook<P extends PropsSchema, S extends object = NoState> = (
  self: ComponentSelf<P, S>,
  ctx: ScriptContext,
) => void;
/**
 * TL05 (decision 0028 §6): `onTimeline` / `onSeek`: `t` = the main director's seconds
 * (`ctx.timeline.time`).
 */
export type ComponentTimelineHook<P extends PropsSchema, S extends object = NoState> = (
  self: ComponentSelf<P, S>,
  t: number,
  ctx: ScriptContext,
) => void;
/**
 * CA3 (decision 0037 §6.3): where a timeline marker that called an event handler sits. `tick` /
 * `time` = the marker's position on its director's timeline (not `ctx.timeline`, which stays the
 * main director's).
 */
export type ComponentEventInfo = {
  readonly tick: number;
  readonly time: number;
  /** The director that passed the marker: its entity id, component id and timeline name. */
  readonly director: {
    readonly entity: string;
    readonly component: string;
    readonly timeline: string;
  };
};
/**
 * CA3 (decision 0037 §6): a function an event track's marker calls by name, in Play only, after
 * `onSeek` and before `onTimeline`. `arg` = a copy of the marker's `arg` (undefined without one).
 */
export type ComponentEvent<P extends PropsSchema, S extends object = NoState> = (
  self: ComponentSelf<P, S>,
  ctx: ScriptContext,
  arg: unknown,
  info: ComponentEventInfo,
) => void;

/** The stages of decision 0022 B (no `awake`, no per-entity `beforeUpdate`). */
export const COMPONENT_HOOKS = [
  'onEnable',
  'start',
  'fixedUpdate',
  'update',
  'lateUpdate',
  'onDisable',
  'onDestroy',
] as const;
export type ComponentHookName = (typeof COMPONENT_HOOKS)[number];
/**
 * TL05: every stage a component's code runs in (the lifecycle hooks + the timeline hooks; CA3:
 * `event` = one of its `events` handlers; `state` = the `state()` that makes its private state).
 */
export type ComponentStageName = ComponentHookName | 'state' | 'onTimeline' | 'onSeek' | 'event';

export type ComponentSpec<P extends PropsSchema, S extends object = NoState> = {
  /** The component type id, stored in scenes (not the file name: renaming the file keeps it). */
  id: string;
  props?: P;
  /** SB00: creates the private per-instance state (see `ComponentSelf.state`). */
  state?: () => S;
  onEnable?: ComponentHook<P, S>;
  start?: ComponentHook<P, S>;
  fixedUpdate?: ComponentHook<P, S>;
  update?: ComponentHook<P, S>;
  lateUpdate?: ComponentHook<P, S>;
  onDisable?: ComponentHook<P, S>;
  onDestroy?: ComponentHook<P, S>;
  /**
   * TL05 (decision 0028 §6): every frame right after the timeline evaluation (after the
   * update-before systems, before fixedUpdate), also while paused; only while a director runs.
   */
  onTimeline?: ComponentTimelineHook<P, S>;
  /** TL05: the main director jumped to `t` (a seek; a loop wrap is no seek). */
  onSeek?: ComponentTimelineHook<P, S>;
  /**
   * TL05 (decision 0028 §9): `onTimeline` also runs in Edit while the timeline Preview is on
   * (those instances get no `start` / `update`). Default false: Edit runs no user code.
   */
  previewInEdit?: boolean;
  /**
   * CA3 (decision 0037 §6): the functions timeline event tracks call by name (a marker's `event`):
   * every enabled component of the bound entity whose definition has that name, in list order.
   */
  events?: { readonly [name: string]: ComponentEvent<P, S> };
};

/** S defaults to any state, so definitions with different state stay assignable. */
export type ComponentDefinition<
  P extends PropsSchema = PropsSchema,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
  S extends object = any,
> = Readonly<Omit<ComponentSpec<P, S>, 'props'> & { kind: 'component'; props: P }>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any definition, whatever its props
export type AnyComponentDefinition = ComponentDefinition<any>;

/** CA3: `events` is an object of named functions (the names the editor offers for markers). */
function eventsProblem(events: unknown): string | null {
  if (events === undefined) return null;
  if (!isPlainObject(events)) return 'events must be an object';
  for (const [name, fn] of Object.entries(events)) {
    if (name.length === 0) return 'an event name must be a non-empty string';
    if (typeof fn !== 'function') return `events.${name} must be a function`;
  }
  return null;
}

export function defineComponent<const P extends PropsSchema = NoProps, S extends object = NoState>(
  spec: ComponentSpec<P, S>,
): ComponentDefinition<P, S> {
  if (!isId(spec.id)) throw new Error('defineComponent: id must be a non-empty string');
  if (spec.previewInEdit !== undefined && typeof spec.previewInEdit !== 'boolean')
    throw new Error(`defineComponent ${spec.id}: previewInEdit must be a boolean`);
  if (spec.state !== undefined && typeof spec.state !== 'function')
    throw new Error(
      `defineComponent ${spec.id}: state must be a function that returns the state: state: () => ({ ... })`,
    );
  const events = eventsProblem(spec.events);
  if (events) throw new Error(`defineComponent ${spec.id}: ${events}`);
  const props = (spec.props ?? {}) as P;
  for (const [key, p] of Object.entries(props)) {
    const problem = defaultProblem(p);
    if (problem) throw new Error(`defineComponent ${spec.id}: ${key} ${problem}`);
  }
  return Object.freeze({ ...spec, kind: 'component' as const, props });
}

export function isComponentDefinition(v: unknown): v is AnyComponentDefinition {
  return (
    isPlainObject(v) && v['kind'] === 'component' && isId(v['id']) && isPlainObject(v['props'])
  );
}

/** A hand-built schema (not from `prop.*`) may carry a default the builder would refuse. */
function defaultProblem(p: PropSchema): string | null {
  if (p.kind === 'ref') return p.default === null ? null : 'default must be null';
  return valueProblem(p, p.default);
}

function valueProblem(p: PropSchema, v: unknown): string | null {
  switch (p.kind) {
    case 'number':
      if (!isAnimatableNumber(v)) return 'must be a finite number or a param ref';
      return typeof v === 'number' && !numberInRange(p, v)
        ? `must be within [${p.min ?? '-inf'}, ${p.max ?? 'inf'}]`
        : null;
    case 'boolean':
      return typeof v === 'boolean' ? null : 'must be a boolean';
    case 'string':
      return typeof v === 'string' ? null : 'must be a string';
    case 'color':
    case 'vec3':
      return finiteTuple(v, 3) ? null : 'must be 3 finite numbers';
    case 'enum':
      return typeof v === 'string' && p.options.includes(v)
        ? null
        : `must be one of ${p.options.join(', ')}`;
    case 'ref':
      return v === null || isId(v) ? null : 'must be an entity id or null';
  }
}

// --- helpers -----------------------------------------------------------------------------------

/**
 * SA05c: the value stored for a script's write of prop `key` (`p`; undefined = not in the schema)
 * of a `type` component: a copy, or throws (`overrideWriteError`). A ref prop takes an entity view
 * or a component (stored as its entity id), an id or null.
 */
export function propWriteValue(
  type: string,
  key: string,
  p: PropSchema | undefined,
  v: unknown,
): unknown {
  if (!p) throw overrideWriteError(`${type} has no prop ${key}`);
  let stored = v;
  if (p.kind === 'ref' && typeof v === 'object' && v !== null) {
    const o = v as { id?: unknown; entity?: { id?: unknown } | null };
    stored = typeof o.entity === 'object' && o.entity !== null ? o.entity.id : o.id;
  }
  const problem = valueProblem(p, stored);
  if (problem) throw overrideWriteError(`${type}.${key} ${problem}`);
  if (Array.isArray(stored)) return stored.slice();
  return isPlainObject(stored) ? { ...stored } : stored;
}

/** The data of a new component of this type (fresh copies). */
export function defaultProps<P extends PropsSchema>(def: ComponentDefinition<P>): PropsData<P> {
  const out: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(def.props)) {
    out[key] = Array.isArray(p.default) ? [...(p.default as Vec3)] : p.default;
  }
  return out as PropsData<P>;
}

/** What the inspector needs to draw one prop row. */
export type PropMeta = {
  key: string;
  kind: PropSchema['kind'];
  label: string;
  hint?: string;
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  /** Ref props: what the picker offers (entities, or entities having that component type). */
  target?: { kind: 'entity' } | { kind: 'component'; type: string };
};

/** The props in declaration order, for the inspector. */
export function propsMeta(def: AnyComponentDefinition): PropMeta[] {
  return Object.entries(def.props as PropsSchema).map(([key, p]) => {
    const m: PropMeta = { key, kind: p.kind, label: p.label ?? key, default: p.default };
    if (p.hint !== undefined) m.hint = p.hint;
    if (p.kind === 'number') {
      if (p.min !== undefined) m.min = p.min;
      if (p.max !== undefined) m.max = p.max;
      if (p.step !== undefined) m.step = p.step;
    }
    if (p.kind === 'enum') m.options = p.options;
    if (p.kind === 'ref')
      m.target =
        p.target.kind === 'entity' ? { kind: 'entity' } : { kind: 'component', type: p.target.id };
    return m;
  });
}

/** Why stored `data` does not fit the schema (`<key> must be ...`), or null. Absent keys are fine. */
export function propsProblem(def: AnyComponentDefinition, data: JsonObject): string | null {
  for (const [key, p] of Object.entries(def.props as PropsSchema)) {
    if (!(key in data)) continue;
    const problem = valueProblem(p, data[key]);
    if (problem) return `${key} ${problem}`;
  }
  return null;
}

/** The scene registry entry for a defined component (inspector, validation, Add Component). */
export function toComponentTypeDef(
  def: AnyComponentDefinition,
  o: { owner: string; label?: string; icon?: string; addable?: boolean },
): ComponentTypeDef {
  const t: ComponentTypeDef = {
    id: def.id,
    label: o.label ?? def.id,
    owner: o.owner,
    addable: o.addable ?? true,
    defaultData: () => defaultProps(def) as JsonObject,
    validate: (data) => propsProblem(def, data),
  };
  if (o.icon !== undefined) t.icon = o.icon;
  t.props = propsMeta(def);
  return t;
}

/**
 * SB03: the props schema back from its inspector metadata (`propsMeta`; what the output window
 * sends the editor in `scripts.state`). A ref prop's target is only named (validation does not
 * look at it): `Entity`, or a stand-in definition carrying the component type id.
 */
export function propSchemaOfMeta(m: PropMeta): PropSchema {
  const base: PropMetaBase = {
    ...(m.label !== m.key ? { label: m.label } : {}),
    ...(m.hint !== undefined ? { hint: m.hint } : {}),
  };
  switch (m.kind) {
    case 'number': {
      const p: NumberProp = { ...base, kind: 'number', default: m.default as number };
      if (m.min !== undefined) p.min = m.min;
      if (m.max !== undefined) p.max = m.max;
      if (m.step !== undefined) p.step = m.step;
      return p;
    }
    case 'boolean':
      return { ...base, kind: 'boolean', default: m.default as boolean };
    case 'string':
      return { ...base, kind: 'string', default: m.default as string };
    case 'color':
    case 'vec3':
      return { ...base, kind: m.kind, default: m.default as Vec3 };
    case 'enum':
      return {
        ...base,
        kind: 'enum',
        options: [...(m.options ?? [])],
        default: m.default as string,
      };
    case 'ref': {
      const target: RefTarget =
        m.target?.kind === 'component'
          ? ({ kind: 'component', id: m.target.type, props: {} } as AnyComponentDefinition)
          : { kind: 'entity' };
      return { ...base, kind: 'ref', target, default: null };
    }
  }
}

/** SB03b: why `v` does not fit prop `m` (`must be ...`), or null; the schema is rebuilt from `m`. */
export function propMetaProblem(m: PropMeta, v: unknown): string | null {
  return valueProblem(propSchemaOfMeta(m), v);
}

/** A fresh copy of a default (tuples are copied). */
const copyDefault = (v: unknown): unknown => (Array.isArray(v) ? [...(v as unknown[])] : v);

/**
 * SB03: the scene registry entry of a component type known only by its props metadata (the
 * editor window: the project's script components from `scripts.state`). Same defaults and data
 * checks as `toComponentTypeDef` of the definition itself.
 */
export function componentTypeDefOfMeta(
  id: string,
  props: readonly PropMeta[],
  o: { owner: string; label?: string; icon?: string; addable?: boolean },
): ComponentTypeDef {
  const schema = Object.fromEntries(props.map((m) => [m.key, propSchemaOfMeta(m)]));
  const meta = props.map((m) => ({ ...m }));
  const t: ComponentTypeDef = {
    id,
    label: o.label ?? id,
    owner: o.owner,
    addable: o.addable ?? true,
    defaultData: () => Object.fromEntries(meta.map((m) => [m.key, copyDefault(m.default)])),
    validate: (data) => {
      for (const [key, p] of Object.entries(schema)) {
        if (!(key in data)) continue;
        const problem = valueProblem(p, data[key]);
        if (problem) return `${key} ${problem}`;
      }
      return null;
    },
    props: meta,
  };
  if (o.icon !== undefined) t.icon = o.icon;
  return t;
}
