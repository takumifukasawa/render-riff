import { describe, expect, it } from 'vitest';
import {
  createBuiltinModuleRegistry,
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  POST_PROCESS_ACTOR,
  postProcessData,
  type Scene,
} from '@render-riff/scene';
import {
  clearProbeRecords,
  probeRecords,
  registerTestModule,
  TEST_MODULE,
  TEST_DRIVER_COMPONENT,
  TEST_MOVER_COMPONENT,
  TEST_POST_WRITER_COMPONENT,
  TEST_PROBE_COMPONENT,
} from './test-probe';
import { roleDataOf, rolePatchOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const scene = (data: Record<string, unknown>): Scene => ({
  version: 7,
  entities: [
    testEntity({
      id: 'e',
      name: 'E',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [{ id: 'p', type: TEST_PROBE_COMPONENT, data }],
    }),
  ],
});

describe('testProbe (SA03 e2e component)', () => {
  it('registers once and counts its hooks per instance on the runner', () => {
    clearProbeRecords();
    const r = createBuiltinModuleRegistry();
    registerTestModule(r);
    registerTestModule(r);
    expect(r.modules.has(TEST_MODULE)).toBe(true);
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene({}), { time: 2, dt: 0.02, steps: 2, fixedDt: 0.01 });
    setPlayingScriptRunner(runner, false);
    expect(probeRecords()['e/p']).toMatchObject({
      onEnable: 1,
      start: 1,
      fixedUpdate: 2,
      update: 1,
      lateUpdate: 1,
      onDisable: 1,
      onDestroy: 1,
      time: 2,
      dt: 0.02,
      fixedDt: 0.01,
      timelineTime: 2,
    });
  });

  it('throwIn makes that hook throw: the instance fails', () => {
    clearProbeRecords();
    const r = createBuiltinModuleRegistry();
    registerTestModule(r);
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, scene({ throwIn: 'update' }), {
      time: 0,
      dt: 0,
      steps: 0,
      fixedDt: 0.01,
    });
    execScriptRunner(runner, scene({ throwIn: 'update' }), {
      time: 0,
      dt: 0,
      steps: 0,
      fixedDt: 0.01,
    });
    expect(probeRecords()['e/p']!.update).toBe(1);
    expect(statusScriptRunner(runner).instances[0]!.state).toBe('failed');
  });
});

describe('testMover (SA04 e2e component)', () => {
  const moverScene = (t: [number, number, number], data: Record<string, unknown>): Scene => ({
    version: 7,
    entities: [
      testEntity({
        id: 'm',
        name: 'M',
        parent: null,
        transform: { t, r: rot(), s: [1, 1, 1] },
        role: 'mesh',
        sub: 'cube',
        data: { color: [1, 1, 1] },
        components: [{ id: 'mv', type: TEST_MOVER_COMPONENT, data }],
      }),
    ],
  });
  const f = (time: number) => ({ time, dt: 0.02, steps: 0, fixedDt: 0.01 });

  it('moves its entity to the start pose + offset + a sine along x (override patch); Stop restores', () => {
    const r = createBuiltinModuleRegistry();
    registerTestModule(r);
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    const s = moverScene([1, 2, 3], { offset: [0, 1, 0], amplitude: 2, speed: Math.PI });
    execScriptRunner(runner, s, f(0.5));
    expect(effectiveScriptRunner(runner, s).entities[0]!.transform.t).toEqual([3, 3, 3]);
    // the next frame keeps the START pose as its base (not the moved one)
    execScriptRunner(runner, s, f(1));
    const t = effectiveScriptRunner(runner, s).entities[0]!.transform.t;
    expect(t[0]).toBeCloseTo(1, 9);
    expect(t.slice(1)).toEqual([3, 3]);
    expect(s.entities[0]!.transform.t).toEqual([1, 2, 3]);
    setPlayingScriptRunner(runner, false);
    expect(effectiveScriptRunner(runner, s)).toBe(s);
  });
});

describe('testDriver (SA05c e2e component)', () => {
  it("writes its distance into the Orbit on its entity; the Orbit reads it in the same frame's lateUpdate", () => {
    const r = createBuiltinModuleRegistry();
    registerTestModule(r);
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    const s: Scene = {
      version: 7,
      entities: [
        testEntity({
          id: 'e',
          name: 'E',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'empty',
          data: {},
          components: [
            { id: 'd', type: TEST_DRIVER_COMPONENT, data: { distance: 10 } },
            {
              id: 'o',
              type: 'orbit',
              data: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 },
            },
          ],
        }),
      ],
    };
    execScriptRunner(runner, s, { time: 0, dt: 0.02, steps: 1, fixedDt: 0.01 });
    expect(runner.overrides.patch['e']!.components).toEqual({ o: { data: { distance: 10 } } });
    const t = effectiveScriptRunner(runner, s).entities[0]!.transform.t;
    expect(t.map((v) => +v.toFixed(6) + 0)).toEqual([0, 0, 10]);
    expect(statusScriptRunner(runner).instances.map((i) => i.state)).toEqual([
      'enabled',
      'enabled',
    ]);
  });
});

describe('testPostWriter (SB07 e2e component)', () => {
  it("writes its intensity into the Post Process Volume's nested bloom.intensity; Stop drops it", () => {
    const r = createBuiltinModuleRegistry();
    registerTestModule(r);
    const runner = createScriptRunner({ registry: r });
    setPlayingScriptRunner(runner, true);
    const data = postProcessData({ 'bloom.intensity': 1 });
    const s: Scene = {
      version: 7,
      entities: [
        testEntity({
          id: 'v',
          name: 'V',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: POST_PROCESS_ACTOR,
          data: data,
          components: [{ id: 'w', type: TEST_POST_WRITER_COMPONENT, data: { intensity: 7 } }],
        }),
      ],
    };
    execScriptRunner(runner, s, { time: 0, dt: 0.02, steps: 1, fixedDt: 0.01 });
    expect(runner.overrides.patch['v']).toEqual(
      rolePatchOf('postProcess', { bloom: { intensity: 7 } }),
    );
    const bloom = roleDataOf(effectiveScriptRunner(runner, s).entities[0]!)['bloom'];
    expect(bloom).toMatchObject({ intensity: 7, threshold: 1 });
    expect(statusScriptRunner(runner).instances.map((i) => i.state)).toEqual(['enabled']);
    setPlayingScriptRunner(runner, false);
    expect(effectiveScriptRunner(runner, s)).toBe(s);
  });
});
