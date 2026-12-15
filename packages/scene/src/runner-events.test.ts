/**
 * CA3 (decision 0037 §6, 0028 §10): the runner calls the `events` handlers of the markers the
 * timeline passed (`timelineEvents`): Play only, after `onSeek`, before `onTimeline`; enabled, not
 * failed components of the bound entity in list order; `(self, ctx, arg, info)`, `arg` cloned.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  coreModule,
  createModuleRegistry,
  createScriptRunner,
  defineComponent,
  defineModule,
  execScriptRunner,
  holdProjectScriptRunner,
  registerModule,
  registerModules,
  resetScriptWarn,
  seekScriptRunner,
  setPlayingScriptRunner,
  setPreviewScriptRunner,
  setScriptWarnSink,
  setTimelineEventsScriptRunner,
  type ComponentEventInfo,
  type Entity as SceneEntity,
  type RunnerFrame,
  type Scene,
  type ScriptErrorReport,
  type ScriptTimeline,
  type TimelineEvaluator,
  type TimelineFiredMarker,
} from './index';
import { rot, testEntity } from './test-builders';

const ent = (id: string, components: SceneEntity['components'] = []): SceneEntity =>
  testEntity({
    id,
    name: id.toUpperCase(),
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components,
  });
const scene = (...entities: SceneEntity[]): Scene => ({ version: 7, entities });
const frame = (): RunnerFrame => ({ time: 0, dt: 1 / 60, steps: 1, fixedDt: 1 / 120 });
const clock = (time: number): ScriptTimeline => ({
  time,
  frame: time * 60,
  tick: time * 24000,
  dt: 1 / 60,
  playing: true,
});

const DIR_A = { entity: 'dir', component: 'd1', timelineName: 'intro' };
const DIR_B = { entity: 'dir', component: 'd2', timelineName: 'outro' };
const fire = (
  entity: string,
  event: string,
  o: Partial<TimelineFiredMarker> = {},
): TimelineFiredMarker => ({
  director: DIR_A,
  tick: 2400,
  time: 0.1,
  entity,
  event,
  arg: undefined,
  trackId: `ev-${entity}`,
  markerId: `m-${event}`,
  ...o,
});

let warnings: string[] = [];
beforeEach(() => {
  warnings = [];
  resetScriptWarn();
  setScriptWarnSink((m) => void warnings.push(m));
});
afterEach(() => setScriptWarnSink(null));

type Call = { who: string; event: string; arg: unknown; info: ComponentEventInfo; at: number };

function setup(o: { evaluate?: TimelineEvaluator | null; throwOn?: string } = {}) {
  const log: string[] = [];
  const calls: Call[] = [];
  const handler =
    (event: string) =>
    (
      self: { entity: { id: string }; id: string },
      ctx: { timeline: ScriptTimeline },
      arg: unknown,
      info: ComponentEventInfo,
    ): void => {
      const who = `${self.entity.id}/${self.id}`;
      log.push(`event:${event}:${who}`);
      calls.push({ who, event, arg, info, at: ctx.timeline.time });
      if (o.throwOn === who) throw new Error(`boom ${event}`);
    };
  const Probe = defineComponent({
    id: 'probe',
    onEnable: (self) => void log.push(`onEnable:${self.entity.id}/${self.id}`),
    onSeek: () => void log.push('onSeek'),
    onTimeline: () => void log.push('onTimeline'),
    update: () => void log.push('update'),
    events: { hit: handler('hit'), flash: handler('flash') },
  });
  const Other = defineComponent({ id: 'other', events: { flash: handler('flash') } });
  const Plain = defineComponent({ id: 'plain' });
  const r = createModuleRegistry();
  registerModules(r, [coreModule], { builtin: true, alwaysOn: true });
  registerModule(r, defineModule({ name: 'project', components: [Probe, Other, Plain] }));
  const errors: ScriptErrorReport[] = [];
  let seeked = false;
  let evaluations = 0;
  const evaluate: TimelineEvaluator | null =
    o.evaluate === undefined
      ? () => {
          evaluations++;
          log.push('evaluate');
          const s = seeked;
          seeked = false;
          return { clock: clock(0.5), seeked: s };
        }
      : o.evaluate;
  let fired: TimelineFiredMarker[] = [];
  const runner = createScriptRunner({
    registry: r,
    onError: (e) => errors.push(e),
    ...(evaluate ? { evaluateTimeline: evaluate } : {}),
    timelineEvents: () => fired,
  });
  const s = scene(
    ent('a', [
      { id: 'p1', type: 'probe', data: {} },
      { id: 'o1', type: 'other', data: {} },
      { id: 'p2', type: 'probe', data: {} },
    ]),
    ent('b', [{ id: 'q', type: 'plain', data: {} }]),
  );
  return {
    runner,
    log,
    calls,
    errors,
    s,
    evaluations: () => evaluations,
    seekNext: () => void (seeked = true),
    setFired: (f: TimelineFiredMarker[]) => void (fired = f),
    play: (sc: Scene = s) => {
      log.length = 0;
      calls.length = 0;
      execScriptRunner(runner, sc, frame());
    },
  };
}

describe('CA3: firing order (0037 §6.1, §6.3)', () => {
  it('after onSeek, before onTimeline; every declaring component in list order', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.seekNext();
    t.setFired([fire('a', 'flash')]);
    t.play();
    expect(t.log).toEqual([
      'evaluate',
      'onSeek',
      'onSeek',
      'event:flash:a/p1',
      'event:flash:a/o1',
      'event:flash:a/p2',
      'onTimeline',
      'onTimeline',
      'update',
      'update',
    ]);
  });

  it('markers in the list order the core gives (directors, ticks), components per marker', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([
      fire('a', 'hit', { tick: 100 }),
      fire('a', 'flash', { tick: 200 }),
      fire('a', 'hit', { director: DIR_B, tick: 50 }),
    ]);
    t.play();
    expect(t.calls.map((c) => `${c.event}:${c.who}@${c.info.tick}`)).toEqual([
      'hit:a/p1@100',
      'hit:a/p2@100',
      'flash:a/p1@200',
      'flash:a/o1@200',
      'flash:a/p2@200',
      'hit:a/p1@50',
      'hit:a/p2@50',
    ]);
  });

  it('info = {tick, time, director}; ctx.timeline stays the main clock', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit', { director: DIR_B, tick: 4800, time: 0.2 })]);
    t.play();
    expect(t.calls[0]!.info).toEqual({
      tick: 4800,
      time: 0.2,
      director: { entity: 'dir', component: 'd2', timeline: 'outro' },
    });
    expect(Object.isFrozen(t.calls[0]!.info)).toBe(true);
    expect(t.calls[0]!.at).toBe(0.5);
  });

  it('arg is a structured clone per call (a handler cannot change the marker or the next call)', () => {
    const t = setup();
    const arg = { n: 1, list: [1, 2] };
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit', { arg })]);
    t.play();
    const [a, b] = t.calls;
    expect(a!.arg).toEqual(arg);
    expect(a!.arg).not.toBe(arg);
    expect(b!.arg).not.toBe(a!.arg);
    (a!.arg as { n: number }).n = 9;
    expect(arg.n).toBe(1);
    expect(b!.arg).toEqual({ n: 1, list: [1, 2] });
  });

  it('fires also when the main director has no clock (the evaluation returned null)', () => {
    const t = setup({ evaluate: () => null });
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit')]);
    t.play();
    expect(t.calls.map((c) => c.who)).toEqual(['a/p1', 'a/p2']);
  });

  it('nothing without an evaluator (no timeline feature), and an empty list calls nothing', () => {
    const t = setup({ evaluate: null });
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit')]);
    t.play();
    expect(t.calls).toEqual([]);
    const u = setup();
    setPlayingScriptRunner(u.runner, true);
    u.play();
    u.play();
    expect(u.calls).toEqual([]);
  });
});

describe('CA3: who is called (0037 §6.3, §6.5)', () => {
  it('a disabled component is skipped', () => {
    const t = setup();
    const s = scene(
      ent('a', [
        { id: 'p1', type: 'probe', data: { enabled: false } },
        { id: 'p2', type: 'probe', data: {} },
      ]),
    );
    setPlayingScriptRunner(t.runner, true);
    t.play(s);
    t.setFired([fire('a', 'hit')]);
    t.play(s);
    expect(t.calls.map((c) => c.who)).toEqual(['a/p2']);
    expect(warnings).toEqual([]);
  });

  it('a throwing handler fails its instance (stage event, the event name), the rest run', () => {
    const t = setup({ throwOn: 'a/p1' });
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit'), fire('a', 'flash')]);
    t.play();
    expect(t.calls.map((c) => `${c.event}:${c.who}`)).toEqual([
      'hit:a/p1',
      'hit:a/p2',
      'flash:a/o1',
      'flash:a/p2',
    ]);
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toMatchObject({
      kind: 'component',
      entity: 'a',
      component: 'p1',
      stage: 'event',
      event: 'hit',
      message: 'boom hit',
    });
    expect(t.log).toContain('onTimeline'); // the frame goes on
    // failed: never called again, no second report
    t.play();
    expect(t.calls.map((c) => c.who)).toEqual(['a/p2', 'a/o1', 'a/p2']);
    expect(t.errors).toHaveLength(1);
  });

  it('an unknown name and an entity without a declaring component warn once each', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'nope'), fire('b', 'hit'), fire('gone', 'hit')]);
    t.play();
    t.play();
    expect(t.calls).toEqual([]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/no component on A handles "nope".*ev-a.*intro/);
    expect(warnings[1]).toMatch(/no component on B handles "hit"/);
    expect(warnings[2]).toMatch(/gone/);
  });
});

describe('CA3: never fired (0037 §6.6)', () => {
  it('Panic Safe skips the pass (no calls, no warnings)', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    holdProjectScriptRunner(t.runner, true);
    t.setFired([fire('a', 'hit'), fire('a', 'nope')]);
    t.play();
    t.play();
    expect(t.calls).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('Edit Preview and Edit call nothing even with a non-empty list', () => {
    const t = setup();
    t.setFired([fire('a', 'hit')]);
    t.play(); // Edit
    setPreviewScriptRunner(t.runner, true);
    t.play();
    expect(t.evaluations()).toBe(1);
    expect(t.calls).toEqual([]);
  });

  it('a seek between frames (seekScriptRunner) calls no handler', () => {
    const t = setup();
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit')]);
    t.calls.length = 0;
    seekScriptRunner(t.runner, clock(0.1));
    expect(t.calls).toEqual([]);
  });
});

describe('CA3: setTimelineEventsScriptRunner', () => {
  it('sets and clears the source', () => {
    const t = setup();
    setTimelineEventsScriptRunner(t.runner, null);
    setPlayingScriptRunner(t.runner, true);
    t.play();
    t.setFired([fire('a', 'hit')]);
    t.play();
    expect(t.calls).toEqual([]);
    setTimelineEventsScriptRunner(t.runner, () => [fire('a', 'hit')]);
    t.play();
    expect(t.calls.map((c) => c.who)).toEqual(['a/p1', 'a/p2']);
  });
});
