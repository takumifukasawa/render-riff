/**
 * Behaviours (output side, never serialized): keyed by an actor type or a component type id (one
 * id space, registry.ts). A behaviour registered for an actor type runs for every actor of that
 * type with its `actor.data`; one registered for a component runs with that component's data.
 */
import { findComponent } from './components';
import type { Entity, JsonObject, Scene } from './types';

type ComponentType = string;
type ComponentMap = Record<string, JsonObject>;

/** Passed to every behaviour call. `services` is the host's injection point (params, audio, ...). */
export interface BehaviourContext<S = unknown> {
  scene: Scene;
  services: S;
}

export interface Behaviour<K extends ComponentType = ComponentType, S = unknown> {
  /** Once, before the first fixedUpdate / update that sees the entity. */
  start?(ctx: BehaviourContext<S>, entity: Entity, component: ComponentMap[K]): void;
  /** Per fixed simulation step (depends on dt only). */
  fixedUpdate?(
    ctx: BehaviourContext<S>,
    entity: Entity,
    component: ComponentMap[K],
    dt: number,
  ): void;
  /** Per rendered frame. */
  update?(
    ctx: BehaviourContext<S>,
    entity: Entity,
    component: ComponentMap[K],
    time: number,
    deltaTime: number,
  ): void;
}

/** Component type -> behaviour. Lives on the output side; never serialized. */
export type BehaviourRegistry<S = unknown> = {
  readonly map: Map<ComponentType, Behaviour<ComponentType, S>>;
};

export function createBehaviourRegistry<S = unknown>(): BehaviourRegistry<S> {
  return { map: new Map() };
}

export function registerBehaviour<S, K extends ComponentType>(
  r: BehaviourRegistry<S>,
  type: K,
  behaviour: Behaviour<K, S>,
): void {
  r.map.set(type, behaviour as unknown as Behaviour<ComponentType, S>);
}

export function unregisterBehaviour<S>(r: BehaviourRegistry<S>, type: ComponentType): void {
  r.map.delete(type);
}

export function getBehaviour<S>(
  r: BehaviourRegistry<S>,
  type: ComponentType,
): Behaviour<ComponentType, S> | undefined {
  return r.map.get(type);
}

/** Calls start once per (entity, component type), fixedUpdate per fixed step, update per frame. */
export type BehaviourRunner<S = unknown> = {
  readonly registry: BehaviourRegistry<S>;
  scene: Scene;
  readonly services: S;
  readonly started: Set<string>;
};

export function createBehaviourRunner<S = unknown>(
  registry: BehaviourRegistry<S>,
  scene: Scene,
  services: S,
): BehaviourRunner<S> {
  return { registry, scene, services, started: new Set() };
}

/** Swap the scene (live edit). Entities that disappear are forgotten so a re-added id starts again. */
export function setBehaviourScene<S>(r: BehaviourRunner<S>, scene: Scene): void {
  r.scene = scene;
  const live = new Set<string>();
  for (const e of scene.entities) for (const t of behaviourKeys(e)) live.add(`${e.id}\0${t}`);
  for (const k of r.started) if (!live.has(k)) r.started.delete(k);
}

export function fixedUpdateBehaviours<S>(r: BehaviourRunner<S>, dt: number): void {
  eachBehaviour(r, (b, ctx, e, c) => b.fixedUpdate?.(ctx, e, c, dt));
}

export function updateBehaviours<S>(r: BehaviourRunner<S>, time: number, deltaTime: number): void {
  eachBehaviour(r, (b, ctx, e, c) => b.update?.(ctx, e, c, time, deltaTime));
}

function eachBehaviour<S>(
  r: BehaviourRunner<S>,
  call: (
    b: Behaviour<ComponentType, S>,
    ctx: BehaviourContext<S>,
    e: Entity,
    c: ComponentMap[ComponentType],
  ) => void,
): void {
  const ctx: BehaviourContext<S> = { scene: r.scene, services: r.services };
  for (const e of r.scene.entities) {
    for (const type of behaviourKeys(e)) {
      const b = getBehaviour(r.registry, type);
      if (!b) continue;
      const c = (type === e.actor.type ? e.actor.data : findComponent(e, type)?.data)!;
      const key = `${e.id}\0${type}`;
      if (!r.started.has(key)) {
        r.started.add(key);
        b.start?.(ctx, e, c);
      }
      call(b, ctx, e, c);
    }
  }
}

/**
 * The actor type, then the component types (the ids a behaviour may be registered for). SA01: an
 * entity with several components of one type runs that type's behaviour once, with the first.
 */
function behaviourKeys(e: Entity): string[] {
  const out = [e.actor.type];
  for (const c of e.components) if (!out.includes(c.type)) out.push(c.type);
  return out;
}
