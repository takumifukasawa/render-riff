/**
 * TL06 (decision 0028 §5, §7): the TIMELINE LAYER, the top of the one composition order of entity
 * fields: (1) authored scene, (2) Play-time editor edits, (3) script patch (`override.ts`),
 * (4) timeline layer -> rendering and `ctx.scene`.
 *
 * - The layer is its own write port: the timeline never writes the script patch, and a script
 *   write never goes to the layer. A higher layer hides the lower value; lower writes are kept and
 *   show again where the timeline writes nothing (outside clips, `none` ranges, after Stop).
 * - Per field the layer keeps what the timeline wrote this frame per CHANNEL (`written`, the
 *   number / non-number value, the clip ease weight). Composition is done against the value below
 *   in the same frame: a channel the timeline does not write takes the value of layers 1-3; a
 *   number channel composes `below + (v − below)·w`; a non-number channel replaces (the evaluator
 *   only writes it while `w > 0`).
 * - Activation (0028 §7): an entity the layer has an activation for gets `enabled` = that value on
 *   EVERY component (primary and script; the script runner reads it for `onEnable` / `onDisable`).
 * - Held fields: a field is held while the layer writes any of its channels (activation: every
 *   component's `components.<id>.data.enabled`). A script write to a held field still goes to the
 *   script patch (hidden while held) and warns once per component type (`timelineHeldWarning`).
 * - The layer reads a timeline output through minimal STRUCTURAL types (`TimelineLayerSource` /
 *   `TimelineLayerOutput`): packages/timeline depends on this package, not the reverse; its
 *   `BoundTimeline` / `TimelineOutput` fit them as they are.
 * - `bindTimelineLayer` (allocates: at bind time) -> `applyTimelineOutput` every frame (reads only
 *   the changed lists, copies into preallocated arrays: no allocation in the steady state) ->
 *   `clearTimelineLayer` (Stop, wrap `stop`, director gone). Param slots (`target: 'param'`) are
 *   not entity fields: they go through the param write port (A2) and are skipped here.
 *
 * Plain data + functions.
 */
import { isAnimatableNumber, isPlainObject } from './checks';
import { drivenDataValue, unstoredDataValue } from './mesh-material';
import { sceneRegistry, type SceneRegistry } from './registry';
import type { ComponentItem, Entity, JsonObject, Scene, Transform, Vec3 } from './types';

/** A field slot of a bound timeline (structural: `@render-riff/timeline`'s `TimelineFieldSlot`). */
export type TimelineLayerSlot = {
  readonly target: 'entity' | 'param';
  readonly entity: string;
  /** Override field string (`transform.t`, `components.<id>.data.<key>...`). */
  readonly field: string;
  /** The field's scene path. */
  readonly path: readonly string[];
  /** Channel-addressed (an array value); false = one scalar in channel 0. */
  readonly tuple: boolean;
  readonly size: number;
};

/** What the layer binds to (structural: `BoundTimeline`). */
export type TimelineLayerSource = {
  readonly fields: readonly TimelineLayerSlot[];
  readonly activations: readonly { readonly entity: string }[];
};

/** One field's values of a frame (structural: `TimelineFieldOutput`). */
export type TimelineLayerFieldValues = {
  readonly numbers: ArrayLike<number>;
  readonly weights: ArrayLike<number>;
  readonly written: ArrayLike<number>;
  readonly values: readonly (string | boolean | null)[];
};

/** One frame's output (structural: `TimelineOutput`). */
export type TimelineLayerOutput = {
  readonly fields: readonly TimelineLayerFieldValues[];
  readonly activations: readonly { readonly enabled: boolean }[];
  readonly changedFields: ArrayLike<number>;
  readonly changedFieldCount: number;
  readonly changedActivations: ArrayLike<number>;
  readonly changedActivationCount: number;
};

/** One entity field the layer may write (preallocated at bind). */
export type TimelineLayerField = {
  readonly entity: string;
  readonly field: string;
  /** `<entity>\0<field>`. */
  readonly key: string;
  /** 't' | 'r' | 's' for a transform field, else null. */
  readonly transform: 't' | 'r' | 's' | null;
  /** The data keys under `components.<component>.data` (component fields). */
  readonly component: string | null;
  readonly keys: readonly string[];
  readonly tuple: boolean;
  readonly size: number;
  readonly written: Uint8Array;
  readonly numbers: Float64Array;
  readonly weights: Float64Array;
  readonly values: (string | boolean | null)[];
  /** Some channel is written (the field is held). */
  held: boolean;
};

export type TimelineLayer = {
  /** Same index as the source's `fields`; null for param slots / fields the layer cannot write. */
  slots: (TimelineLayerField | null)[];
  /** Entity id -> its fields (composition order: source order, a later slot on top). */
  byEntity: Map<string, TimelineLayerField[]>;
  /** Same index as the source's `activations`: the entity id. */
  activationEntities: string[];
  /** Entity id -> `enabled` the layer gives every component (absent = no activation now). */
  activations: Map<string, boolean>;
  /** `<entity>\0<field>` of the fields held now (activation `enabled` fields are not listed). */
  held: Set<string>;
  /** Bumped on every change of what the layer shows (renderers / views compare it). */
  revision: number;
  /** Bumped when an entity's activation changes (TL20: the runner re-syncs script lifecycles). */
  activationRevision: number;
};

const TRANSFORM_FIELDS: Readonly<Record<string, 't' | 'r' | 's'>> = {
  'transform.t': 't',
  'transform.r': 'r',
  'transform.s': 's',
};

const fieldKey = (id: string, field: string): string => `${id}\u0000${field}`;

export function createTimelineLayer(): TimelineLayer {
  return {
    slots: [],
    byEntity: new Map(),
    activationEntities: [],
    activations: new Map(),
    held: new Set(),
    revision: 0,
    activationRevision: 0,
  };
}

/**
 * Binds the layer to a bound timeline (at bind time: allocates the per-field buffers). What the
 * layer showed is dropped (the next `applyTimelineOutput` fills it from a fresh output).
 */
export function bindTimelineLayer(layer: TimelineLayer, source: TimelineLayerSource): void {
  layer.slots = source.fields.map((s) => layerField(s));
  layer.byEntity = new Map();
  for (const f of layer.slots) {
    if (!f) continue;
    let list = layer.byEntity.get(f.entity);
    if (!list) layer.byEntity.set(f.entity, (list = []));
    list.push(f);
  }
  layer.activationEntities = source.activations.map((a) => a.entity);
  const had = layer.held.size > 0 || layer.activations.size > 0;
  if (layer.activations.size > 0) layer.activationRevision++;
  layer.held.clear();
  layer.activations.clear();
  if (had) layer.revision++;
}

function layerField(s: TimelineLayerSlot): TimelineLayerField | null {
  if (s.target !== 'entity' || s.size < 1) return null;
  const transform = TRANSFORM_FIELDS[s.field] ?? null;
  let component: string | null = null;
  let keys: string[] = [];
  if (!transform) {
    const p = s.path;
    if (p.length < 4 || p[0] !== 'components' || p[2] !== 'data') return null;
    component = p[1]!;
    keys = p.slice(3);
  }
  return {
    entity: s.entity,
    field: s.field,
    key: fieldKey(s.entity, s.field),
    transform,
    component,
    keys,
    tuple: transform !== null || s.tuple,
    size: transform !== null ? 3 : s.size,
    written: new Uint8Array(s.size),
    numbers: new Float64Array(s.size),
    weights: new Float64Array(s.size),
    values: new Array<string | boolean | null>(s.size).fill(null),
    held: false,
  };
}

/**
 * One frame's timeline output into the layer (only the changed fields / activations are read).
 * Returns true when what the layer shows changed (its revision was bumped). No allocation.
 */
export function applyTimelineOutput(layer: TimelineLayer, out: TimelineLayerOutput): boolean {
  let changed = false;
  for (let i = 0; i < out.changedFieldCount; i++) {
    const idx = out.changedFields[i]!;
    const f = layer.slots[idx];
    const src = out.fields[idx];
    if (!f || !src) continue;
    let any = false;
    const n = f.written.length;
    for (let c = 0; c < n; c++) {
      const w = src.written[c] ? 1 : 0;
      f.written[c] = w;
      f.numbers[c] = src.numbers[c]!;
      f.weights[c] = src.weights[c]!;
      f.values[c] = src.values[c] ?? null;
      if (w) any = true;
    }
    if (any !== f.held) {
      f.held = any;
      if (any) layer.held.add(f.key);
      else layer.held.delete(f.key);
    }
    changed = true;
  }
  for (let i = 0; i < out.changedActivationCount; i++) {
    const idx = out.changedActivations[i]!;
    const id = layer.activationEntities[idx];
    const a = out.activations[idx];
    if (id === undefined || !a) continue;
    if (layer.activations.get(id) === a.enabled) continue;
    layer.activations.set(id, a.enabled);
    layer.activationRevision++;
    changed = true;
  }
  if (changed) layer.revision++;
  return changed;
}

/** Stop / wrap `stop` / the director gone: the layer shows nothing (the binding stays). */
export function clearTimelineLayer(layer: TimelineLayer): void {
  const had = layer.held.size > 0 || layer.activations.size > 0;
  if (layer.activations.size > 0) layer.activationRevision++;
  for (const f of layer.slots) {
    if (!f) continue;
    f.written.fill(0);
    f.held = false;
  }
  layer.held.clear();
  layer.activations.clear();
  if (had) layer.revision++;
}

/** The `enabled` the layer gives every component of entity `id` now, or undefined (none). */
export function timelineActivation(layer: TimelineLayer, id: string): boolean | undefined {
  return layer.activations.get(id);
}

/**
 * Field `field` of entity `id` is held by the layer now (any channel written; activation: the
 * `components.<id>.data.enabled` of every component).
 */
export function timelineHolds(layer: TimelineLayer, id: string, field: string): boolean {
  if (layer.held.has(fieldKey(id, field))) return true;
  return layer.activations.has(id) && isEnabledField(field);
}

const isEnabledField = (field: string): boolean =>
  field.startsWith('components.') &&
  field.endsWith('.data.enabled') &&
  field.split('.').length === 4;

/**
 * The fields the layer drives now, per entity (for the editor: "Driven by timeline", read-only;
 * TL11). Entities by id, fields sorted; an activation lists `components.<id>.data.enabled` of
 * every component of the entity in `scene`.
 */
export function timelineDrivenFields(
  layer: TimelineLayer,
  scene: Scene | null,
): { id: string; fields: string[] }[] {
  const by = new Map<string, Set<string>>();
  addDrivenFields(by, layer, scene);
  return sortedDriven(by);
}

function addDrivenFields(
  by: Map<string, Set<string>>,
  layer: TimelineLayer,
  scene: Scene | null,
): void {
  const add = (id: string, field: string) => {
    let s = by.get(id);
    if (!s) by.set(id, (s = new Set()));
    s.add(field);
  };
  for (const k of layer.held) {
    const sep = k.indexOf('\u0000');
    add(k.slice(0, sep), k.slice(sep + 1));
  }
  if (layer.activations.size > 0 && scene) {
    for (const e of scene.entities) {
      if (!layer.activations.has(e.id)) continue;
      for (const c of e.components) add(e.id, `components.${c.id}.data.enabled`);
    }
  }
}

const sortedDriven = (by: Map<string, Set<string>>): { id: string; fields: string[] }[] =>
  [...by.keys()].sort().map((id) => ({ id, fields: [...by.get(id)!].sort() }));

/**
 * The warning for a script write to a held field (0028 §5); `who` names the writer (a component
 * type or a module's system).
 */
export function timelineHeldWarning(who: string, id: string, field: string): string {
  return `${who} writes ${field} of ${id}, which the timeline drives: the timeline overrides it; put the script on a child entity to add to it`;
}

// ---- composition -------------------------------------------------------------------------------

/** What a composition asks the registry: the materials of the meshes (their unstored values). */
type Materials = Pick<SceneRegistry, 'materials'>;

/** `below` (layers 1-3 of this frame) with the layer on top (`below` itself when nothing applies). */
export function effectiveTimeline(
  below: Scene,
  layer: TimelineLayer | null,
  registry: Materials = sceneRegistry,
): Scene {
  if (!layer || (layer.held.size === 0 && layer.activations.size === 0)) return below;
  let out: Entity[] | null = null;
  for (let i = 0; i < below.entities.length; i++) {
    const e = below.entities[i]!;
    const next = timelineEntity(e, layer, registry);
    if (next === e) continue;
    out ??= below.entities.slice();
    out[i] = next;
  }
  return out ? { ...below, entities: out } : below;
}

/** One entity with the layer on top (`e` itself when the layer has nothing for it). */
export function timelineEntity(
  e: Entity,
  layer: TimelineLayer,
  registry: Materials = sceneRegistry,
): Entity {
  const fields = layer.byEntity.get(e.id);
  const active = layer.activations.get(e.id);
  let heldAny = false;
  if (fields) for (const f of fields) if (f.held) heldAny = true;
  if (!heldAny && active === undefined) return e;
  let transform: Transform = e.transform;
  let comps: ComponentItem[] = e.components;
  if (active !== undefined)
    comps = comps.map((c) =>
      c.data['enabled'] === active ? c : withData(c, { ...c.data, enabled: active }),
    );
  if (fields) {
    for (const f of fields) {
      if (!f.held) continue;
      if (f.transform) {
        if (transform === e.transform) transform = { ...e.transform };
        transform[f.transform] = composeTuple(f, transform[f.transform]) as Vec3;
        continue;
      }
      const ci = comps.findIndex((c) => c.id === f.component);
      if (ci < 0) continue;
      const c = comps[ci]!;
      // M1c: a mesh value the entity does not store is the material's, not 0
      const belowValue = readAt(c.data, f.keys) ?? unstoredDataValue(c, f.keys, registry);
      const composed = f.tuple ? composeTuple(f, belowValue) : composeScalar(f, belowValue);
      if (composed === undefined) continue;
      const v = drivenDataValue(c, f.keys, composed, registry);
      if (comps === e.components) comps = comps.slice();
      comps[ci] = withData(c, setAt(c.data, f.keys, 0, v));
    }
  }
  if (transform === e.transform && comps === e.components) return e;
  return { ...e, transform, components: comps };
}

const withData = (c: ComponentItem, data: JsonObject): ComponentItem => ({ ...c, data });

function readAt(data: JsonObject, keys: readonly string[]): unknown {
  let cur: unknown = data;
  for (const k of keys) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** A copy of `data` with `value` at `keys[from..]` (groups copied along the path). */
function setAt(
  data: JsonObject,
  keys: readonly string[],
  from: number,
  value: unknown,
): JsonObject {
  const k = keys[from]!;
  if (from === keys.length - 1) return { ...data, [k]: value };
  const next = Object.prototype.hasOwnProperty.call(data, k) ? data[k] : undefined;
  return {
    ...data,
    [k]: setAt(isPlainObject(next) ? (next as JsonObject) : {}, keys, from + 1, value),
  };
}

/** A number below (a `{param}` binding has no number here: the timeline value is used as is). */
const numberOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function blend(f: TimelineLayerField, c: number, below: number | null): number {
  const v = f.numbers[c]!;
  const w = f.weights[c]!;
  if (below === null || w >= 1) return v;
  return below + (v - below) * w;
}

/** Each written channel composed over the tuple below; the rest from below. */
function composeTuple(f: TimelineLayerField, below: unknown): unknown[] {
  const b = Array.isArray(below) ? (below as unknown[]) : [];
  const n = Math.max(b.length, f.size);
  const out: unknown[] = new Array<unknown>(n);
  for (let c = 0; c < n; c++) {
    const bv = b[c] as unknown;
    if (c >= f.size || !f.written[c]) {
      out[c] = bv ?? 0;
      continue;
    }
    const nv = f.values[c];
    out[c] = nv !== null && nv !== undefined ? nv : blend(f, c, numberOf(bv));
  }
  return out;
}

function composeScalar(f: TimelineLayerField, below: unknown): unknown | undefined {
  if (!f.written[0]) return undefined;
  const nv = f.values[0];
  if (nv !== null && nv !== undefined) return nv;
  return blend(f, 0, isAnimatableNumber(below) ? numberOf(below) : null);
}

// ---- several directors (TL17) -------------------------------------------------------------------

/**
 * TL17 (0028 §5): the timeline layers of every enabled director, stacked in scene order (a later
 * layer on top: it composes over the earlier ones, so it wins a field both write). The runner
 * holds one stack; a new stack has one default layer (a lone timeline layer, as TL06).
 */
export type TimelineStack = {
  /** Bottom to top. */
  layers: readonly TimelineLayer[];
  /** Added to the layers' revisions so the stack revision only grows when layers come and go. */
  base: number;
  /** Same for the activation revisions (TL20). */
  activationBase: number;
};

export function createTimelineStack(): TimelineStack {
  return { layers: [createTimelineLayer()], base: 0, activationBase: 0 };
}

/**
 * The stack's revision: bumped by every change of what any layer shows, by `setTimelineStackLayers`
 * and (M2b-3) by a change of the materials, whose values the layers compose over.
 */
export function timelineStackRevision(
  stack: TimelineStack,
  registry: Materials = sceneRegistry,
): number {
  return layersRevision(stack) + (registry.materials?.revision() ?? 0);
}

function layersRevision(stack: TimelineStack): number {
  let r = stack.base;
  for (const l of stack.layers) r += l.revision;
  return r;
}

/** Bumped whenever any entity's activation changes or layers come and go (TL20). No allocation. */
export function timelineStackActivationRevision(stack: TimelineStack): number {
  let r = stack.activationBase;
  for (const l of stack.layers) r += l.activationRevision;
  return r;
}

/** The layers (bottom to top) the stack shows; a no-op when they are the same. Allocates (bind time). */
export function setTimelineStackLayers(
  stack: TimelineStack,
  layers: readonly TimelineLayer[],
): void {
  if (layers.length === stack.layers.length && layers.every((l, i) => l === stack.layers[i]))
    return;
  const before = layersRevision(stack);
  const beforeActivation = timelineStackActivationRevision(stack);
  stack.layers = layers.slice();
  let sum = 0;
  let activationSum = 0;
  for (const l of stack.layers) {
    sum += l.revision;
    activationSum += l.activationRevision;
  }
  stack.base = before + 1 - sum;
  stack.activationBase = beforeActivation + 1 - activationSum;
}

/** Stop / Restart: every layer shows nothing (the bindings stay). */
export function clearTimelineStack(stack: TimelineStack): void {
  for (const l of stack.layers) clearTimelineLayer(l);
}

const layerEmpty = (l: TimelineLayer): boolean => l.held.size === 0 && l.activations.size === 0;

/** Some layer shows something now. */
export function timelineStackActive(stack: TimelineStack): boolean {
  for (const l of stack.layers) if (!layerEmpty(l)) return true;
  return false;
}

/** `below` with every layer on top, in order (`below` itself when nothing applies). */
export function effectiveTimelineStack(below: Scene, stack: TimelineStack): Scene {
  if (stack.layers.length === 1) return effectiveTimeline(below, stack.layers[0]!);
  if (!timelineStackActive(stack)) return below;
  let out: Entity[] | null = null;
  for (let i = 0; i < below.entities.length; i++) {
    const e = below.entities[i]!;
    const next = timelineStackEntity(e, stack);
    if (next === e) continue;
    out ??= below.entities.slice();
    out[i] = next;
  }
  return out ? { ...below, entities: out } : below;
}

/** One entity with every layer on top, in order (`e` itself when none has anything for it). */
export function timelineStackEntity(e: Entity, stack: TimelineStack): Entity {
  let cur = e;
  for (const l of stack.layers) if (!layerEmpty(l)) cur = timelineEntity(cur, l);
  return cur;
}

/** Some layer holds field `field` of entity `id` now (see `timelineHolds`). */
export function timelineStackHolds(stack: TimelineStack, id: string, field: string): boolean {
  for (const l of stack.layers) if (timelineHolds(l, id, field)) return true;
  return false;
}

/** Some layer is bound to a field of entity `id` or gives it an activation now. */
export function timelineStackDrives(stack: TimelineStack, id: string): boolean {
  for (const l of stack.layers) if (l.byEntity.has(id) || l.activations.has(id)) return true;
  return false;
}

/** TL20b: some layer is bound to an activation track of entity `id` (whether or not it shows a value now). */
export function timelineStackHasActivationTrack(stack: TimelineStack, id: string): boolean {
  for (const l of stack.layers) if (l.activationEntities.includes(id)) return true;
  return false;
}

/** The `enabled` the stack gives every component of entity `id` (the topmost activation), or undefined. */
export function timelineStackActivation(stack: TimelineStack, id: string): boolean | undefined {
  for (let i = stack.layers.length - 1; i >= 0; i--) {
    const a = stack.layers[i]!.activations.get(id);
    if (a !== undefined) return a;
  }
  return undefined;
}

/** The union of the fields every layer drives now (see `timelineDrivenFields`). */
export function timelineStackDrivenFields(
  stack: TimelineStack,
  scene: Scene | null,
): { id: string; fields: string[] }[] {
  const by = new Map<string, Set<string>>();
  for (const l of stack.layers) addDrivenFields(by, l, scene);
  return sortedDriven(by);
}
