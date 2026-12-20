/**
 * SC01: the iPhone plugin module `render-riff/iphone` on the runner with a fake pose source: the
 * IphoneCamera component writes the capture pose into the override patch (as Orbit / Follow do),
 * the exports give scripts the pose (scene conventions, Euler degrees) and the tracking state,
 * and a disabled module drives nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  CORE_MODULE,
  coreModule,
  createBuiltinModuleRegistry,
  createIphoneInput,
  createIphoneModule,
  createModuleRegistry,
  createScriptRunner,
  defineComponent,
  defineModule,
  effectiveScriptRunner,
  execScriptRunner,
  eulerDegToQuat,
  IPHONE_MODULE,
  iphoneTrackingState,
  isModuleActive,
  moduleState,
  registerModules,
  setIphoneSource,
  setModuleEnabled,
  setPlayingScriptRunner,
  statusScriptRunner,
  worldMatrices,
  type Entity,
  type IphoneFeed,
  type IphonePose,
  type IphoneTrackingState,
  type ModuleRegistry,
  type Scene,
} from './index';
import { composeRigid } from './pose';
import { roleSpec, rot, testEntity } from './test-builders';

const ent = (id: string, o: Partial<Entity> & { role?: ReturnType<typeof roleSpec> } = {}) => {
  const { role, ...rest } = o;
  const e = testEntity({
    id,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: role ?? roleSpec('virtualCamera', undefined, { enabled: true }),
    components: rest.components ?? [],
  });
  return { ...e, ...rest, components: e.components };
};
const phoneCam = (o: Partial<Entity> = {}) =>
  ent('ph', { role: roleSpec('iphoneCamera', undefined, { enabled: true, blendIn: null }), ...o });
const scene = (...entities: Entity[]): Scene => ({ version: 7, entities });
const near = (a: readonly number[], b: readonly number[], d = 5) => {
  expect(a.length).toBe(b.length);
  for (const [i, v] of a.entries()) expect(v).toBeCloseTo(b[i]!, d);
};

/** A camera-to-world at `p`, turned `yaw` degrees about +Y (looking down its -Z). */
const pose = (p: [number, number, number], yaw = 0): number[] =>
  Array.from(composeRigid(eulerDegToQuat([0, yaw, 0]), p));

/** A registry with the core and an iPhone module on `input`, a playing runner on it. */
function rig(feed: () => IphoneFeed | null) {
  const input = createIphoneInput();
  setIphoneSource(input, () => feed() ?? { pose: null, state: 'disconnected' });
  const registry = createModuleRegistry();
  const iphone = createIphoneModule(input);
  registerModules(registry, [coreModule], { builtin: true, alwaysOn: true });
  registerModules(registry, [iphone], { builtin: true });
  return { input, registry, iphone, ...player(registry) };
}

function player(registry: ModuleRegistry) {
  const errors: string[] = [];
  const runner = createScriptRunner({ registry, onError: (e) => errors.push(e.message) });
  setPlayingScriptRunner(runner, true);
  return {
    runner,
    errors,
    frame: (s: Scene) => {
      execScriptRunner(runner, s, { time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 120 });
      return effectiveScriptRunner(runner, s);
    },
  };
}

const worldOf = (s: Scene, id: string) => Array.from(worldMatrices(s).get(id)!);

describe('render-riff/iphone: the module', () => {
  it('ships with the app as a plugin (enabled, can be disabled), depending on the core', () => {
    const r = createBuiltinModuleRegistry();
    const e = r.modules.get(IPHONE_MODULE)!;
    expect(e.alwaysOn).toBe(false);
    expect(e.enabled).toBe(true);
    expect(e.module.dependencies).toEqual([CORE_MODULE]);
    expect(e.module.components.map((c) => c.id)).toEqual(['iphoneCamera']);
    expect(Object.keys(e.module.exports).sort()).toEqual([
      'IphoneCamera',
      'getPose',
      'getTrackingState',
    ]);
    setModuleEnabled(r, IPHONE_MODULE, false);
    expect(moduleState(r, IPHONE_MODULE)).toEqual({ state: 'disabled' });
  });
});

describe('render-riff/iphone: IphoneCamera drives the iPhone Camera', () => {
  it('writes the capture pose into the override patch (world pose, scale kept)', () => {
    let feed: IphoneFeed = { pose: pose([0.5, 1.4, 2], 30), state: 'tracking' };
    const { frame, runner } = rig(() => feed);
    const authored = scene(phoneCam({ transform: { t: [0, 0, 0], r: rot(), s: [2, 2, 2] } }));
    const s = frame(authored);
    const w = worldOf(s, 'ph');
    near([w[12]!, w[13]!, w[14]!], [0.5, 1.4, 2]);
    const ph = s.entities[0]!;
    near(ph.transform.r, [0, 30, 0]);
    expect(ph.transform.s).toEqual([2, 2, 2]);
    // the authored scene is untouched; the patch carries it
    expect(authored.entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(runner.overrides.patch['ph']?.transform?.t).toBeDefined();
    // the next frame follows the new pose
    feed = { pose: pose([1, 2, 3]), state: 'tracking' };
    near(frame(authored).entities[0]!.transform.t, [1, 2, 3]);
  });

  it('folds the parent out (the world pose is the capture pose)', () => {
    const { frame } = rig(() => ({ pose: pose([1, 1, 1]), state: 'tracking' }));
    const s = frame(
      scene(
        ent('p', { transform: { t: [10, 0, 0], r: rot(0, 90, 0), s: [1, 1, 1] } }),
        phoneCam({ parent: 'p' }),
      ),
    );
    const w = worldOf(s, 'ph');
    near([w[12]!, w[13]!, w[14]!], [1, 1, 1], 4);
    near([w[0]!, w[5]!, w[10]!], [1, 1, 1], 4);
  });

  it('no pose yet: writes nothing (the authored pose)', () => {
    const { frame, runner } = rig(() => ({ pose: null, state: 'connected' }));
    const s = frame(scene(phoneCam({ transform: { t: [3, 0, 0], r: rot(), s: [1, 1, 1] } })));
    expect(s.entities[0]!.transform.t).toEqual([3, 0, 0]);
    expect(runner.overrides.patch['ph']).toBeUndefined();
  });

  it('a Follow of the iPhone Camera follows the capture pose in the same frame', () => {
    const { frame } = rig(() => ({ pose: pose([0.5, 1.4, 2]), state: 'tracking' }));
    const s = frame(
      scene(
        ent('f', {
          transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] },
          components: [
            {
              id: 'c-follow',
              type: 'follow',
              data: { target: 'ph', positionLag: 0, rotationLag: 0 },
            },
          ],
        }),
        phoneCam(),
      ),
    );
    const w = worldOf(s, 'f');
    near([w[12]!, w[13]!, w[14]!], [0.5, 1.4, 3]);
  });

  it('a disabled iPhone Camera stops writing (keeps its last pose, 0022 B)', () => {
    let feed: IphoneFeed = { pose: pose([1, 0, 0]), state: 'tracking' };
    const { frame } = rig(() => feed);
    frame(scene(phoneCam()));
    feed = { pose: pose([5, 0, 0]), state: 'tracking' };
    const off = scene(
      ent('ph', { role: roleSpec('iphoneCamera', undefined, { enabled: false, blendIn: null }) }),
    );
    near(frame(off).entities[0]!.transform.t, [1, 0, 0]);
  });
});

describe('render-riff/iphone: exports', () => {
  /** A project-like module whose component reads the exports into `seen` every update. */
  function reader(exportsOf: () => { getPose(): IphonePose | null; getTrackingState(): string }) {
    const seen: { pose: IphonePose | null; state: string }[] = [];
    const Reader = defineComponent({
      id: 'poseReader',
      update() {
        const x = exportsOf();
        seen.push({ pose: x.getPose(), state: x.getTrackingState() });
      },
    });
    return { seen, mod: defineModule({ name: 'project', components: [Reader] }) };
  }

  it('getPose / getTrackingState: this frame sample, scene conventions, Euler degrees', () => {
    let feed: IphoneFeed | null = null;
    const r = rig(() => feed);
    const { seen, mod } = reader(() => r.iphone.exports);
    registerModules(r.registry, [mod]);
    const s = scene(
      ent('e', { components: [{ id: 'c', type: 'poseReader', data: { enabled: true } }] }),
    );
    r.frame(s);
    expect(seen.at(-1)).toEqual({ pose: null, state: 'disconnected' });
    feed = { pose: null, state: 'connected' };
    r.frame(s);
    expect(seen.at(-1)).toEqual({ pose: null, state: 'connected' });
    feed = { pose: pose([0.5, 1.4, 2], -45), state: 'tracking' };
    r.frame(s);
    const p = seen.at(-1)!.pose!;
    expect(seen.at(-1)!.state).toBe('tracking');
    near(p.position, [0.5, 1.4, 2]);
    near(p.rotation, [0, -45, 0]);
    near(p.quaternion, eulerDegToQuat([0, -45, 0]));
    near(p.matrix, pose([0.5, 1.4, 2], -45));
    // frozen: a script cannot change what the next script reads
    expect(Object.isFrozen(p) && Object.isFrozen(p.position)).toBe(true);
    // lost: the last pose stays, the state says it is stale
    feed = { pose: pose([0.5, 1.4, 2], -45), state: 'lost' };
    r.frame(s);
    expect(seen.at(-1)!.state).toBe('lost');
    expect(seen.at(-1)!.pose).not.toBeNull();
    expect(r.errors).toEqual([]);
  });

  it('one sample per frame: every script of the frame reads the same pose', () => {
    let n = 0;
    const r = rig(() => ({ pose: pose([n++, 0, 0]), state: 'tracking' }));
    const { seen, mod } = reader(() => r.iphone.exports);
    registerModules(r.registry, [mod]);
    const item = { id: 'c', type: 'poseReader', data: { enabled: true } };
    r.frame(scene(ent('a', { components: [item] }), ent('b', { components: [item] })));
    expect(seen).toHaveLength(2);
    expect(seen[0]!.pose).toBe(seen[1]!.pose);
    expect(n).toBe(1);
  });

  it('a bad matrix from the source gives no pose (never a throw)', () => {
    const r = rig(() => ({ pose: [1, 2, 3], state: 'tracking' }));
    const s = r.frame(scene(phoneCam()));
    expect(r.iphone.exports.getPose()).toBeNull();
    expect(s.entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(r.errors).toEqual([]);
  });
});

describe('render-riff/iphone: disabled', () => {
  it('the runner does not run IphoneCamera: no write, no instance; enabling again drives', () => {
    const r = rig(() => ({ pose: pose([1, 2, 3]), state: 'tracking' }));
    setModuleEnabled(r.registry, IPHONE_MODULE, false);
    expect(isModuleActive(r.registry, IPHONE_MODULE)).toBe(false);
    const authored = scene(phoneCam());
    const s = r.frame(authored);
    expect(s.entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(statusScriptRunner(r.runner).instances).toEqual([]);
    // the system does not sample either
    expect(r.input.pose).toBeNull();
    setModuleEnabled(r.registry, IPHONE_MODULE, true);
    near(r.frame(authored).entities[0]!.transform.t, [1, 2, 3]);
    // off during Play: its fields go back to the authored pose
    setModuleEnabled(r.registry, IPHONE_MODULE, false);
    expect(r.frame(authored).entities[0]!.transform.t).toEqual([0, 0, 0]);
    expect(r.errors).toEqual([]);
  });
});

describe('iphoneTrackingState', () => {
  it('maps what the output knows to the four states', () => {
    const cases: [boolean, boolean, boolean, IphoneTrackingState][] = [
      [false, false, false, 'disconnected'],
      [false, false, true, 'connected'],
      [true, true, true, 'tracking'],
      [true, true, false, 'tracking'],
      [true, false, true, 'lost'],
      [true, false, false, 'lost'],
    ];
    for (const [hasPose, fresh, linked, want] of cases)
      expect(
        iphoneTrackingState({ hasPose, fresh, linked }),
        JSON.stringify({ hasPose, fresh, linked }),
      ).toBe(want);
  });

  it('no source: disconnected, no pose', () => {
    const input = createIphoneInput();
    setIphoneSource(input, () => ({ pose: pose([0, 0, 0]), state: 'tracking' }));
    setIphoneSource(input, null);
    expect(input.state).toBe('disconnected');
    expect(input.pose).toBeNull();
  });
});
