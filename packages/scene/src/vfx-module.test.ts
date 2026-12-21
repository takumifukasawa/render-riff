/**
 * SC04b (decision 0022 C / D): `render-riff/vfx`'s `burst(vfx, n)` on a runner: the requests reach
 * the output's queue (by lane), and every case that cannot burst (not in Play, no / a disabled /
 * a non-VFX component, the free particles) is a no-op with one warning per target, never a throw.
 */
import { describe, expect, it } from 'vitest';
import {
  CORE_MODULE,
  coreModule,
  createModuleRegistry,
  createScriptRunner,
  createVfxModule,
  createVfxOutput,
  defineComponent,
  defineModule,
  execScriptRunner,
  prop,
  registerModules,
  resetVfxOutput,
  setPlayingScriptRunner,
  setVfxContext,
  takeVfxBursts,
  VFX_MODULE,
  VFX_WARN_KEY_LIMIT,
  warnVfxOnce,
  vfxModule,
  vfxScriptApi,
  Entity,
  type ComponentItem,
  type RunnerFrame,
  type Scene,
  type ScriptContext,
  type ScriptRunner,
} from './index';
import { testEntity } from './test-builders';

const particles = (id: string, lane: string, enabled?: boolean): ComponentItem => ({
  id,
  type: 'particles',
  data: enabled === undefined ? { lane } : { lane, enabled },
});

const frame: RunnerFrame = { time: 0, dt: 1 / 60, steps: 1, fixedDt: 1 / 120 };

type Call = (api: ReturnType<typeof vfxScriptApi>, ctx: ScriptContext) => void;

/** A runner with the vfx module over `out` and one project component calling `call` in update. */
function setup(call: Call, extra: Entity[] = []) {
  const warnings: string[] = [];
  const out = createVfxOutput((m) => warnings.push(m));
  const vfx = createVfxModule(out);
  const Caller = defineComponent({
    id: 'caller',
    props: { target: prop.ref(Entity) },
    update: (_self, ctx) => call(vfx.exports, ctx),
  });
  const r = createModuleRegistry();
  registerModules(r, [coreModule, vfx], { builtin: true, alwaysOn: true });
  registerModules(r, [defineModule({ name: 'project', components: [Caller] })]);
  const runner = createScriptRunner({ registry: r });
  setVfxContext(out, () => (runner.playing ? runner.lastCtx : null));
  const scene: Scene = {
    version: 8,
    entities: [
      testEntity({ id: 'caller', components: [{ id: 'c', type: 'caller', data: {} }] }),
      testEntity({ id: 'sparks', name: 'Sparks', components: [particles('p', 'pointcloud')] }),
      testEntity({ id: 'off', name: 'Off', components: [particles('p', 'trails', false)] }),
      testEntity({ id: 'free', name: 'Free', components: [particles('p', 'free-particles')] }),
      testEntity({ id: 'bare', name: 'Bare' }),
      ...extra,
    ],
  };
  return { out, runner, scene, warnings };
}

function playFrames(s: { runner: ScriptRunner; scene: Scene }, n = 1): void {
  setPlayingScriptRunner(s.runner, true);
  for (let i = 0; i < n; i++) execScriptRunner(s.runner, s.scene, frame);
}

describe('render-riff/vfx: burst(vfx, n)', () => {
  it('is the always-on module and exports burst', () => {
    expect(vfxModule.name).toBe(VFX_MODULE);
    expect(vfxModule.dependencies).toEqual([CORE_MODULE]);
    expect(Object.keys(vfxModule.exports)).toEqual(['burst']);
  });

  it('queues n on the lane of the entity / component view given; requests add up per frame', () => {
    const s = setup((api, ctx) => {
      api.burst('sparks', 10); // entity id
      api.burst(ctx.findEntity('Sparks'), 5); // entity view (ref(Entity), findEntity)
      api.burst(ctx.getComponent('sparks', 'particles'), 2); // component view
      api.burst('sparks', 0); // nothing
    });
    playFrames(s);
    // G1d: the lane is the entity's own (lane id = entity id), not the effect it runs
    expect(takeVfxBursts(s.out)).toEqual([['sparks', 17]]);
    expect(takeVfxBursts(s.out)).toEqual([]); // taken
    expect(s.warnings).toEqual([]);
  });

  it('a missing / disabled / non-VFX component or the free particles: no-op, one warning each', () => {
    const s = setup((api, ctx) => {
      api.burst(null, 1); // an unset ref prop
      api.burst('bare', 1);
      api.burst('nobody', 1);
      api.burst('off', 1);
      api.burst(ctx.getComponent('caller', 'caller'), 1);
      api.burst('free', 1);
    });
    playFrames(s, 3);
    expect(takeVfxBursts(s.out)).toEqual([]);
    expect(s.warnings).toHaveLength(6);
    expect(s.warnings[0]).toMatch(/no VFX given/);
    expect(s.warnings[1]).toMatch(/"Bare" has no VFX component/);
    expect(s.warnings[2]).toMatch(/"nobody" has no VFX component/);
    expect(s.warnings[3]).toMatch(/"Off" \/ particles p is disabled/);
    expect(s.warnings[4]).toMatch(/caller.*is not a VFX component/);
    expect(s.warnings[5]).toMatch(/free particles/);
    for (const w of s.warnings) expect(w).toMatch(/^render-riff\/vfx: burst/);
    // the calling instance kept running (no throw)
    expect(s.runner.instances.size).toBe(1);
    expect([...s.runner.instances.values()][0]!.state).toBe('enabled');
    // Play / Restart: warned again
    resetVfxOutput(s.out);
    execScriptRunner(s.runner, s.scene, frame);
    expect(s.warnings).toHaveLength(12);
  });

  it('a script-disabled component (override `enabled` false) is disabled for burst too', () => {
    const s = setup((api, ctx) => {
      ctx.write('sparks', ['components', 'p', 'data', 'enabled'], false);
      api.burst('sparks', 3);
    });
    playFrames(s);
    expect(takeVfxBursts(s.out)).toEqual([]);
    expect(s.warnings[0]).toMatch(/"Sparks" \/ particles p is disabled/);
  });

  it('outside Play (no runner context): no-op with one warning', () => {
    const warnings: string[] = [];
    const out = createVfxOutput((m) => warnings.push(m));
    const api = vfxScriptApi(out);
    api.burst('sparks', 4);
    api.burst('sparks', 4);
    setVfxContext(out, () => null);
    api.burst('sparks', 4);
    expect(takeVfxBursts(out)).toEqual([]);
    expect(warnings).toEqual(['render-riff/vfx: burst works only in Play on the output; ignored']);
  });

  it('a count that is not an integer >= 0 throws (as the midi module refuses bad arguments)', () => {
    const errors: unknown[] = [];
    const s = setup((api) => {
      for (const n of [-1, 1.5, Number.NaN, Infinity]) {
        try {
          api.burst('sparks', n);
        } catch (e) {
          errors.push(e);
        }
      }
    });
    playFrames(s);
    expect(errors).toHaveLength(4);
    expect(String(errors[0])).toMatch(
      /RangeError: render-riff\/vfx: burst count must be an integer >= 0 \(got -1\)/,
    );
    expect(takeVfxBursts(s.out)).toEqual([]);
  });

  it('several lanes: one entry per lane, in first-request order', () => {
    const s = setup(
      (api) => {
        api.burst('trails2', 2);
        api.burst('sparks', 1);
        api.burst('trails2', 3);
      },
      [testEntity({ id: 'trails2', components: [particles('q', 'trails')] })],
    );
    playFrames(s);
    expect(takeVfxBursts(s.out)).toEqual([
      ['trails2', 5],
      ['sparks', 1],
    ]);
  });
});

describe('RC01: warning keys a script picks are bounded (C-AZ-1)', () => {
  it('warnVfxOnce keeps at most VFX_WARN_KEY_LIMIT distinct keys per run', () => {
    const got: string[] = [];
    const out = createVfxOutput((m) => void got.push(m));
    for (let i = 0; i < VFX_WARN_KEY_LIMIT * 3; i++) warnVfxOnce(out, `missing:e${i}`, `m${i}`);
    expect(got).toHaveLength(VFX_WARN_KEY_LIMIT);
    expect(out.warned.size).toBe(VFX_WARN_KEY_LIMIT);
    resetVfxOutput(out);
    warnVfxOnce(out, 'again', 'x');
    expect(got).toHaveLength(VFX_WARN_KEY_LIMIT + 1);
  });
});
