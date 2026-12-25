/**
 * SA03 (decision 0022 B): the script runner driven by fake host frames. Play only; lifecycle
 * stages; systems with `order`; the frame order; clocks; seeded random reset by Restart; an
 * exception disables only that instance.
 */
import { describe, expect, it } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  defineComponent,
  defineModule,
  Entity,
  execScriptRunner,
  holdProjectScriptRunner,
  registerModules,
  coreModule,
  prop,
  registerModule,
  restartScriptRunner,
  seekScriptRunner,
  setModuleEnabled,
  setTimelineEvaluatorScriptRunner,
  setPreviewScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  effectiveScriptRunner,
  overrideFields,
  type ComponentSelf,
  type Entity as SceneEntity,
  type ModuleRegistry,
  type RunnerFrame,
  type Scene,
  type ScriptContext,
  type ScriptErrorReport,
  type ScriptTimeline,
  type SystemDef,
  type TimelineEvaluator,
} from './index';
import {
  registerTestComponentTypes,
  roleDataOf,
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from './test-builders';

// a non-script component type whose data a script writes (a Missing type's data is never written)
registerTestComponentTypes('nested');

const ent = (id: string, components: SceneEntity['components'] = []): SceneEntity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components,
  });
const scene = (...entities: SceneEntity[]): Scene => ({ version: 8, entities });
const frame = (o: Partial<RunnerFrame> = {}): RunnerFrame => ({
  time: 0,
  dt: 1 / 60,
  steps: 1,
  fixedDt: 1 / 120,
  ...o,
});

/** A component that logs every hook call as `<hook>:<entity>/<id>`. */
function setup(extra: { systems?: SystemDef[]; throwIn?: string } = {}) {
  const log: string[] = [];
  const rec =
    (hook: string) =>
    (self: ComponentSelf): void => {
      log.push(`${hook}:${self.entity.id}/${self.id}`);
      if (extra.throwIn === hook && self.entity.id === 'bad') throw new Error(`boom in ${hook}`);
    };
  const Probe = defineComponent({
    id: 'probe',
    onEnable: rec('onEnable'),
    start: rec('start'),
    fixedUpdate: rec('fixedUpdate'),
    update: rec('update'),
    lateUpdate: rec('lateUpdate'),
    onDisable: rec('onDisable'),
    onDestroy: rec('onDestroy'),
  });
  const r = createModuleRegistry();
  registerModule(r, defineModule({ name: 'project', components: [Probe], systems: extra.systems }));
  const errors: ScriptErrorReport[] = [];
  const runner = createScriptRunner({ registry: r, seed: 7, onError: (e) => errors.push(e) });
  return { log, runner, errors, registry: r };
}

const probe = (id = 'c1', data: Record<string, unknown> = {}) => ({ id, type: 'probe', data });

describe('script runner: Play only', () => {
  it('Edit runs nothing', () => {
    const { log, runner } = setup();
    const s = scene(ent('a', [probe()]));
    for (let i = 0; i < 3; i++) execScriptRunner(runner, s, frame());
    expect(log).toEqual([]);
    expect(statusScriptRunner(runner).instances).toEqual([]);
  });

  it('Play: onEnable / start once, then fixedUpdate x steps, update, lateUpdate every frame', () => {
    const { log, runner } = setup();
    const s = scene(ent('a', [probe()]));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame({ steps: 2 }));
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(log).toEqual([
      'onEnable:a/c1',
      'start:a/c1',
      'fixedUpdate:a/c1',
      'fixedUpdate:a/c1',
      'update:a/c1',
      'lateUpdate:a/c1',
      'update:a/c1',
      'lateUpdate:a/c1',
    ]);
  });

  it('Stop runs onDisable then onDestroy; frames after Stop run nothing', () => {
    const { log, runner } = setup();
    const s = scene(ent('a', [probe()]));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame({ steps: 0 }));
    log.length = 0;
    setPlayingScriptRunner(runner, false);
    expect(log).toEqual(['onDisable:a/c1', 'onDestroy:a/c1']);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onDisable:a/c1', 'onDestroy:a/c1']);
  });

  it('disable runs onDisable, enable runs onEnable again (start stays once); removal destroys', () => {
    const { log, runner } = setup();
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [probe()])), frame({ steps: 0 }));
    log.length = 0;
    execScriptRunner(runner, scene(ent('a', [probe('c1', { enabled: false })])), frame());
    expect(log).toEqual(['onDisable:a/c1']);
    log.length = 0;
    execScriptRunner(runner, scene(ent('a', [probe()])), frame({ steps: 0 }));
    expect(log).toEqual(['onEnable:a/c1', 'update:a/c1', 'lateUpdate:a/c1']);
    log.length = 0;
    execScriptRunner(runner, scene(ent('a')), frame());
    expect(log).toEqual(['onDisable:a/c1', 'onDestroy:a/c1']);
  });

  it('a component added disabled starts when first enabled; a disabled one is destroyed without onDisable', () => {
    const { log, runner } = setup();
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [probe('c1', { enabled: false })])), frame());
    expect(log).toEqual([]);
    execScriptRunner(runner, scene(ent('a', [probe()])), frame({ steps: 0 }));
    expect(log).toEqual(['onEnable:a/c1', 'start:a/c1', 'update:a/c1', 'lateUpdate:a/c1']);
    log.length = 0;
    execScriptRunner(runner, scene(ent('a', [probe('c1', { enabled: false })])), frame());
    execScriptRunner(runner, scene(), frame());
    expect(log).toEqual(['onDisable:a/c1', 'onDestroy:a/c1']);
  });

  it('runs instances in scene order then component list order; unknown types are skipped', () => {
    const { log, runner } = setup();
    setPlayingScriptRunner(runner, true);
    const s = scene(
      ent('b', [probe('x'), { id: 'o', type: 'orbit', data: {} }, probe('y')]),
      ent('a', [probe('z')]),
    );
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(log.filter((l) => l.startsWith('update'))).toEqual([
      'update:b/x',
      'update:b/y',
      'update:a/z',
    ]);
  });

  it('components of a disabled module do not run', () => {
    const { log, runner, registry } = setup();
    setModuleEnabled(registry, 'project', false);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [probe()])), frame());
    expect(log).toEqual([]);
  });
});

describe('script runner: frame order (0022 B)', () => {
  it('update-before -> (fixedUpdate-before, fixedUpdate, fixedUpdate-after) x steps -> update -> update-after -> lateUpdate', () => {
    const order: string[] = [];
    const sys = (stage: SystemDef['stage'], o: SystemDef['order']): SystemDef => ({
      stage,
      order: o,
      run: () => void order.push(`${stage}-${o}`),
    });
    const { log, runner } = setup({
      systems: [
        sys('update', 'after'),
        sys('fixedUpdate', 'before'),
        sys('lateUpdate', 'after'),
        sys('update', 'before'),
        sys('fixedUpdate', 'after'),
        sys('lateUpdate', 'before'),
      ],
    });
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [probe()]));
    execScriptRunner(runner, s, frame({ steps: 0 })); // start-up frame
    order.length = 0;
    log.length = 0;
    // interleave the instance hooks into the system order
    const merged: string[] = [];
    const origPush = order.push.bind(order);
    order.push = (...xs: string[]) => (merged.push(...xs), origPush(...xs));
    const logPush = log.push.bind(log);
    log.push = (...xs: string[]) => (
      merged.push(...xs.map((x) => x.split(':')[0]!)),
      logPush(...xs)
    );
    execScriptRunner(runner, s, frame({ steps: 2 }));
    expect(merged).toEqual([
      'update-before',
      'fixedUpdate-before',
      'fixedUpdate',
      'fixedUpdate-after',
      'fixedUpdate-before',
      'fixedUpdate',
      'fixedUpdate-after',
      'update',
      'update-after',
      'lateUpdate-before',
      'lateUpdate',
      'lateUpdate-after',
    ]);
  });

  it('systems run in Play only, once per frame / step even without instances', () => {
    let n = 0;
    const { runner } = setup({
      systems: [{ stage: 'fixedUpdate', order: 'after', run: () => void n++ }],
    });
    execScriptRunner(runner, scene(), frame({ steps: 2 }));
    expect(n).toBe(0);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(), frame({ steps: 2 }));
    expect(n).toBe(2);
  });
});

describe('script runner: clocks and random', () => {
  function ctxProbe(registry?: ModuleRegistry) {
    const seen: { stage: string; time: number; dt: number; fixedDt: number; tl: number }[] = [];
    const randoms: number[] = [];
    const C = defineComponent({
      id: 'clock',
      update: (_s, ctx) => {
        seen.push({
          stage: 'update',
          time: ctx.time,
          dt: ctx.dt,
          fixedDt: ctx.fixedDt,
          tl: ctx.timeline.time,
        });
        randoms.push(ctx.random());
      },
    });
    const r = registry ?? createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [C] }));
    const runner = createScriptRunner({ registry: r, seed: 42 });
    return { runner, seen, randoms };
  }

  it('ctx.time / dt from the host frame, fixedDt from the accumulator, timeline.time = time', () => {
    const { runner, seen } = ctxProbe();
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [{ id: 'c', type: 'clock', data: {} }]));
    execScriptRunner(runner, s, { time: 1.5, dt: 0.02, steps: 1, fixedDt: 1 / 120 });
    expect(seen).toEqual([{ stage: 'update', time: 1.5, dt: 0.02, fixedDt: 1 / 120, tl: 1.5 }]);
  });

  it('ctx.random is seeded: the same sequence after Restart; values in [0, 1)', () => {
    const { runner, randoms } = ctxProbe();
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [{ id: 'c', type: 'clock', data: {} }]));
    for (let i = 0; i < 4; i++) execScriptRunner(runner, s, frame());
    const first = randoms.splice(0);
    expect(new Set(first).size).toBe(4);
    for (const v of first) expect(v >= 0 && v < 1).toBe(true);
    restartScriptRunner(runner);
    for (let i = 0; i < 4; i++) execScriptRunner(runner, s, frame());
    expect(randoms).toEqual(first);
    // Stop then Play starts from the seed too
    setPlayingScriptRunner(runner, false);
    setPlayingScriptRunner(runner, true);
    randoms.length = 0;
    for (let i = 0; i < 4; i++) execScriptRunner(runner, s, frame());
    expect(randoms).toEqual(first);
  });

  it('Restart destroys every instance and starts them again on the next frame', () => {
    const { log, runner } = setup();
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [probe()]));
    execScriptRunner(runner, s, frame({ steps: 0 }));
    log.length = 0;
    restartScriptRunner(runner);
    expect(log).toEqual(['onDisable:a/c1', 'onDestroy:a/c1']);
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(log.slice(2, 4)).toEqual(['onEnable:a/c1', 'start:a/c1']);
  });
});

describe('script runner: props', () => {
  it('resolves number param refs (default when unknown), refs to entities and to components', () => {
    const seen: unknown[] = [];
    const Target = defineComponent({ id: 'target', props: { k: prop.number({ default: 3 }) } });
    const User = defineComponent({
      id: 'user',
      props: {
        speed: prop.number({ default: 1 }),
        missing: prop.number({ default: 5 }),
        other: prop.ref(Entity),
        t: prop.ref(Target),
        none: prop.ref(Entity),
        on: prop.boolean({ default: true }),
      },
      update: (self) => {
        seen.push({
          speed: self.props.speed,
          missing: self.props.missing,
          other: self.props.other?.id ?? null,
          t: self.props.t
            ? `${self.props.t.entity.id}/${self.props.t.id}:${self.props.t.props.k}`
            : null,
          none: self.props.none,
          on: self.props.on,
        });
      },
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [Target, User] }));
    const runner = createScriptRunner({
      registry: r,
      resolveParam: (id) => (id === 'user.speed' ? 9 : undefined),
    });
    setPlayingScriptRunner(runner, true);
    const s = scene(
      ent('u', [
        {
          id: 'c',
          type: 'user',
          data: {
            speed: { param: 'user.speed' },
            missing: { param: 'nope.x' },
            other: 't',
            t: 't',
            none: 'gone',
          },
        },
      ]),
      ent('t', [{ id: 'tc', type: 'target', data: { k: 4 } }]),
    );
    execScriptRunner(runner, s, frame());
    expect(seen).toEqual([{ speed: 9, missing: 5, other: 't', t: 't/tc:4', none: null, on: true }]);
  });

  it('props are read every frame (an edit while running takes effect)', () => {
    const seen: number[] = [];
    const C = defineComponent({
      id: 'p',
      props: { v: prop.number() },
      update: (self) => void seen.push(self.props.v),
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [C] }));
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [{ id: 'c', type: 'p', data: { v: 1 } }])), frame());
    execScriptRunner(runner, scene(ent('a', [{ id: 'c', type: 'p', data: { v: 2 } }])), frame());
    expect(seen).toEqual([1, 2]);
  });
});

describe('script runner: exceptions', () => {
  it('a throwing instance is disabled alone (no further hooks, not even onDisable); others keep running', () => {
    const { log, runner, errors } = setup({ throwIn: 'update' });
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('bad', [probe()]), ent('good', [probe()]));
    execScriptRunner(runner, s, frame({ steps: 0 }));
    execScriptRunner(runner, s, frame({ steps: 1 }));
    expect(log.filter((l) => l.includes('bad/'))).toEqual([
      'onEnable:bad/c1',
      'start:bad/c1',
      'update:bad/c1',
    ]);
    expect(log.filter((l) => l === 'update:good/c1')).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      kind: 'component',
      type: 'probe',
      entity: 'bad',
      entityName: 'bad',
      component: 'c1',
      stage: 'update',
      message: 'boom in update',
    });
    expect(statusScriptRunner(runner).instances).toEqual([
      { entity: 'bad', component: 'c1', type: 'probe', state: 'failed' },
      { entity: 'good', component: 'c1', type: 'probe', state: 'enabled' },
    ]);
    log.length = 0;
    setPlayingScriptRunner(runner, false);
    expect(log).toEqual(['onDisable:good/c1', 'onDestroy:good/c1']);
  });

  it('VS1: a throwing `state` fails its instance alone: one report, the others keep running', () => {
    let good = 0;
    let bad = 0;
    const r = createModuleRegistry();
    const Bad = defineComponent({
      id: 'bad',
      state: (): { n: number } => {
        throw new Error('boom in state');
      },
      update: () => void bad++,
      onDestroy: () => void bad++,
    });
    const Good = defineComponent({ id: 'good', update: () => void good++ });
    registerModule(r, defineModule({ name: 'project', components: [Bad, Good] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({ registry: r, onError: (e) => errors.push(e) });
    setPlayingScriptRunner(runner, true);
    const s = scene(
      ent('a', [{ id: 'c1', type: 'bad', data: {} }]),
      ent('b', [{ id: 'c1', type: 'good', data: {} }]),
    );
    execScriptRunner(runner, s, frame());
    execScriptRunner(runner, s, frame());
    expect(good).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      kind: 'component',
      type: 'bad',
      entity: 'a',
      component: 'c1',
      stage: 'state',
      message: 'boom in state',
    });
    setPlayingScriptRunner(runner, false);
    expect(bad).toBe(0);
  });

  it('VS1: a cleanup may write to its own entity after the entity was deleted; onDestroy still runs', () => {
    const log: string[] = [];
    const r = createModuleRegistry();
    const Reset = defineComponent({
      id: 'reset',
      props: { v: prop.number({ default: 1 }) },
      onDisable: (self) => {
        self.entity.transform.t = [0, 0, 0];
        self.props.v = 2;
        log.push('onDisable');
      },
      onDestroy: (self, ctx) => {
        ctx.write(self.entity, ['transform', 't'], [0, 0, 0]);
        log.push('onDestroy');
        ctx.write('never-there', ['transform', 't'], [0, 0, 0]);
      },
    });
    registerModule(r, defineModule({ name: 'project', components: [Reset] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({ registry: r, onError: (e) => errors.push(e) });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [{ id: 'c1', type: 'reset', data: {} }])), frame());
    execScriptRunner(runner, scene(), frame());
    expect(log).toEqual(['onDisable', 'onDestroy']);
    // another entity that does not exist is still an error
    expect(errors.map((e) => e.message)).toEqual(['ctx.write: no entity never-there in the scene']);
  });

  it('an exception in start fails the instance before its first update; Restart gives it a fresh try', () => {
    const { log, runner, errors } = setup({ throwIn: 'start' });
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('bad', [probe()]));
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable:bad/c1', 'start:bad/c1']);
    expect(errors[0]!.stage).toBe('start');
    restartScriptRunner(runner);
    log.length = 0;
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable:bad/c1', 'start:bad/c1']);
    expect(errors).toHaveLength(2);
  });

  it('a throwing system is reported and skipped until Restart; the instances keep running', () => {
    let n = 0;
    const { log, runner, errors } = setup({
      systems: [
        {
          stage: 'update',
          order: 'before',
          run: () => {
            n++;
            throw new Error('sys');
          },
        },
      ],
    });
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [probe()]));
    execScriptRunner(runner, s, frame({ steps: 0 }));
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(n).toBe(1);
    expect(errors).toEqual([
      expect.objectContaining({
        kind: 'system',
        module: 'project',
        stage: 'update',
        order: 'before',
        message: 'sys',
      }),
    ]);
    expect(log.filter((l) => l.startsWith('update'))).toHaveLength(2);
    restartScriptRunner(runner);
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(n).toBe(2);
  });
});

describe('script runner: writes go to the override patch (SA04)', () => {
  /** A component that sets its entity's position to `[x, 0, 0]` every update. */
  function moverSetup(o: { onStart?: boolean; system?: boolean } = {}) {
    const seen: number[][] = [];
    const Mover = defineComponent({
      id: 'mover',
      props: { x: prop.number({ default: 5 }) },
      start: (self, ctx) => {
        if (o.onStart) ctx.write(self.entity, ['transform', 't'], [-1, 0, 0]);
      },
      update: (self, ctx) => {
        seen.push([...self.entity.transform.t]);
        ctx.write(self.entity, ['transform', 't'], [self.props.x, 0, 0]);
      },
    });
    const Bad = defineComponent({
      id: 'bad',
      update: (self, ctx) => ctx.write(self.entity, ['transform', 't'], [Number.NaN, 0, 0]),
    });
    const r = createModuleRegistry();
    registerModule(
      r,
      defineModule({
        name: 'project',
        components: [Mover, Bad],
        systems: o.system
          ? [
              {
                stage: 'lateUpdate',
                order: 'after',
                run: (ctx) => ctx.write('sys-target', rolePathOf('mesh', 'color'), [0, 1, 0]),
              },
            ]
          : [],
      }),
    );
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({ registry: r, onError: (e) => errors.push(e) });
    return { runner, errors, seen };
  }
  const mover = (id = 'm', data: Record<string, unknown> = {}) => ({ id, type: 'mover', data });
  const meshEnt = (id: string, components: SceneEntity['components'] = []): SceneEntity =>
    withRole(ent(id, components), roleSpec('mesh', 'cube', { color: [1, 1, 1] }));

  it('a write never touches the authored scene; effective() shows it; the next frame reads it', () => {
    const { runner, seen } = moverSetup();
    const s = scene(ent('a', [mover()]));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(s.entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(effectiveScriptRunner(runner, s).entities[0]!.transform.t).toEqual([5, 0, 0]);
    execScriptRunner(runner, s, frame());
    // self.entity is the effective entity (last frame's write)
    expect(seen).toEqual([
      [0, 0, 0],
      [5, 0, 0],
    ]);
    expect(overrideFields(runner.overrides)).toEqual([{ id: 'a', fields: ['transform.t'] }]);
  });

  it('a script write wins over an authored edit (a Play-time gizmo drag)', () => {
    const { runner } = moverSetup();
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [mover()])), frame());
    const dragged = scene({
      ...ent('a', [mover()]),
      transform: { t: [3, 3, 3], r: rot(), s: [2, 2, 2] },
    });
    execScriptRunner(runner, dragged, frame());
    const e = effectiveScriptRunner(runner, dragged).entities[0]!;
    expect(e.transform.t).toEqual([5, 0, 0]);
    // fields the script does not write follow the authored edit
    expect(e.transform.s).toEqual([2, 2, 2]);
  });

  it('Stop and Restart drop the patch', () => {
    const { runner } = moverSetup();
    const s = scene(ent('a', [mover()]));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    restartScriptRunner(runner);
    expect(runner.overrides.patch).toEqual({});
    expect(effectiveScriptRunner(runner, s)).toBe(s);
    execScriptRunner(runner, s, frame());
    expect(runner.overrides.patch).not.toEqual({});
    setPlayingScriptRunner(runner, false);
    expect(runner.overrides.patch).toEqual({});
  });

  it("removing the component or the entity drops that instance's fields", () => {
    const { runner } = moverSetup();
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a', [mover()]), ent('b', [mover()])), frame());
    execScriptRunner(runner, scene(ent('a'), ent('b', [mover()])), frame());
    expect(overrideFields(runner.overrides)).toEqual([{ id: 'b', fields: ['transform.t'] }]);
    execScriptRunner(runner, scene(ent('a')), frame());
    expect(runner.overrides.patch).toEqual({});
  });

  it('a write from start() shows in the same frame; a system can write any entity', () => {
    const { runner } = moverSetup({ onStart: true, system: true });
    const s = scene(ent('a', [mover('m', { x: 2 })]), meshEnt('sys-target'));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    const e = effectiveScriptRunner(runner, s);
    expect(e.entities[0]!.transform.t).toEqual([2, 0, 0]);
    expect(roleDataOf(e.entities[1])['color']).toEqual([0, 1, 0]);
  });

  it('a refused write is an exception of the hook (that instance turns off, nothing written)', () => {
    const { runner, errors } = moverSetup();
    const s = scene(ent('a', [{ id: 'x', type: 'bad', data: {} }]));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(errors).toEqual([
      expect.objectContaining({
        kind: 'component',
        stage: 'update',
        message: expect.stringMatching(/transform\.t/),
      }),
    ]);
    expect(runner.overrides.patch).toEqual({});
  });

  it('a write to an unknown entity throws', () => {
    const { runner, errors } = moverSetup({ system: true });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene(ent('a')), frame());
    expect(errors).toEqual([
      expect.objectContaining({ kind: 'system', message: expect.stringMatching(/sys-target/) }),
    ]);
  });
});

describe('script runner: access API (SA05)', () => {
  const Spin = defineComponent({ id: 'spin', props: { speed: prop.number({ default: 2 }) } });
  type Probe = (self: ComponentSelf, ctx: ScriptContext) => void;
  /** A `probe` component whose update runs the test's function (`run`). */
  function accessSetup(o: { resolveParam?: (id: string) => number | undefined } = {}) {
    const box: { run: Probe } = { run: () => {} };
    const Probe = defineComponent({
      id: 'probe',
      props: { target: prop.ref(Entity), spin: prop.ref(Spin), gain: prop.number({ default: 1 }) },
      update: (self, ctx) => box.run(self as unknown as ComponentSelf, ctx),
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [Spin, Probe] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({
      registry: r,
      onError: (e) => errors.push(e),
      resolveParam: o.resolveParam,
    });
    setPlayingScriptRunner(runner, true);
    return { runner, errors, box };
  }
  const child = (id: string, parent: string, components: SceneEntity['components'] = []) => ({
    ...ent(id, components),
    parent,
  });
  const world = () =>
    scene(
      ent('p', [{ id: 'pc', type: 'probe', data: {} }]),
      ent('s', [
        { id: 's1', type: 'spin', data: { speed: 5 } },
        { id: 'o', type: 'orbit', data: { target: null, distance: 3, yaw: 0, pitch: 0, lag: 0 } },
        { id: 's2', type: 'spin', data: {} },
      ]),
      child('k1', 's'),
      { ...child('k2', 's'), name: 'Named' },
      child('g', 'k1'),
    );

  it('getComponent / getComponents by definition give the live instances (list order)', () => {
    const { runner, box, errors } = accessSetup();
    const seen: unknown[] = [];
    box.run = (_self, ctx) => {
      const one = ctx.getComponent('s', Spin);
      const all = ctx.getComponents(ctx.findEntity('s')!, Spin);
      seen.push(
        one?.id,
        one?.props.speed,
        all.map((c) => `${c.id}:${c.props.speed}`),
      );
      seen.push(
        ctx.getComponent('p', Spin),
        ctx.getComponents('k1', Spin),
        ctx.getComponent('nope', Spin),
      );
      // the same object as the instance's own self (the hooks of 'spin' see it)
      seen.push(one === ctx.getComponent({ id: 's' }, Spin));
    };
    execScriptRunner(runner, world(), frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual(['s1', 5, ['s1:5', 's2:2'], null, [], null, true]);
  });

  it('string type ids are the untyped escape hatch (non-script components as a data view)', () => {
    const { runner, box } = accessSetup();
    const seen: unknown[] = [];
    box.run = (_self, ctx) => {
      const o = ctx.getComponent('s', 'orbit');
      seen.push(o?.id, o?.type, o?.entity.id, o?.props['distance']);
      seen.push(ctx.getComponents('s', 'spin').map((c) => c.props['speed']));
      seen.push(ctx.getComponent('s', 'nope'));
      expect(() => {
        (o!.props as Record<string, unknown>)['distance'] = 9;
      }).toThrow();
    };
    execScriptRunner(runner, world(), frame());
    expect(seen).toEqual(['o', 'orbit', 's', 3, [5, 2], null]);
  });

  it('findEntity(name) / getChildren(e) in scene order; views are the same object every frame', () => {
    const { runner, box } = accessSetup();
    const seen: unknown[] = [];
    const views: unknown[] = [];
    box.run = (self, ctx) => {
      seen.push(ctx.findEntity('Named')?.id, ctx.findEntity('missing'));
      seen.push(
        ctx.getChildren('s').map((e) => e.id),
        ctx.getChildren(ctx.findEntity('k1')!).map((e) => e.id),
      );
      seen.push(ctx.getChildren('g'));
      views.push(self.entity, ctx.findEntity('p'));
    };
    execScriptRunner(runner, world(), frame());
    execScriptRunner(runner, world(), frame());
    expect(seen.slice(0, 5)).toEqual(['k2', null, ['k1', 'k2'], ['g'], []]);
    expect(views[0]).toBe(views[1]);
    expect(views[0]).toBe(views[2]);
  });

  it('ref props resolve to the entity view / the component (null when missing or the type is absent)', () => {
    const { runner, box } = accessSetup();
    const seen: unknown[] = [];
    box.run = (self, ctx) => {
      const p = self.props as { target: unknown; spin: unknown };
      seen.push(p.target === ctx.findEntity('k1'), p.spin === ctx.getComponent('s', Spin));
    };
    const s = world();
    s.entities[0]!.components[0]!.data = { target: 'k1', spin: 's' };
    execScriptRunner(runner, s, frame());
    seen.push('|');
    box.run = (self) => seen.push((self.props as { spin: unknown }).spin);
    // 'k1' has no spin (the type is absent there); a gone entity
    for (const id of ['k1', 'gone']) {
      s.entities[0]!.components[0]!.data = { spin: id };
      execScriptRunner(runner, s, frame());
    }
    expect(seen).toEqual([true, true, '|', null, null]);
  });

  it('props are read every frame and may be param-bound (Animatable)', () => {
    let v = 4;
    const { runner, box } = accessSetup({ resolveParam: (id) => (id === 'g' ? v : undefined) });
    const seen: unknown[] = [];
    box.run = (self) => seen.push((self.props as { gain: number }).gain);
    const s = world();
    s.entities[0]!.components[0]!.data = { gain: { param: 'g' } };
    execScriptRunner(runner, s, frame());
    v = 6;
    execScriptRunner(runner, s, frame());
    // an inspector edit during Play (a new scene from the editor) takes effect at once
    execScriptRunner(
      runner,
      scene({ ...s.entities[0]!, components: [{ id: 'pc', type: 'probe', data: { gain: 0.5 } }] }),
      frame(),
    );
    expect(seen).toEqual([4, 6, 0.5]);
  });

  it('SB00: a component writes its own props (override patch, read back at once, Stop / Restart drop it)', () => {
    const { runner, box, errors } = accessSetup();
    const seen: unknown[] = [];
    box.run = (self) => {
      const p = self.props as Record<string, unknown>;
      seen.push(p['gain']);
      p['gain'] = 3;
      seen.push(p['gain']);
    };
    execScriptRunner(runner, world(), frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual([1, 3]);
    expect(runner.overrides.patch).toEqual({
      p: { components: { pc: { data: { gain: 3 } } } },
    });
    expect(overrideFields(runner.overrides)).toEqual([
      { id: 'p', fields: ['components.pc.data.gain'] },
    ]);
    // schema-checked
    box.run = (self) => {
      (self.props as Record<string, unknown>)['gain'] = 'loud';
    };
    execScriptRunner(runner, world(), frame());
    expect(errors).toEqual([expect.objectContaining({ stage: 'update' })]);
    // Stop drops it
    setPlayingScriptRunner(runner, false);
    expect(runner.overrides.patch).toEqual({});
  });

  it('SB00: state() makes one private object per instance (self.state), fresh per Play / Restart', () => {
    const created: string[] = [];
    const ticks: Record<string, number> = {};
    const Counter = defineComponent({
      id: 'counter',
      props: { gain: prop.number({ default: 1 }) },
      state: () => ({ n: 0, log: [] as string[] }),
      update(self) {
        self.state.n += 1;
        self.state.log.push('x');
        ticks[self.entity.id] = self.state.n;
        if (!created.includes(self.entity.id)) created.push(self.entity.id);
      },
    });
    const Plain = defineComponent({
      id: 'plain',
      update(self) {
        // no `state`: an empty object
        expect(self.state).toEqual({});
      },
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [Counter, Plain] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({ registry: r, onError: (e) => errors.push(e) });
    setPlayingScriptRunner(runner, true);
    const s = scene(
      ent('a', [
        { id: 'c', type: 'counter', data: {} },
        { id: 'p', type: 'plain', data: {} },
      ]),
      ent('b', [{ id: 'c', type: 'counter', data: {} }]),
    );
    execScriptRunner(runner, s, frame());
    execScriptRunner(runner, s, frame());
    expect(ticks).toEqual({ a: 2, b: 2 });
    // an instance added during Play starts its own state
    const s2 = scene(...s.entities, ent('late', [{ id: 'c', type: 'counter', data: {} }]));
    execScriptRunner(runner, s2, frame());
    expect(ticks).toEqual({ a: 3, b: 3, late: 1 });
    // never in the override patch
    expect(runner.overrides.patch).toEqual({});
    // Restart: fresh
    restartScriptRunner(runner);
    execScriptRunner(runner, s2, frame());
    expect(ticks).toEqual({ a: 1, b: 1, late: 1 });
    // Stop then Play: fresh
    setPlayingScriptRunner(runner, false);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s2, frame());
    expect(ticks).toEqual({ a: 1, b: 1, late: 1 });
    expect(errors).toEqual([]);
  });

  it('entity views write to the override patch (transform, t / r / s); the primary through getComponent (V604)', () => {
    const { runner, box, errors } = accessSetup();
    const seen: unknown[] = [];
    box.run = (self, ctx) => {
      const me = self.entity;
      me.transform.t = [1, 2, 3];
      seen.push([...me.transform.t]);
      const k = ctx.findEntity('k1')!;
      k.transform = { t: [0, 1, 0], r: rot(), s: [2, 2, 2] };
      const sEntity = ctx.getComponent('s', Spin)!.entity;
      // V604: no actor on the view; the role is the primary component, reached by its type id
      expect('actor' in sEntity).toBe(false);
      ctx.getComponent(sEntity, 'mesh')!.props['color'] = [0, 1, 0];
      const mesh = ctx.getComponent('s', 'mesh')!;
      seen.push(mesh.props['color'], Object.keys(mesh.props));
      // a script may switch a core component off (the patch), not write its kind
      mesh.props['enabled'] = false;
      expect(() => {
        mesh.props['kind'] = 'cube';
      }).toThrow(/cannot switch the kind/);
      // ctx.scene stays the frame's start
      seen.push(ctx.scene.entities[0]!.transform.t);
      // in-place mutation of a read value is refused (frozen copy)
      expect(() => {
        (me.transform.t as number[])[0] = 9;
      }).toThrow();
    };
    const s = world();
    s.entities[1] = withRole(s.entities[1]!, roleSpec('mesh', 'cube', { color: [1, 1, 1] }));
    execScriptRunner(runner, s, frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual([
      [1, 2, 3],
      [0, 1, 0],
      ['kind', 'color'],
      [0, 0, 0],
    ]);
    const e = effectiveScriptRunner(runner, s).entities;
    expect(e[0]!.transform.t).toEqual([1, 2, 3]);
    expect(e[2]!.transform.s).toEqual([2, 2, 2]);
    expect(roleDataOf(e[1])['color']).toEqual([0, 1, 0]);
    expect(roleDataOf(e[1])['enabled']).toBe(false);
    // the authored scene is untouched
    expect(s.entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(overrideFields(runner.overrides)).toEqual([
      { id: 'k1', fields: ['transform.t', 'transform.r', 'transform.s'] },
      { id: 'p', fields: ['transform.t'] },
      { id: 's', fields: ['components.c-mesh.data.color', 'components.c-mesh.data.enabled'] },
    ]);
  });

  it('a bad value through a view is refused like ctx.write (the instance turns off)', () => {
    const { runner, box, errors } = accessSetup();
    box.run = (self) => {
      self.entity.transform.t = [Number.NaN, 0, 0];
    };
    execScriptRunner(runner, world(), frame());
    expect(errors).toEqual([
      expect.objectContaining({
        kind: 'component',
        message: expect.stringMatching(/transform\.t/),
      }),
    ]);
    expect(runner.overrides.patch).toEqual({});
  });

  it('a view kept outside a hook cannot write', () => {
    const { runner, box } = accessSetup();
    let kept: ComponentSelf['entity'] | null = null;
    box.run = (self) => {
      kept = self.entity;
    };
    execScriptRunner(runner, world(), frame());
    expect(() => {
      kept!.transform.t = [1, 1, 1];
    }).toThrow(/only inside a hook/);
  });

  it('V6R01: a component whose stored kind changes loses its patch fields (another kind, other keys)', () => {
    const { runner, box, errors } = accessSetup();
    let writes = 1;
    box.run = (_self, ctx) => {
      if (writes-- > 0) ctx.write('l', ['components', 'c-light', 'data', 'intensity'], 9);
    };
    const lamp = (kind: string) =>
      testEntity({
        id: 'l',
        name: 'l',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: 'light',
        sub: kind,
        data: {
          color: [1, 1, 1],
          intensity: 1,
          ...(kind === 'spot' ? { range: 5, innerAngle: 0.2, outerAngle: 0.4 } : { range: 0 }),
        },
        components: [],
      });
    const at = (kind: string) =>
      scene(ent('p', [{ id: 'pc', type: 'probe', data: {} }]), lamp(kind));
    execScriptRunner(runner, at('point'), frame());
    expect(errors).toEqual([]);
    expect(overrideFields(runner.overrides)).toEqual([
      { id: 'l', fields: ['components.c-light.data.intensity'] },
    ]);
    // the same kind: the field stays
    execScriptRunner(runner, at('point'), frame());
    expect(overrideFields(runner.overrides)).toHaveLength(1);
    // switched to spot (the editor replaced the whole data): the field goes
    execScriptRunner(runner, at('spot'), frame());
    expect(overrideFields(runner.overrides)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('SB07: nested primary / component data are views too: a write under them goes to the patch', () => {
    const { runner, box, errors } = accessSetup();
    const seen: unknown[] = [];
    box.run = (_self, ctx) => {
      const data = () => ctx.getComponent('s', 'mesh')!.props;
      const look = data()['look'] as Record<string, unknown>;
      seen.push(look['gain'], Object.keys(look), 'gain' in look);
      look['gain'] = 4;
      (look['deep'] as Record<string, unknown>)['a'] = 7;
      // reads are live (the patch as it is now)
      seen.push(look['gain'], (data()['look'] as Record<string, unknown>)['gain']);
      // a parent write of an object writes each key it gives
      data()['look'] = { tint: [0, 1, 0] };
      // a component's nested data through the untyped view
      const n = ctx.getComponent('s', 'nested')!.props as Record<string, Record<string, unknown>>;
      n['cfg']!['size'] = 3;
      seen.push(n['cfg']!['size'], n['cfg']!['name']);
      // a bad value deep down is refused like any write
      expect(() => {
        look['gain'] = 'x';
      }).toThrow(/components\.c-mesh\.data\.look\.gain/);
      expect(() => {
        delete look['gain'];
      }).toThrow();
    };
    const s = world();
    s.entities[1] = withRole(
      s.entities[1]!,
      roleSpec('mesh', 'cube', {
        color: [1, 1, 1],
        look: { gain: 1, tint: [1, 1, 1], deep: { a: 0 } },
      }),
    );
    s.entities[1]!.components.push({
      id: 'n',
      type: 'nested',
      data: { cfg: { size: 1, name: 'x' } },
    });
    execScriptRunner(runner, s, frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual([1, ['gain', 'tint', 'deep'], true, 4, 4, 3, 'x']);
    const e = effectiveScriptRunner(runner, s).entities[1]!;
    expect(roleDataOf(e)['look']).toEqual({ gain: 4, tint: [0, 1, 0], deep: { a: 7 } });
    expect(e.components.find((c) => c.id === 'n')!.data).toEqual({ cfg: { size: 3, name: 'x' } });
    expect(overrideFields(runner.overrides)).toEqual([
      {
        id: 's',
        fields: [
          'components.c-mesh.data.look.deep.a',
          'components.c-mesh.data.look.gain',
          'components.c-mesh.data.look.tint',
          'components.n.data.cfg.size',
        ],
      },
    ]);
  });
});

describe("script runner: writes to other components' props (SA05c)", () => {
  const Spin = defineComponent({
    id: 'spin',
    props: {
      speed: prop.number({ default: 2, min: 0, max: 10 }),
      gain: prop.number({ default: 1 }),
      mode: prop.enum(['loop', 'once']),
      axis: prop.vec3(),
      target: prop.ref(Entity),
    },
  });
  type Run = (self: ComponentSelf, ctx: ScriptContext) => void;
  /** `driver` (first on 'd') runs `box.run`; `spin` on 's' logs what it reads in its update. */
  function driveSetup(o: { resolveParam?: (id: string) => number | undefined } = {}) {
    const box: { run: Run } = { run: () => {} };
    const reads: unknown[] = [];
    const Driver = defineComponent({
      id: 'driver',
      update: (self, ctx) => box.run(self as unknown as ComponentSelf, ctx),
    });
    const Reader = defineComponent({
      id: 'spin',
      props: Spin.props,
      update: (self) => void reads.push(self.props.speed),
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [Driver, Reader] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({
      registry: r,
      onError: (e) => errors.push(e),
      resolveParam: o.resolveParam,
    });
    setPlayingScriptRunner(runner, true);
    return { runner, errors, box, reads };
  }
  const world = (spinData: Record<string, unknown> = { speed: 5 }) =>
    scene(
      ent('d', [{ id: 'dc', type: 'driver', data: {} }]),
      ent('s', [
        { id: 's1', type: 'spin', data: spinData as SceneEntity['components'][0]['data'] },
        { id: 'o', type: 'orbit', data: { target: null, distance: 3, yaw: 0, pitch: 0, lag: 0 } },
      ]),
    );

  it('getComponent results are writable: the patch holds it, the other component reads it the same frame', () => {
    const { runner, box, errors, reads } = driveSetup();
    const seen: unknown[] = [];
    box.run = (_self, ctx) => {
      const spin = ctx.getComponent('s', Spin)!;
      spin.props.speed = 7;
      // reads are live: the write shows at once
      seen.push(spin.props.speed);
    };
    const s = world();
    execScriptRunner(runner, s, frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual([7]);
    // spin runs after the driver in scene order: it read 7 in the same frame
    expect(reads).toEqual([7]);
    expect(runner.overrides.patch).toEqual({ s: { components: { s1: { data: { speed: 7 } } } } });
    expect(overrideFields(runner.overrides)).toEqual([
      { id: 's', fields: ['components.s1.data.speed'] },
    ]);
    expect(runner.overrides.owners.get('s\u0000components.s1.data.speed')).toBe(
      'd\u0000dc\u0000driver',
    );
    // what renders: the effective component data; the authored scene is untouched
    expect(effectiveScriptRunner(runner, s).entities[1]!.components[0]!.data['speed']).toBe(7);
    expect(s.entities[1]!.components[0]!.data['speed']).toBe(5);
    // the next frame: still 7 (the patch wins over the authored 5)
    box.run = () => {};
    execScriptRunner(runner, s, frame());
    expect(reads).toEqual([7, 7]);
  });

  it('getComponents / ref(<definition>) / string type ids give the same writable props', () => {
    const { runner, box, errors } = driveSetup();
    box.run = (_self, ctx) => {
      ctx.getComponents('s', Spin)[0]!.props.mode = 'once';
      (ctx.getComponent('s', 'spin')!.props as Record<string, unknown>)['gain'] = 3;
      // a non-script component (no definition active): its data view writes the patch too
      (ctx.getComponent('s', 'orbit')!.props as Record<string, unknown>)['distance'] = 8;
    };
    const s = world();
    execScriptRunner(runner, s, frame());
    expect(errors).toEqual([]);
    expect(runner.overrides.patch).toEqual({
      s: {
        components: { s1: { data: { mode: 'once', gain: 3 } }, o: { data: { distance: 8 } } },
      },
    });
    // the data view reads the effective data
    const seen: unknown[] = [];
    box.run = (_self, ctx) => seen.push(ctx.getComponent('s', 'orbit')!.props['distance']);
    execScriptRunner(runner, s, frame());
    expect(seen).toEqual([8]);
  });

  it('values are checked against the prop schema (range, enum, tuple, unknown key); a refusal turns the writer off', () => {
    for (const [key, v, msg] of [
      ['speed', 11, /speed/],
      ['speed', 'fast', /speed/],
      ['mode', 'bounce', /mode/],
      ['axis', [0, 1], /axis/],
      // a key outside the schema: the props object takes no new keys
      ['nope', 1, /nope/],
    ] as const) {
      const { runner, box, errors } = driveSetup();
      box.run = (_self, ctx) => {
        (ctx.getComponent('s', Spin)!.props as Record<string, unknown>)[key] = v;
      };
      execScriptRunner(runner, world(), frame());
      expect(errors).toEqual([
        expect.objectContaining({
          kind: 'component',
          type: 'driver',
          message: expect.stringMatching(msg),
        }),
      ]);
      expect(runner.overrides.patch).toEqual({});
    }
  });

  it('a ref prop takes an entity view, an id or null (stored as the entity id)', () => {
    const { runner, box, errors } = driveSetup();
    const seen: unknown[] = [];
    box.run = (_self, ctx) => {
      const spin = ctx.getComponent('s', Spin)!;
      spin.props.target = ctx.findEntity('d');
      seen.push(spin.props.target?.id);
      (spin.props as Record<string, unknown>)['target'] = 's';
      seen.push(spin.props.target?.id);
      spin.props.target = null;
      seen.push(spin.props.target);
    };
    execScriptRunner(runner, world({ target: 's' }), frame());
    expect(errors).toEqual([]);
    expect(seen).toEqual(['d', 's', null]);
    expect(runner.overrides.patch['s']!.components!['s1']!.data['target']).toBeNull();
  });

  it('a param-bound prop: the script value wins while written; the binding is back once the writer goes', () => {
    const { runner, box, errors, reads } = driveSetup({
      resolveParam: (id) => (id === 'p' ? 4 : undefined),
    });
    box.run = (_self, ctx) => {
      ctx.getComponent('s', Spin)!.props.speed = 9;
    };
    const s = world({ speed: { param: 'p' } });
    execScriptRunner(runner, s, frame());
    expect(reads).toEqual([9]);
    // the driver component is removed: its fields go, the param drives the prop again
    const without = scene({ ...s.entities[0]!, components: [] }, s.entities[1]!);
    execScriptRunner(runner, without, frame());
    expect(errors).toEqual([]);
    expect(reads).toEqual([9, 4]);
    expect(runner.overrides.patch).toEqual({});
  });

  it('the driven component removed from its entity drops its fields; Stop and Restart clear the patch', () => {
    const { runner, box } = driveSetup();
    box.run = (_self, ctx) => {
      const spin = ctx.getComponent('s', Spin);
      if (spin) spin.props.speed = 7;
    };
    const s = world();
    execScriptRunner(runner, s, frame());
    expect(Object.keys(runner.overrides.patch)).toEqual(['s']);
    execScriptRunner(runner, scene(s.entities[0]!, { ...s.entities[1]!, components: [] }), frame());
    expect(runner.overrides.patch).toEqual({});
    execScriptRunner(runner, s, frame());
    expect(Object.keys(runner.overrides.patch)).toEqual(['s']);
    restartScriptRunner(runner);
    expect(runner.overrides.patch).toEqual({});
    execScriptRunner(runner, s, frame());
    expect(Object.keys(runner.overrides.patch)).toEqual(['s']);
    setPlayingScriptRunner(runner, false);
    expect(runner.overrides.patch).toEqual({});
  });

  it('ctx.write takes the components path too; an inspector edit of a driven prop does not show while driven', () => {
    const { runner, box, errors, reads } = driveSetup();
    box.run = (_self, ctx) => ctx.write('s', ['components', 's1', 'data', 'speed'], 3);
    execScriptRunner(runner, world({ speed: 5 }), frame());
    execScriptRunner(runner, world({ speed: 6 }), frame());
    expect(errors).toEqual([]);
    expect(reads).toEqual([3, 3]);
  });

  it('props kept outside a hook cannot write', () => {
    const { runner, box } = driveSetup();
    let kept: { speed: number } | null = null;
    box.run = (_self, ctx) => {
      kept = ctx.getComponent('s', Spin)!.props;
    };
    execScriptRunner(runner, world(), frame());
    expect(() => {
      kept!.speed = 1;
    }).toThrow(/only inside a hook/);
  });
});

describe('SB05b: holding the project modules (Panic Safe)', () => {
  it('tears down project instances and skips project systems; built-in ones keep running', () => {
    const log: string[] = [];
    const Mine = defineComponent({
      id: 'mine',
      update: (self, ctx) => {
        ctx.write(self.entity, ['transform', 't'], [9, 0, 0]);
        log.push('mine');
      },
      onDestroy: () => void log.push('mine destroyed'),
    });
    const r = createModuleRegistry();
    registerModules(r, [coreModule], { builtin: true, alwaysOn: true });
    registerModule(
      r,
      defineModule({
        name: 'project',
        components: [Mine],
        systems: [{ stage: 'update', order: 'before', run: () => void log.push('system') }],
      }),
    );
    const runner = createScriptRunner({ registry: r });
    const s = scene(
      ent('a', [{ id: 'm', type: 'mine', data: {} }]),
      ent('o', [{ id: 'orb', type: 'orbit', data: {} }]),
    );
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['system', 'mine']);
    expect(
      statusScriptRunner(runner)
        .instances.map((i) => i.type)
        .sort(),
    ).toEqual(['mine', 'orbit']);
    expect(overrideFields(runner.overrides).some((e) => e.id === 'a')).toBe(true);

    log.length = 0;
    holdProjectScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['mine destroyed']);
    expect(statusScriptRunner(runner).instances.map((i) => i.type)).toEqual(['orbit']);
    expect(overrideFields(runner.overrides).some((e) => e.id === 'a')).toBe(false); // plain scene
    expect(overrideFields(runner.overrides).some((e) => e.id === 'o')).toBe(true); // Orbit writes on

    holdProjectScriptRunner(runner, false);
    execScriptRunner(runner, s, frame());
    expect(log).toContain('mine');
  });
});

describe('TL05: timeline hook (0028 §6)', () => {
  const clock = (time: number, o: Partial<ScriptTimeline> = {}): ScriptTimeline => ({
    time,
    frame: time * 60,
    tick: time * 24000,
    dt: 1 / 60,
    playing: true,
    ...o,
  });

  function tlSetup(evaluate?: TimelineEvaluator) {
    const merged: string[] = [];
    const seen: { hook: string; t: number; ctxTime: number }[] = [];
    const T = defineComponent({
      id: 'tl-probe',
      update: () => void merged.push('update'),
      fixedUpdate: () => void merged.push('fixedUpdate'),
      onTimeline: (_s, t, ctx) => {
        merged.push('onTimeline');
        seen.push({ hook: 'onTimeline', t, ctxTime: ctx.timeline.time });
      },
      onSeek: (_s, t, ctx) => {
        merged.push('onSeek');
        seen.push({ hook: 'onSeek', t, ctxTime: ctx.timeline.time });
      },
    });
    const r = createModuleRegistry();
    registerModule(
      r,
      defineModule({
        name: 'project',
        components: [T],
        systems: [
          { stage: 'update', order: 'before', run: () => void merged.push('update-before') },
          {
            stage: 'fixedUpdate',
            order: 'before',
            run: () => void merged.push('fixedUpdate-before'),
          },
        ],
      }),
    );
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({
      registry: r,
      onError: (e) => errors.push(e),
      ...(evaluate ? { evaluateTimeline: evaluate } : {}),
    });
    const s = scene(ent('a', [{ id: 'c', type: 'tl-probe', data: {} }]));
    return { runner, merged, seen, errors, s };
  }

  it('update-before -> evaluation -> onTimeline -> fixedUpdate (A1-1)', () => {
    const out: { merged: string[] } = { merged: [] };
    const { runner, s, merged } = tlSetup(() => {
      out.merged.push('evaluate');
      return { clock: clock(2) };
    });
    out.merged = merged;
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame({ steps: 1 }));
    expect(merged).toEqual([
      'update-before',
      'evaluate',
      'onTimeline',
      'fixedUpdate-before',
      'fixedUpdate',
      'update',
    ]);
  });

  it('onTimeline gets t = the director seconds and ctx.timeline = the returned clock', () => {
    const { runner, s, seen } = tlSetup(() => ({ clock: clock(3.25, { playing: false, dt: 0 }) }));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame({ time: 9 }));
    expect(seen).toEqual([{ hook: 'onTimeline', t: 3.25, ctxTime: 3.25 }]);
    expect(runner.lastCtx!.timeline).toEqual({
      time: 3.25,
      frame: 195,
      tick: 78000,
      dt: 0,
      playing: false,
    });
  });

  it('a seek frame calls onSeek before onTimeline', () => {
    const { runner, s, merged } = tlSetup(() => ({ clock: clock(1), seeked: true }));
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame({ steps: 0 }));
    expect(merged.filter((m) => m.startsWith('on'))).toEqual(['onSeek', 'onTimeline']);
  });

  it('seekScriptRunner: onSeek between frames, ctx.timeline follows; nothing in Edit', () => {
    const { runner, s, seen } = tlSetup(() => ({ clock: clock(0) }));
    seekScriptRunner(runner, clock(5));
    expect(seen).toEqual([]);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    seen.length = 0;
    seekScriptRunner(runner, clock(5, { dt: 0 }));
    expect(seen).toEqual([{ hook: 'onSeek', t: 5, ctxTime: 5 }]);
  });

  it('no director (no evaluator / null): no onTimeline, ctx.timeline = the host clock', () => {
    for (const evaluate of [undefined, () => null]) {
      const { runner, s, merged } = tlSetup(evaluate);
      setPlayingScriptRunner(runner, true);
      execScriptRunner(runner, s, frame({ time: 0.5, dt: 0.02 }));
      expect(merged).not.toContain('onTimeline');
      expect(runner.lastCtx!.timeline).toEqual({
        time: 0.5,
        frame: 30,
        tick: 12000,
        dt: 0.02,
        playing: true,
      });
    }
  });

  it('Edit runs no evaluation and no onTimeline', () => {
    let n = 0;
    const { runner, s, merged } = tlSetup(() => (n++, { clock: clock(0) }));
    execScriptRunner(runner, s, frame());
    expect(n).toBe(0);
    expect(merged).toEqual([]);
  });

  it('a throwing onTimeline fails only that instance (stage onTimeline)', () => {
    const Bad = defineComponent({
      id: 'tl-bad',
      onTimeline: () => {
        throw new Error('tl boom');
      },
      update: () => {},
    });
    const r = createModuleRegistry();
    registerModule(r, defineModule({ name: 'project', components: [Bad] }));
    const errors: ScriptErrorReport[] = [];
    const runner = createScriptRunner({
      registry: r,
      onError: (e) => errors.push(e),
      evaluateTimeline: () => ({ clock: clock(0) }),
    });
    setPlayingScriptRunner(runner, true);
    const s = scene(ent('a', [{ id: 'c', type: 'tl-bad', data: {} }]));
    execScriptRunner(runner, s, frame());
    execScriptRunner(runner, s, frame());
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ kind: 'component', stage: 'onTimeline', message: 'tl boom' });
    expect(statusScriptRunner(runner).instances[0]!.state).toBe('failed');
  });

  it('setTimelineEvaluatorScriptRunner wires the evaluation later (TL08)', () => {
    const { runner, s, merged } = tlSetup();
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(merged).not.toContain('onTimeline');
    setTimelineEvaluatorScriptRunner(runner, () => ({ clock: clock(1) }));
    execScriptRunner(runner, s, frame());
    expect(merged).toContain('onTimeline');
  });
});

describe('TL08: Edit Preview (0028 §9)', () => {
  const clock = (time: number): ScriptTimeline => ({
    time,
    frame: time * 60,
    tick: time * 24000,
    dt: 0,
    playing: false,
  });

  function previewSetup() {
    const log: string[] = [];
    const hooks = (name: string) => ({
      onEnable: () => void log.push(`${name} onEnable`),
      start: () => void log.push(`${name} start`),
      update: () => void log.push(`${name} update`),
      onTimeline: (_s: unknown, t: number) => void log.push(`${name} onTimeline ${t}`),
      onSeek: (_s: unknown, t: number) => void log.push(`${name} onSeek ${t}`),
      onDisable: () => void log.push(`${name} onDisable`),
      onDestroy: () => void log.push(`${name} onDestroy`),
    });
    const P = defineComponent({
      id: 'pv-on',
      previewInEdit: true,
      ...hooks('pv'),
      onTimeline: (self, t, ctx) => {
        log.push(`pv onTimeline ${t}`);
        ctx.write(self.entity.id, ['transform', 't'], [t, 0, 0]);
      },
    });
    const N = defineComponent({ id: 'pv-off', ...hooks('plain') });
    const r = createModuleRegistry();
    registerModule(
      r,
      defineModule({
        name: 'project',
        components: [P, N],
        systems: [{ stage: 'update', order: 'before', run: () => void log.push('system') }],
      }),
    );
    let evaluated = 0;
    const runner = createScriptRunner({
      registry: r,
      evaluateTimeline: () => (evaluated++, { clock: clock(2) }),
    });
    const s = scene(
      ent('a', [{ id: 'c', type: 'pv-on', data: {} }]),
      ent('b', [{ id: 'd', type: 'pv-off', data: {} }]),
    );
    return { runner, log, s, evaluated: () => evaluated };
  }

  it('Preview in Edit: evaluation + onTimeline of previewInEdit instances only, no start / update / systems', () => {
    const { runner, log, s, evaluated } = previewSetup();
    setPreviewScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(evaluated()).toBe(1);
    expect(log).toEqual(['pv onEnable', 'pv onTimeline 2']);
    expect(effectiveScriptRunner(runner, s).entities[0]!.transform.t).toEqual([2, 0, 0]);
  });

  it('Preview off tears the instances down and restores the authored values', () => {
    const { runner, log, s } = previewSetup();
    setPreviewScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    log.length = 0;
    setPreviewScriptRunner(runner, false);
    expect(log).toEqual(['pv onDisable', 'pv onDestroy']);
    expect(effectiveScriptRunner(runner, s).entities[0]!.transform.t).toEqual(
      s.entities[0]!.transform.t,
    );
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['pv onDisable', 'pv onDestroy']);
  });

  it('Play tears the preview instances down and starts every instance fresh', () => {
    const { runner, log, s } = previewSetup();
    setPreviewScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    log.length = 0;
    setPlayingScriptRunner(runner, true);
    expect(log).toEqual(['pv onDisable', 'pv onDestroy']);
    log.length = 0;
    execScriptRunner(runner, s, frame());
    expect(log).toContain('pv start');
    expect(log).toContain('plain update');
    // Stop with Preview still on: the next Edit frame previews again
    setPlayingScriptRunner(runner, false);
    log.length = 0;
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['pv onEnable', 'pv onTimeline 2']);
  });

  it('seekScriptRunner reaches the preview instances (onSeek once)', () => {
    const { runner, log, s } = previewSetup();
    setPreviewScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    log.length = 0;
    seekScriptRunner(runner, clock(1));
    expect(log).toEqual(['pv onSeek 1']);
  });

  it('Panic Safe (held project): the evaluation runs, the project onTimeline does not', () => {
    const { runner, log, s, evaluated } = previewSetup();
    holdProjectScriptRunner(runner, true);
    setPreviewScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(evaluated()).toBe(1);
    expect(log).toEqual([]);
    // and in Play
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(evaluated()).toBe(2);
    expect(log.filter((l) => l.includes('onTimeline'))).toEqual([]);
  });
});
