import { describe, expect, it } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  defineComponent,
  defineModule,
  execScriptRunner,
  registerModule,
  setPlayingScriptRunner,
  type ComponentEventInfo,
  type ComponentItem,
  type Scene,
} from '@render-riff/scene';
import { stepTimelineClock, type TimelineAsset, type TimelineMarker } from '@render-riff/timeline';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { TimelineSnapshot } from '../../../../shared/timeline-files';
import {
  createTimelineCore,
  evaluateTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineSnapshot,
  mainTimelineDirector,
  timelineCoreFired,
  type TimelineClockSource,
  type TimelineFiredEvent,
} from './timeline-core';

/** CA1 (decision 0037 §6.1, §3.4): the reused `fired` list and the `clockSource` port. */

const mk = (tick: number, event = 'hit', arg?: unknown): TimelineMarker => ({
  id: `m${tick}${event}`,
  tick,
  event,
  ...(arg !== undefined ? { arg } : {}),
});

/** 1 s at 1000 ticks/s; event tracks per binding. */
function asset(
  tracks: { id: string; binding: string; markers: TimelineMarker[] }[],
): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 1000,
    tracks: tracks.map((t) => ({ kind: 'event', ...t })),
  } as TimelineAsset;
}

const director = (id: string, data: Record<string, unknown> = {}): ComponentItem => ({
  id,
  type: 'timelineDirector',
  data: { timeline: 'intro', playOnAwake: true, wrap: 'hold', ...data },
});

const scene = (...directors: ComponentItem[]): Scene =>
  ({
    version: 7,
    entities: [
      testEntity({ id: 'cube', name: 'Cube' }),
      testEntity({ id: 'ball', name: 'Ball' }),
      testEntity({ id: 'dir', name: 'Director', components: directors }),
    ],
  }) as Scene;

const intro = asset([
  { id: 'ev-cube', binding: 'Cube', markers: [mk(0), mk(100, 'a', { n: 1 }), mk(500)] },
  { id: 'ev-ball', binding: 'Ball', markers: [mk(100, 'b'), mk(250)] },
  { id: 'ev-nobody', binding: 'Nobody', markers: [mk(100, 'lost')] },
]);

function setup(
  s: Scene,
  timelines: TimelineSnapshot['timelines'] = [{ name: 'intro', status: 'ok', timeline: intro }],
) {
  const runner = createScriptRunner({ registry: createModuleRegistry() });
  const warnings: string[] = [];
  const core = createTimelineCore(runner.timelineStack, (m) => void warnings.push(m));
  setTimelineSnapshot(core, { seq: 1, timelines });
  const run = (dt = 0.1): readonly TimelineFiredEvent[] => {
    evaluateTimelineCore(core, s, dt, 1);
    return timelineCoreFired(core);
  };
  const ids = (f: readonly TimelineFiredEvent[]): string[] =>
    f.map((e) => `${e.director.component}:${e.entity}:${e.event}@${e.tick}`);
  return { core, run, ids, warnings };
}

describe('fired list (0037 §6.1, §6.3)', () => {
  it('Play: start frame, then (prev, T]; merged by tick, track order on ties; unresolved skipped', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePlaying(t.core, true);
    expect(t.ids(t.run())).toEqual(['d:cube:hit@0']);
    expect(t.ids(t.run())).toEqual(['d:cube:a@100', 'd:ball:b@100']);
    expect(t.ids(t.run())).toEqual([]);
    const f = t.run(); // (200, 300]
    expect(t.ids(f)).toEqual(['d:ball:hit@250']);
    expect(f[0]).toMatchObject({ director: { entity: 'dir', component: 'd' }, time: 0.25 });
  });

  it('carries arg (the marker value; the runner clones per call) and the seconds', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePlaying(t.core, true);
    t.run();
    const f = t.run();
    expect(f[0]).toMatchObject({ tick: 100, time: 0.1, event: 'a', arg: { n: 1 } });
    expect(f[1]!.arg).toBeUndefined();
  });

  it('the list and its entries are reused across frames', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePlaying(t.core, true);
    const a = t.run();
    const first = a[0];
    t.run();
    const b = t.run();
    expect(b).toBe(a);
    expect(b).toHaveLength(0);
    t.run();
    expect(b[0]).toBe(first);
  });

  it('Edit Preview fires nothing; Stop empties the list', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePreview(t.core, true);
    t.run();
    expect(t.run()).toHaveLength(0);
    setTimelineCorePreview(t.core, false);
    setTimelineCorePlaying(t.core, true);
    expect(t.run()).toHaveLength(1);
    setTimelineCorePlaying(t.core, false);
    expect(t.run()).toHaveLength(0);
  });

  it('directors in scene order; the main director with a bad file does not stop director 2', () => {
    const outro = asset([
      { id: 'o', binding: 'Ball', markers: [mk(0, 'outro'), mk(100, 'outro')] },
    ]);
    const both = setup(scene(director('d1'), director('d2', { timeline: 'outro' })), [
      { name: 'intro', status: 'ok', timeline: intro },
      { name: 'outro', status: 'ok', timeline: outro },
    ]);
    setTimelineCorePlaying(both.core, true);
    expect(both.ids(both.run())).toEqual(['d1:cube:hit@0', 'd2:ball:outro@0']);
    expect(both.ids(both.run())).toEqual(['d1:cube:a@100', 'd1:ball:b@100', 'd2:ball:outro@100']);

    const bad = setup(scene(director('d1'), director('d2', { timeline: 'outro' })), [
      { name: 'intro', status: 'bad', problems: ['x'], kept: false },
      { name: 'outro', status: 'ok', timeline: outro },
    ]);
    setTimelineCorePlaying(bad.core, true);
    expect(bad.ids(bad.run())).toEqual(['d2:ball:outro@0']);
  });

  it('CA3 (0037 §6.4): two directors with the same timeline: one bind-time warning per track', () => {
    const t = setup(scene(director('d1'), director('d2')));
    setTimelineCorePlaying(t.core, true);
    expect(t.ids(t.run())).toEqual(['d1:cube:hit@0', 'd2:cube:hit@0']);
    t.run();
    const dup = t.warnings.filter((w) => w.includes('event track'));
    expect(dup).toHaveLength(2); // ev-cube, ev-ball (ev-nobody is unresolved)
    expect(dup[0]).toMatch(/event track ev-cube of intro on cube .*d1.*d2.*once per director/);
  });

  it('a seek arms its tick: the first playing frame after the seek frame fires it once', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePlaying(t.core, true);
    t.run();
    t.run();
    seekTimelineCore(t.core, mainTimelineDirector(t.core), 500);
    expect(t.run()).toHaveLength(0); // the seek frame
    expect(t.ids(t.run())).toEqual(['d:cube:hit@500']);
    expect(t.run()).toHaveLength(0);
  });

  it('a loop wrap orders the markers before the end first', () => {
    const a = asset([{ id: 'e', binding: 'Cube', markers: [mk(40), mk(950)] }]);
    const t = setup(scene(director('d', { wrap: 'loop' })), [
      { name: 'intro', status: 'ok', timeline: a },
    ]);
    setTimelineCorePlaying(t.core, true);
    for (let i = 0; i < 10; i++) t.run(); // T = 900
    expect(t.run(0.045)).toHaveLength(0); // T = 945
    expect(t.ids(t.run())).toEqual(['d:cube:hit@950', 'd:cube:hit@40']); // 945 -> 1045 = 45
  });
});

describe('clockSource port (0037 §3.4)', () => {
  it('the default steps the accumulated clock (0.1 s clamp)', () => {
    const t = setup(scene(director('d')));
    setTimelineCorePlaying(t.core, true);
    t.run();
    t.run(0.5);
    expect(mainTimelineDirector(t.core)!.clock!.tick).toBeCloseTo(100);
  });

  it('a source replaces the stepping per director; unclamped steps fire every wrapped marker once', () => {
    const t = setup(scene(director('d', { wrap: 'loop' })));
    const calls: [string, number][] = [];
    const audio: TimelineClockSource = (d, dt) => {
      calls.push([d.component, dt]);
      stepTimelineClock(d.clock!, dt, { clamp: false });
    };
    t.core.clockSource = audio;
    setTimelineCorePlaying(t.core, true);
    t.run();
    expect(t.ids(t.run(0.3))).toEqual(['d:cube:a@100', 'd:ball:b@100', 'd:ball:hit@250']);
    expect(t.ids(t.run(2.5))).toEqual([
      'd:cube:hit@500',
      'd:cube:hit@0',
      'd:cube:a@100',
      'd:ball:b@100',
      'd:ball:hit@250',
    ]);
    expect(calls).toEqual([
      ['d', 0.1],
      ['d', 0.3],
      ['d', 2.5],
    ]);
  });
});

describe('marker pass bench in the core (0037 §9)', () => {
  it('10 000 markers on 50 tracks: the whole event-only frame <= 0.05 ms, no allocation growth', () => {
    const duration = 24_000 * 60;
    const tracks = Array.from({ length: 50 }, (_, t) => ({
      kind: 'event',
      id: `t${t}`,
      binding: t % 2 ? 'Cube' : 'Ball',
      markers: Array.from({ length: 200 }, (_, i) => ({
        id: `t${t}m${i}`,
        tick: Math.floor((i * duration) / 200) + t * 37,
        event: 'hit',
      })),
    }));
    const a = {
      ...asset([]),
      tickResolution: 24_000,
      displayRate: { num: 60, den: 1 },
      duration,
      tracks,
    } as TimelineAsset;
    const t = setup(scene(director('d', { wrap: 'loop' })), [
      { name: 'intro', status: 'ok', timeline: a },
    ]);
    setTimelineCorePlaying(t.core, true);
    let total = 0;
    for (let i = 0; i < 20_000; i++) total += t.run(1 / 60).length; // warm up, several loops
    let ms = Infinity;
    for (let run = 0; run < 9; run++) {
      const t0 = performance.now();
      for (let i = 0; i < 2000; i++) total += t.run(1 / 60).length;
      ms = Math.min(ms, (performance.now() - t0) / 2000);
    }
    process.stdout.write(`CA1 core marker pass bench: ${(ms * 1000).toFixed(2)} us/frame\n`);
    expect(total).toBeGreaterThan(0);
    expect(t.core.firedPool.length).toBeLessThan(50);
    expect(ms).toBeLessThan(0.05);
  });
});

/** CA3 (0037 §6): the runner calls the handlers of the core's fired list (as engine-service wires it). */
describe('core + runner: event handlers', () => {
  function wired(s: Scene, timelines: TimelineSnapshot['timelines']) {
    const calls: { who: string; arg: unknown; info: ComponentEventInfo }[] = [];
    const H = defineComponent({
      id: 'h',
      events: {
        hit: (self, _ctx, arg, info) => void calls.push({ who: self.entity.id, arg, info }),
        outro: (self, _ctx, arg, info) => void calls.push({ who: self.entity.id, arg, info }),
      },
    });
    const registry = createModuleRegistry();
    registerModule(registry, defineModule({ name: 'project', components: [H] }));
    let core: ReturnType<typeof createTimelineCore> | null = null;
    const runner = createScriptRunner({
      registry,
      evaluateTimeline: () => (evaluateTimelineCore(core!, s, 0.1, 1), null),
      timelineEvents: () => timelineCoreFired(core!),
    });
    core = createTimelineCore(runner.timelineStack, () => {});
    setTimelineSnapshot(core, { seq: 1, timelines });
    setTimelineCorePlaying(core, true);
    setPlayingScriptRunner(runner, true);
    const frame = () => execScriptRunner(runner, s, { time: 0, dt: 0.1, steps: 0, fixedDt: 0.01 });
    return { calls, frame };
  }
  const withH = (s: Scene): Scene => ({
    ...s,
    entities: s.entities.map((e) =>
      e.id === 'dir' ? e : { ...e, components: [{ id: 'hc', type: 'h', data: {} }] },
    ),
  });

  it('a marker calls the handler once with a cloned arg and info; director 2 fires under a bad main file', () => {
    const t = wired(withH(scene(director('d1'))), [
      { name: 'intro', status: 'ok', timeline: intro },
    ]);
    t.frame(); // [0, 100]: hit@0 (cube), a@100 / b@100 have no handler
    t.frame();
    expect(t.calls.map((c) => `${c.who}@${c.info.tick}`)).toEqual(['cube@0']);
    expect(t.calls[0]!.info).toEqual({
      tick: 0,
      time: 0,
      director: { entity: 'dir', component: 'd1', timeline: 'intro' },
    });

    const outro = asset([{ id: 'o', binding: 'Ball', markers: [mk(0, 'outro', { k: [1] })] }]);
    const b = wired(withH(scene(director('d1'), director('d2', { timeline: 'outro' }))), [
      { name: 'intro', status: 'bad', problems: ['x'], kept: false },
      { name: 'outro', status: 'ok', timeline: outro },
    ]);
    b.frame();
    expect(b.calls.map((c) => `${c.who}:${c.info.director.component}`)).toEqual(['ball:d2']);
    expect(b.calls[0]!.arg).toEqual({ k: [1] });
    expect(b.calls[0]!.arg).not.toBe(
      outro.tracks[0]!.kind === 'event' && outro.tracks[0]!.markers[0]!.arg,
    );
  });
});
