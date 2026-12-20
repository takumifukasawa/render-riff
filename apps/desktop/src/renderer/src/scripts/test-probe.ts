/**
 * SA03: a built-in test component (`testProbe`, module `render-riff/test`) for the e2e: it counts
 * its hook calls per instance (`<entity>/<component>`) and keeps the last clocks and random value
 * it saw. Its `throwIn` prop makes one hook throw (exception isolation). Registered into the
 * app-wide module registry only by the output window's test hooks (VITE_RENDER_RIFF_TEST_HOOKS);
 * the shipped app never has it.
 *
 * SA04: `testMover` (same module) writes its entity's position through the override patch every
 * update: the pose at `start` + `offset` + `amplitude * sin(speed * time)` along x. Amplitude 0
 * gives a fixed pose (the e2e); the defaults move it visibly (a manual look in a test build).
 * SA05: it writes through its entity view (`self.entity.transform.t = ...`).
 *
 * SA05c: `testDriver` (same module) drives ANOTHER component's prop: every update it writes its
 * `distance` into the Orbit on its entity (`ctx.getComponent(self.entity, Orbit).props.distance`),
 * which the Orbit reads in the same frame's lateUpdate.
 *
 * SB07: `testPostWriter` (same module) writes its `intensity` into a nested field of its entity's
 * role data every update (`ctx.getComponent(self.entity, 'postProcess').props.bloom.intensity`; put on a Post Process Volume).
 */
import {
  COMPONENT_HOOKS,
  defineComponent,
  Orbit,
  defineModule,
  moduleRegistry,
  prop,
  registerModule,
  type ComponentHookName,
  type ModuleRegistry,
} from '@render-riff/scene';

export const TEST_MODULE = 'render-riff/test';
export const TEST_PROBE_COMPONENT = 'testProbe';
export const TEST_MOVER_COMPONENT = 'testMover';
export const TEST_DRIVER_COMPONENT = 'testDriver';
export const TEST_POST_WRITER_COMPONENT = 'testPostWriter';

export type ProbeRecord = Record<ComponentHookName, number> & {
  time: number;
  dt: number;
  fixedDt: number;
  timelineTime: number;
  random: number | null;
};

const records = new Map<string, ProbeRecord>();

const THROW_IN = ['none', 'start', 'fixedUpdate', 'update', 'lateUpdate'] as const;

function hook(name: ComponentHookName) {
  return (
    self: { id: string; entity: { id: string }; props: { throwIn: string } },
    ctx: {
      time: number;
      dt: number;
      fixedDt: number;
      timeline: { time: number };
      random: () => number;
    },
  ): void => {
    const key = `${self.entity.id}/${self.id}`;
    let r = records.get(key);
    if (!r) {
      r = {
        ...(Object.fromEntries(COMPONENT_HOOKS.map((h) => [h, 0])) as Record<
          ComponentHookName,
          number
        >),
        time: 0,
        dt: 0,
        fixedDt: 0,
        timelineTime: 0,
        random: null,
      };
      records.set(key, r);
    }
    r[name]++;
    if (name === 'update') {
      r.time = ctx.time;
      r.dt = ctx.dt;
      r.fixedDt = ctx.fixedDt;
      r.timelineTime = ctx.timeline.time;
      r.random = ctx.random();
    }
    if (self.props.throwIn === name) throw new Error(`testProbe: thrown in ${name} (throwIn)`);
  };
}

export const testProbe = defineComponent({
  id: TEST_PROBE_COMPONENT,
  props: { throwIn: prop.enum(THROW_IN) },
  onEnable: hook('onEnable'),
  start: hook('start'),
  fixedUpdate: hook('fixedUpdate'),
  update: hook('update'),
  lateUpdate: hook('lateUpdate'),
  onDisable: hook('onDisable'),
  onDestroy: hook('onDestroy'),
});

/** The start pose of each mover instance (`<entity>/<component>`): the base it moves around. */
const moverBase = new Map<string, [number, number, number]>();

export const testMover = defineComponent({
  id: TEST_MOVER_COMPONENT,
  props: {
    offset: prop.vec3({ default: [0, 1, 0] }),
    amplitude: prop.number({ default: 1 }),
    speed: prop.number({ default: 1 }),
  },
  start: (self) => {
    const t = self.entity.transform.t;
    moverBase.set(`${self.entity.id}/${self.id}`, [t[0], t[1], t[2]]);
  },
  update: (self, ctx) => {
    const b = moverBase.get(`${self.entity.id}/${self.id}`) ?? self.entity.transform.t;
    const { offset: o, amplitude, speed } = self.props;
    const x = amplitude * Math.sin(speed * ctx.time);
    // SA05: written through the entity view (the override patch, like ctx.write)
    self.entity.transform.t = [b[0] + o[0] + x, b[1] + o[1], b[2] + o[2]];
  },
  onDestroy: (self) => void moverBase.delete(`${self.entity.id}/${self.id}`),
});

export const testDriver = defineComponent({
  id: TEST_DRIVER_COMPONENT,
  props: { distance: prop.number({ default: 6, min: 0.2, max: 50 }) },
  update: (self, ctx) => {
    // SA05c: another component's props are writable (the override patch)
    const orbit = ctx.getComponent(self.entity, Orbit);
    if (orbit) orbit.props.distance = self.props.distance;
  },
});

export const testPostWriter = defineComponent({
  id: TEST_POST_WRITER_COMPONENT,
  props: { intensity: prop.number({ default: 5, min: 0, max: 10 }) },
  update: (self, ctx) => {
    // SB07: a nested data object is a view: the write below goes to the override patch
    // V604: the role is the primary component (`postProcess`), reached by its type id
    const post = ctx.getComponent(self.entity, 'postProcess');
    const bloom = post?.props['bloom'] as Record<string, unknown> | undefined;
    if (bloom) bloom['intensity'] = self.props.intensity;
  },
});

export const testModule = defineModule({
  name: TEST_MODULE,
  components: [testProbe, testMover, testDriver, testPostWriter],
});

/** Registers `render-riff/test` once (a second call does nothing). */
export function registerTestModule(r: ModuleRegistry = moduleRegistry): void {
  if (r.modules.has(TEST_MODULE)) return;
  registerModule(r, testModule, { builtin: true });
}

/** Every probe instance's counts so far (copies). */
export function probeRecords(): Record<string, ProbeRecord> {
  return Object.fromEntries([...records].map(([k, v]) => [k, { ...v }]));
}

export function clearProbeRecords(): void {
  records.clear();
}
