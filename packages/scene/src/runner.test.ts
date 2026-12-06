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
  prop,
  registerModule,
  restartScriptRunner,
  setModuleEnabled,
  setPlayingScriptRunner,
  statusScriptRunner,
  type ComponentSelf,
  type Entity as SceneEntity,
  type ModuleRegistry,
  type RunnerFrame,
  type Scene,
  type ScriptErrorReport,
  type SystemDef,
} from './index';

const ent = (id: string, components: SceneEntity['components'] = []): SceneEntity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
  components,
});
const scene = (...entities: SceneEntity[]): Scene => ({ version: 5, entities });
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
