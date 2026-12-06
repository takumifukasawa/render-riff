import { describe, expect, it } from 'vitest';
import {
  createBuiltinModuleRegistry,
  createScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  type Scene,
} from '@render-riff/scene';
import {
  clearProbeRecords,
  probeRecords,
  registerTestModule,
  TEST_MODULE,
  TEST_PROBE_COMPONENT,
} from './test-probe';

const scene = (data: Record<string, unknown>): Scene => ({
  version: 5,
  entities: [
    {
      id: 'e',
      name: 'E',
      parent: null,
      transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'empty', data: {} },
      components: [{ id: 'p', type: TEST_PROBE_COMPONENT, data }],
    },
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
