import type { ComponentMap, ComponentType, Entity, Scene } from './types';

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
export class BehaviourRegistry<S = unknown> {
  private readonly map = new Map<ComponentType, Behaviour<ComponentType, S>>();

  register<K extends ComponentType>(type: K, behaviour: Behaviour<K, S>): void {
    this.map.set(type, behaviour as unknown as Behaviour<ComponentType, S>);
  }
  unregister(type: ComponentType): void {
    this.map.delete(type);
  }
  get(type: ComponentType): Behaviour<ComponentType, S> | undefined {
    return this.map.get(type);
  }
}

/** Calls start once per (entity, component type), fixedUpdate per fixed step, update per frame. */
export class BehaviourRunner<S = unknown> {
  private readonly started = new Set<string>();

  constructor(
    private readonly registry: BehaviourRegistry<S>,
    private scene: Scene,
    private readonly services: S,
  ) {}

  /** Swap the scene (live edit). Entities that disappear are forgotten so a re-added id starts again. */
  setScene(scene: Scene): void {
    this.scene = scene;
    const live = new Set<string>();
    for (const e of scene.entities)
      for (const t of Object.keys(e.components)) live.add(`${e.id}\0${t}`);
    for (const k of this.started) if (!live.has(k)) this.started.delete(k);
  }

  fixedUpdate(dt: number): void {
    this.each((b, ctx, e, c) => b.fixedUpdate?.(ctx, e, c, dt));
  }

  update(time: number, deltaTime: number): void {
    this.each((b, ctx, e, c) => b.update?.(ctx, e, c, time, deltaTime));
  }

  private each(
    call: (
      b: Behaviour<ComponentType, S>,
      ctx: BehaviourContext<S>,
      e: Entity,
      c: ComponentMap[ComponentType],
    ) => void,
  ): void {
    const ctx: BehaviourContext<S> = { scene: this.scene, services: this.services };
    for (const e of this.scene.entities) {
      for (const type of Object.keys(e.components) as ComponentType[]) {
        const b = this.registry.get(type);
        if (!b) continue;
        const c = e.components[type] as ComponentMap[ComponentType];
        const key = `${e.id}\0${type}`;
        if (!this.started.has(key)) {
          this.started.add(key);
          b.start?.(ctx, e, c);
        }
        call(b, ctx, e, c);
      }
    }
  }
}
