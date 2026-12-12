import { describe, expect, it } from 'vitest';
import {
  createScriptRunner,
  defineComponent,
  defineModule,
  createModuleRegistry,
  registerModule,
  effectiveScriptRunner,
  execScriptRunner,
  restartScriptRunner,
  seekScriptRunner,
  setPlayingScriptRunner,
  setPreviewScriptRunner,
  setTimelineEvaluatorScriptRunner,
  holdProjectScriptRunner,
  type ComponentItem,
  type RunnerFrame,
  type Scene,
} from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { TimelineSnapshot } from '../../../../shared/timeline-files';
import {
  createTimelineCore,
  evaluateTimelineCore,
  findTimelineDirectors,
  restartTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  setTimelineSnapshot,
  timelineCoreSettled,
  timelineCoreState,
  type TimelineCore,
} from './timeline-core';

/** 1 s timeline at 1000 ticks/s, 10 frames/s: Cube x = 10 * seconds over [0, 1 s]. */
function asset(duration = 1000): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration,
    tracks: [
      {
        id: 'move',
        kind: 'property',
        binding: 'Cube',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 1000,
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [
                  { tick: 0, value: 0, interpolation: 'linear' },
                  { tick: 1000, value: 10, interpolation: 'linear' },
                ],
              },
            ],
          },
        ],
      },
    ],
  } as TimelineAsset;
}

const director = (id: string, data: Record<string, unknown> = {}): ComponentItem => ({
  id,
  type: 'timelineDirector',
  data: { timeline: 'intro', playOnAwake: true, wrap: 'hold', ...data },
});

function sceneOf(...directors: ComponentItem[]): Scene {
  return {
    version: 7,
    entities: [
      testEntity({ id: 'cube', name: 'Cube', transform: { t: [5, 1, 2] } }),
      testEntity({ id: 'dir', name: 'Director', components: directors }),
    ],
  } as Scene;
}

const snap = (seq: number, ...timelines: TimelineSnapshot['timelines']): TimelineSnapshot => ({
  seq,
  timelines,
});
const ok = (name = 'intro', a = asset()) => ({ name, status: 'ok' as const, timeline: a });

const frame = (dt = 0.1): RunnerFrame => ({ time: 0, dt, steps: 0, fixedDt: 1 / 60 });

/** A runner wired like the app: the core evaluates in its frames. */
function setup(scene: Scene, files = snap(1, ok())) {
  const warnings: string[] = [];
  const log: string[] = [];
  const P = defineComponent({
    id: 'tl08-probe',
    previewInEdit: true,
    onTimeline: (_s, t) => void log.push(`onTimeline ${t.toFixed(2)}`),
    onSeek: (_s, t) => void log.push(`onSeek ${t.toFixed(2)}`),
  });
  const Q = defineComponent({
    id: 'tl08-edit-off',
    onTimeline: () => void log.push('plain onTimeline'),
  });
  const registry = createModuleRegistry();
  registerModule(registry, defineModule({ name: 'project', components: [P, Q] }));
  const runner = createScriptRunner({ registry });
  const core = createTimelineCore(runner.timelineLayer, (m) => warnings.push(m));
  setTimelineSnapshot(core, files);
  const sc = { scene };
  const s = {
    get scene() {
      return sc.scene;
    },
    set scene(v: Scene) {
      sc.scene = v;
    },
  };
  setTimelineEvaluatorScriptRunner(runner, (_ctx, f) => {
    const clock = evaluateTimelineCore(core, s.scene, f.dt, 7);
    return clock ? { clock } : null;
  });
  const withProbes = (sceneIn: Scene): Scene => ({
    ...sceneIn,
    entities: [
      ...sceneIn.entities,
      testEntity({
        id: 'p',
        components: [
          { id: 'pc', type: 'tl08-probe', data: {} },
          { id: 'qc', type: 'tl08-edit-off', data: {} },
        ],
      }),
    ],
  });
  const run = (dt = 0.1) => execScriptRunner(runner, withProbes(s.scene), frame(dt));
  const x = () => effectiveScriptRunner(runner, s.scene).entities[0]!.transform.t[0];
  const play = (on: boolean) => {
    setTimelineCorePlaying(core, on);
    setPlayingScriptRunner(runner, on);
  };
  return { core, runner, warnings, log, run, x, play, s };
}

const seconds = (core: TimelineCore) => timelineCoreState(core).seconds;

describe('TL08: main director', () => {
  it('the first enabled director in scene order is main; the others are listed', () => {
    const s = sceneOf(director('d0', { enabled: false }), director('d1'), director('d2'));
    const { main, ignored } = findTimelineDirectors(s);
    expect(main?.component).toBe('d1');
    expect(ignored.map((d) => d.component)).toEqual(['d2']);
  });

  it('a second director is warned once and ignored', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'other' })));
    t.play(true);
    t.run();
    t.run();
    expect(t.warnings.filter((w) => w.includes('d2'))).toHaveLength(1);
    expect(timelineCoreState(t.core).director).toEqual({
      entity: 'dir',
      component: 'd1',
      timeline: 'intro',
    });
  });
});

describe('TL08: Play / Stop / Restart / seek (A1-3)', () => {
  it('Play starts at 0 (the first frame evaluates tick 0), then advances', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    expect(seconds(t.core)).toBe(0);
    expect(t.x()).toBe(0);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.1);
    expect(t.x()).toBeCloseTo(1);
    expect(t.log).toContain('onTimeline 0.10');
    expect(timelineCoreState(t.core).seq).toBe(7);
  });

  it('Stop removes the layer (authored values back) and the clock', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    t.run();
    t.play(false);
    expect(t.x()).toBe(5);
    expect(timelineCoreState(t.core).playing).toBe(false);
    t.run(); // Edit without Preview: nothing evaluates
    expect(t.x()).toBe(5);
  });

  it('Play after Stop starts at 0 again', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    t.run();
    t.run();
    t.play(false);
    t.play(true);
    t.run();
    expect(seconds(t.core)).toBe(0);
    expect(t.x()).toBe(0);
  });

  it('Restart goes to 0 (the layer filled again)', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    t.run();
    t.run();
    restartScriptRunner(t.runner);
    restartTimelineCore(t.core);
    t.run();
    expect(seconds(t.core)).toBe(0);
    expect(t.x()).toBe(0);
  });

  it('seek calls onSeek once; the frame that evaluates it does not; loop wrap does not', () => {
    const t = setup(sceneOf(director('d', { wrap: 'loop' })));
    t.play(true);
    t.run();
    t.log.length = 0;
    const clock = seekTimelineCore(t.core, 500);
    expect(clock?.time).toBe(0.5);
    seekScriptRunner(t.runner, clock!);
    t.run();
    expect(t.log.filter((l) => l.startsWith('onSeek'))).toEqual(['onSeek 0.50']);
    expect(t.x()).toBeCloseTo(5);
    // loop: through the end and back to the start, no onSeek
    for (let i = 0; i < 8; i++) t.run();
    expect(seconds(t.core)).toBeLessThan(0.5);
    expect(t.log.filter((l) => l.startsWith('onSeek'))).toHaveLength(1);
  });

  it('hold stops at the end with the end value; stop removes the layer', () => {
    const hold = setup(sceneOf(director('d')));
    hold.play(true);
    for (let i = 0; i < 15; i++) hold.run();
    expect(timelineCoreState(hold.core)).toMatchObject({ seconds: 1, playing: false });
    expect(hold.x()).toBeCloseTo(10);
    const stop = setup(sceneOf(director('d', { wrap: 'stop' })));
    stop.play(true);
    for (let i = 0; i < 15; i++) stop.run();
    expect(stop.x()).toBe(5);
    // play again from the end: from 0, the layer back
    expect(setTimelineCoreTransport(stop.core, true)).toBe(true);
    stop.run();
    expect(stop.x()).toBe(0);
  });

  it('playOnAwake false: Play holds at 0 until the transport plays', () => {
    const t = setup(sceneOf(director('d', { playOnAwake: false })));
    t.play(true);
    t.run();
    t.run();
    expect(timelineCoreState(t.core)).toMatchObject({ seconds: 0, playing: false });
    expect(t.x()).toBe(0);
    setTimelineCoreTransport(t.core, true);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.1);
    setTimelineCoreTransport(t.core, false);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.1);
    expect(t.log.filter((l) => l.startsWith('onTimeline')).at(-1)).toBe('onTimeline 0.10'); // paused: onTimeline still runs
  });

  it('Panic Safe: the evaluation keeps running without the project onTimeline', () => {
    const t = setup(sceneOf(director('d')));
    holdProjectScriptRunner(t.runner, true);
    t.play(true);
    t.run();
    t.run();
    expect(t.x()).toBeCloseTo(1);
    expect(t.log).toEqual([]);
  });

  it('the director disabled / removed: layer and clock gone; back again: from the start', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    t.run();
    t.s.scene = sceneOf(director('d', { enabled: false }));
    t.run();
    expect(t.x()).toBe(5);
    expect(timelineCoreState(t.core).director).toBeNull();
    t.s.scene = sceneOf(director('d'));
    t.run();
    expect(seconds(t.core)).toBe(0);
  });

  it('a renamed timeline restarts at 0', () => {
    const t = setup(sceneOf(director('d')), snap(1, ok('intro'), ok('outro')));
    t.play(true);
    t.run();
    t.run();
    t.run();
    t.s.scene = sceneOf(director('d', { timeline: 'outro' }));
    t.run();
    expect(seconds(t.core)).toBe(0);
  });
});

describe('TL08: files and bindings', () => {
  it('a new snapshot rebinds (keeps the clock); an older one is dropped', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    t.run();
    t.run();
    const longer = asset(2000);
    expect(setTimelineSnapshot(t.core, snap(2, ok('intro', longer)))).toBe(true);
    expect(setTimelineSnapshot(t.core, snap(1, ok('intro')))).toBe(false);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.2);
    expect(t.core.asset).toBe(longer);
  });

  it('a missing / bad file and an unresolved binding warn once, never throw', () => {
    const t = setup(
      sceneOf(director('d')),
      snap(1, { name: 'intro', status: 'bad', problems: ['not JSON'], kept: true }),
    );
    t.play(true);
    t.run();
    t.run();
    expect(t.warnings).toHaveLength(1);
    expect(t.warnings[0]).toMatch(/unusable \(not JSON\)/);
    expect(t.x()).toBe(5);

    const a = asset();
    (a.tracks[0] as { binding: string }).binding = 'Nobody';
    setTimelineSnapshot(t.core, snap(2, ok('intro', a)));
    t.run();
    t.run();
    expect(t.warnings.filter((w) => w.includes('"Nobody"'))).toHaveLength(1);

    setTimelineSnapshot(t.core, snap(3));
    t.run();
    t.run();
    expect(t.warnings.filter((w) => w.includes('has no file'))).toHaveLength(1);
  });
});

describe('TL08: Edit Preview (A1-5)', () => {
  it('on applies the layer at the playhead; off restores the authored values', () => {
    const t = setup(sceneOf(director('d')));
    seekTimelineCore(t.core, 300); // the Edit playhead before Preview
    setTimelineCorePreview(t.core, true);
    setPreviewScriptRunner(t.runner, true);
    t.run();
    t.run();
    expect(timelineCoreState(t.core)).toMatchObject({
      seconds: 0.3,
      playing: false,
      previewing: true,
    });
    expect(t.x()).toBeCloseTo(3);
    // onTimeline only for previewInEdit definitions
    expect(t.log).toEqual(['onTimeline 0.30', 'onTimeline 0.30']);
    setTimelineCorePreview(t.core, false);
    setPreviewScriptRunner(t.runner, false);
    expect(t.x()).toBe(5);
  });

  it('seek / play / pause in Preview; the playhead is kept across Play', () => {
    const t = setup(sceneOf(director('d')));
    setTimelineCorePreview(t.core, true);
    setPreviewScriptRunner(t.runner, true);
    t.run();
    const c = seekTimelineCore(t.core, 600);
    seekScriptRunner(t.runner, c!);
    expect(t.log.at(-1)).toBe('onSeek 0.60');
    t.run();
    expect(t.x()).toBeCloseTo(6);
    setTimelineCoreTransport(t.core, true);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.7);
    setTimelineCoreTransport(t.core, false);
    t.play(true);
    t.run();
    expect(seconds(t.core)).toBe(0); // Play starts at 0
    t.play(false);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.7); // Edit: the Preview playhead
    expect(t.x()).toBeCloseTo(7);
  });
});

describe('TL13: the live scene carries the timeline for a mirror revision', () => {
  it('settled once a frame evaluated that revision; nothing evaluated: always', () => {
    const t = setup(sceneOf(director('d')));
    expect(timelineCoreSettled(t.core, 9)).toBe(true); // Edit, no Preview
    t.play(true);
    // RF1: Play is not settled until its first frame evaluated (the layer is not applied yet)
    expect(timelineCoreSettled(t.core, 7)).toBe(false);
    t.run(); // evaluated at mirror seq 7
    expect(timelineCoreSettled(t.core, 7)).toBe(true);
    expect(timelineCoreSettled(t.core, 6)).toBe(true);
    expect(timelineCoreSettled(t.core, 8)).toBe(false); // a newer revision in flight
    expect(timelineCoreSettled(t.core, null)).toBe(true);
    t.play(false);
    expect(timelineCoreSettled(t.core, 8)).toBe(true);
  });
});

describe('RF1: Play / Preview start, seek without a clock', () => {
  it('not settled right after Play / Preview on until a frame evaluated; no director: settled after it', () => {
    const t = setup(sceneOf(director('d')));
    setTimelineCorePreview(t.core, true);
    setPreviewScriptRunner(t.runner, true);
    expect(timelineCoreSettled(t.core, 7)).toBe(false);
    t.run();
    expect(timelineCoreSettled(t.core, 7)).toBe(true);
    const none = setup(sceneOf());
    none.play(true);
    expect(timelineCoreSettled(none.core, 7)).toBe(false);
    none.run(); // no director: nothing to wait for from now on
    expect(timelineCoreSettled(none.core, 8)).toBe(true);
  });

  it('a seek in Play before the clock exists starts the clock there', () => {
    const t = setup(sceneOf(director('d')));
    t.play(true);
    expect(seekTimelineCore(t.core, 500)).toBeNull();
    t.run();
    expect(seconds(t.core)).toBe(0.5);
    expect(t.x()).toBeCloseTo(5);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.6);
    // Stop / Play again: the old seek is gone
    t.play(false);
    t.play(true);
    t.run();
    expect(seconds(t.core)).toBe(0);
  });

  it('a seek without a clock is clamped to the duration (the scene names the director)', () => {
    const t = setup(sceneOf(director('d')));
    seekTimelineCore(t.core, 1e300, t.s.scene);
    expect(timelineCoreState(t.core).tick).toBe(1000);
    seekTimelineCore(t.core, -5, t.s.scene);
    expect(timelineCoreState(t.core).tick).toBe(0);
  });
});
