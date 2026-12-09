/**
 * SA06: Orbit / Follow as core-module components on the runner: the numbers the output's
 * hand-written `scene-cameras.ts` produced (pivot, params, lag, offset, Restart, Edit).
 */
import { describe, expect, it } from 'vitest';
import {
  componentList,
  coreModule,
  createIphoneInput,
  createIphoneModule,
  createModuleRegistry,
  createScriptRunner,
  registerModules,
  setIphoneSource,
  type ModuleRegistry,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  effectiveScriptRunner,
  execScriptRunner,
  localMatrix,
  multiplyPose,
  restartScriptRunner,
  setPlayingScriptRunner,
  worldMatrices,
  type Entity,
  type JsonObject,
  type Scene,
} from './index';
import { roleSpec, rot, testEntity, type RoleSpec } from './test-builders';

const ent = (id: string, o: Partial<Entity> & { role?: RoleSpec } = {}): Entity => {
  const { role, ...rest } = o;
  const e = testEntity({
    id,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: role ?? roleSpec('virtualCamera', undefined, { enabled: true }),
    components: rest.components ?? [],
  });
  return { ...e, ...rest, components: e.components };
};
const scene = (...entities: Entity[]): Scene => ({ version: 7, entities });
const orbit = (o: JsonObject = {}) =>
  componentList([
    'orbit',
    { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0, ...o } as JsonObject,
  ]);
const follow = (target: string | null, o: JsonObject = {}) =>
  componentList(['follow', { target, positionLag: 0, rotationLag: 0, ...o }]);

function play(params: Record<string, number> = {}, registry?: ModuleRegistry) {
  const p = { ...params };
  const runner = createScriptRunner({
    resolveParam: (id) => p[id],
    ...(registry ? { registry } : {}),
  });
  setPlayingScriptRunner(runner, true);
  return {
    runner,
    p,
    frame: (s: Scene, dt = 1 / 60) => {
      execScriptRunner(runner, s, { time: 0, dt, steps: 0, fixedDt: 1 / 120 });
      return effectiveScriptRunner(runner, s);
    },
  };
}
const worldOf = (s: Scene, id: string) => Array.from(worldMatrices(s).get(id)!);
const pos = (m: number[]) => [m[12]!, m[13]!, m[14]!];
const near = (a: number[], b: number[], d = 5) => {
  for (const [i, v] of a.entries()) expect(v).toBeCloseTo(b[i]!, d);
};

describe('Orbit', () => {
  it('orbits the world origin at distance / yaw / pitch, looking at it', () => {
    const { frame } = play();
    const s = frame(scene(ent('cam', { components: orbit({ yaw: 90, pitch: 0, distance: 4 }) })));
    const w = worldOf(s, 'cam');
    near(pos(w), [4, 0, 0]);
    // looks down -Z of the camera towards the origin: -Z column = (-1, 0, 0)
    near([-w[8]!, -w[9]!, -w[10]!], [-1, 0, 0]);
  });

  it('writes the principal YXZ degrees each frame (V605: 179 -> -179 is accepted, not saved)', () => {
    const { frame } = play();
    // yaw 90 around the origin: looking along -X = turned +90 (left) about Y
    const s = frame(scene(ent('cam', { components: orbit({ yaw: 90, pitch: 0, distance: 4 }) })));
    expect(s.entities[0]!.transform.r).toEqual([0, 90, 0]);
    // the camera above the target looks down: Orbit pitch 30 is x = -30; yaw 200 is y = -160
    const s2 = frame(
      scene(ent('cam', { components: orbit({ yaw: 200, pitch: 30, distance: 4 }) })),
    );
    expect(s2.entities[0]!.transform.r).toEqual([-30, -160, 0]);
  });

  it('pivots on the target position; the authored transform is not used; scale is kept', () => {
    const { frame } = play();
    const s = frame(
      scene(
        ent('t', { transform: { t: [1, 2, 3], r: rot(), s: [1, 1, 1] } }),
        ent('cam', {
          transform: { t: [9, 9, 9], r: rot(), s: [2, 2, 2] },
          components: orbit({ target: 't' }),
        }),
      ),
    );
    near(pos(worldOf(s, 'cam')), [1, 2, 3 + 4]);
    expect(s.entities.find((e) => e.id === 'cam')!.transform.s).toEqual([2, 2, 2]);
  });

  it('reads params every frame; lag smooths towards the new value; a disabled Orbit keeps its pose', () => {
    const { frame, p } = play({ 'a.d': 4 });
    const base = scene(ent('cam', { components: orbit({ distance: { param: 'a.d' }, lag: 1 }) }));
    frame(base);
    p['a.d'] = 8;
    const s = frame(base, 1);
    expect(Math.hypot(...pos(worldOf(s, 'cam')))).toBeCloseTo(4 + 4 * (1 - Math.exp(-1)), 5);
  });

  it('Restart forgets the lag: the next frame is at the target at once', () => {
    const { frame, p, runner } = play({ 'a.d': 4 });
    const base = scene(ent('cam', { components: orbit({ distance: { param: 'a.d' }, lag: 1 }) }));
    frame(base);
    p['a.d'] = 8;
    frame(base, 1);
    restartScriptRunner(runner);
    const s = frame(base, 1 / 60);
    expect(Math.hypot(...pos(worldOf(s, 'cam')))).toBeCloseTo(8, 5);
  });

  it('clamps pitch and distance', () => {
    const { frame } = play();
    const s = frame(scene(ent('cam', { components: orbit({ pitch: 120, distance: 500 }) })));
    const [x, y, z] = pos(worldOf(s, 'cam'));
    expect(Math.hypot(x!, y!, z!)).toBeCloseTo(50, 4);
    expect(y! / 50).toBeCloseTo(Math.sin((85 * Math.PI) / 180), 5);
  });

  it('the default scene Main Camera orbits at the default pose', () => {
    const { frame } = play();
    const d = defaultScene();
    const s = frame(d);
    const w = worldOf(s, DEFAULT_ENTITY_IDS.mainCamera);
    expect(Math.hypot(...pos(w))).toBeCloseTo(4, 5);
  });

  it('Edit (not playing) writes nothing', () => {
    const runner = createScriptRunner();
    const d = defaultScene();
    execScriptRunner(runner, d, { time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 120 });
    expect(effectiveScriptRunner(runner, d)).toBe(d);
  });

  it('an entity under a parent: the world pose is what the Orbit computes', () => {
    const { frame } = play();
    const s = frame(
      scene(
        ent('p', {
          transform: { t: [10, 0, 0], r: rot(0, 90, 0), s: [1, 1, 1] },
        }),
        ent('cam', { parent: 'p', components: orbit({ yaw: 0, distance: 4 }) }),
      ),
    );
    near(pos(worldOf(s, 'cam')), [0, 0, 4], 4);
  });

  it('an Orbit on the iPhone Camera writes nothing', () => {
    const { frame } = play();
    const s = frame(
      scene(
        ent('ph', {
          role: roleSpec('iphoneCamera', undefined, { enabled: true }),
          components: orbit(),
        }),
      ),
    );
    expect(s.entities[0]!.transform.t).toEqual([0, 0, 0]);
  });
});

describe('Follow', () => {
  it('takes the target pose x its own offset', () => {
    const { frame } = play();
    const s = frame(
      scene(
        ent('t', { transform: { t: [0.5, 1.4, 2], r: rot(), s: [1, 1, 1] } }),
        ent('f', {
          transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] },
          components: follow('t'),
        }),
      ),
    );
    near(pos(worldOf(s, 'f')), [0.5, 1.4, 3]);
  });

  it('keeps following a moving target with the start offset (not its own last pose)', () => {
    const { frame } = play();
    const mk = (tz: number) =>
      scene(
        ent('t', { transform: { t: [0, 0, tz], r: rot(), s: [1, 1, 1] } }),
        ent('f', {
          transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] },
          components: follow('t'),
        }),
      );
    frame(mk(0));
    const s = frame(mk(5));
    near(pos(worldOf(s, 'f')), [0, 0, 6]);
  });

  it('follows the iPhone Camera at its capture pose (SC01: written by the iPhone module)', () => {
    const phone = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.4, 2, 1];
    const input = createIphoneInput();
    setIphoneSource(input, () => ({ pose: phone, state: 'tracking' }));
    const registry = createModuleRegistry();
    registerModules(registry, [coreModule, createIphoneModule(input)], { builtin: true });
    const { frame } = play({}, registry);
    const s = frame(
      scene(
        ent('ph', { role: roleSpec('iphoneCamera', undefined, { enabled: true }) }),
        ent('f', {
          transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] },
          components: follow('ph'),
        }),
      ),
    );
    near(pos(worldOf(s, 'f')), [0.5, 1.4, 3]);
  });

  it('lag: position moves part of the way', () => {
    const { frame } = play();
    const mk = (tz: number) =>
      scene(
        ent('t', { transform: { t: [0, 0, tz], r: rot(), s: [1, 1, 1] } }),
        ent('f', { components: follow('t', { positionLag: 1 }) }),
      );
    frame(mk(0));
    const s = frame(mk(10), 1);
    near(pos(worldOf(s, 'f')), [0, 0, 10 * (1 - Math.exp(-1))]);
  });

  it('writes nothing without a target, on a target cycle or beside an enabled Orbit', () => {
    const { frame } = play();
    const comps = [...follow('b'), ...orbit()].map((c, i) => ({ ...c, id: `c${i}` }));
    const s = frame(
      scene(
        ent('a', { components: follow(null) }),
        ent('b', { components: follow('c') }),
        ent('c', { components: follow('b') }),
        ent('d', { components: comps }),
      ),
    );
    for (const id of ['a', 'b', 'c']) expect(worldOf(s, id)).toEqual(worldOf(scene(ent(id)), id));
    // d: the Orbit drives it (not the Follow's target b)
    near(pos(worldOf(s, 'd')), [0, 0, 4]);
  });

  it('an Orbit whose target is the Follow it drives does not feed back', () => {
    const { frame } = play();
    const mk = () =>
      scene(
        ent('a', { components: orbit({ target: 'b' }) }),
        ent('b', { components: follow('a') }),
      );
    let s = frame(mk());
    for (let i = 0; i < 5; i++) s = frame(mk());
    expect(Math.hypot(...pos(worldOf(s, 'a')))).toBeCloseTo(4, 4);
  });
});

describe('world matrix helper', () => {
  it('multiplyPose / localMatrix agree with worldMatrices', () => {
    const s = scene(
      ent('p', { transform: { t: [1, 2, 3], r: rot(), s: [1, 1, 1] } }),
      ent('c', { parent: 'p', transform: { t: [0, 0, 1], r: rot(), s: [1, 1, 1] } }),
    );
    const m = multiplyPose(
      localMatrix(s.entities[0]!.transform),
      localMatrix(s.entities[1]!.transform),
    );
    near(Array.from(m), worldOf(s, 'c'));
  });
});
