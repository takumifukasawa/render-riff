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
  resolveMaterialValues,
  sceneRegistry,
  type ComponentItem,
  timelineStackDrivenFields,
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
  mainTimelineDirector,
  restartTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  setTimelineSnapshot,
  timelineCoreDirector,
  timelineCoreSettled,
  timelineCoreStamp,
  timelineCoreState,
  type TimelineCore,
} from './timeline-core';
import { directorStampKey, selectionStampKey, STAMP_SEQ_KEY } from '../effective-values';

/** 1 s timeline at 1000 ticks/s, 10 frames/s: Cube x = 10 * seconds over [0, 1 s]. */
function asset(duration = 1000, channel = 0, from = 0, to = 10): TimelineAsset {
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
                channel,
                keys: [
                  { tick: 0, value: from, interpolation: 'linear' },
                  { tick: 1000, value: to, interpolation: 'linear' },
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
    version: 8,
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
  const core = createTimelineCore(runner.timelineStack, (m) => warnings.push(m));
  setTimelineSnapshot(core, files);
  const mirror = { seq: 7 };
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
    const clock = evaluateTimelineCore(core, s.scene, f.dt, mirror.seq);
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
  const y = () => effectiveScriptRunner(runner, s.scene).entities[0]!.transform.t[1];
  const play = (on: boolean) => {
    setTimelineCorePlaying(core, on);
    setPlayingScriptRunner(runner, on);
  };
  return { core, runner, warnings, log, run, x, y, play, s, mirror };
}

const seconds = (core: TimelineCore) => timelineCoreState(core).seconds;

describe('TL08: main director', () => {
  it('the first enabled director in scene order is main; the others are listed', () => {
    const s = sceneOf(director('d0', { enabled: false }), director('d1'), director('d2'));
    expect(findTimelineDirectors(s).map((d) => d.component)).toEqual(['d1', 'd2']);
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
    const clock = seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), 500);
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
    expect(setTimelineCoreTransport(mainTimelineDirector(stop.core), true)).toBe(true);
    stop.run();
    expect(stop.x()).toBe(0);
  });

  it.each(['hold', 'stop'])('TF1: Play after a paused seek to the end starts over (%s)', (wrap) => {
    const t = setup(sceneOf(director('d', { wrap, playOnAwake: false })));
    t.play(true);
    t.run();
    const d = mainTimelineDirector(t.core);
    seekTimelineCore(t.core, d, 1000);
    t.run();
    expect(seconds(t.core)).toBe(1);
    setTimelineCoreTransport(d, true);
    t.run();
    expect(seconds(t.core)).toBe(0);
    t.run();
    expect(timelineCoreState(t.core).playing).toBe(true);
    expect(seconds(t.core)).toBeCloseTo(0.1);
  });

  it('playOnAwake false: Play holds at 0 until the transport plays', () => {
    const t = setup(sceneOf(director('d', { playOnAwake: false })));
    t.play(true);
    t.run();
    t.run();
    expect(timelineCoreState(t.core)).toMatchObject({ seconds: 0, playing: false });
    expect(t.x()).toBe(0);
    setTimelineCoreTransport(mainTimelineDirector(t.core), true);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.1);
    setTimelineCoreTransport(mainTimelineDirector(t.core), false);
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
    expect(mainTimelineDirector(t.core)?.asset).toBe(longer);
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
    seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), 300); // the Edit playhead before Preview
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
    const c = seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), 600);
    seekScriptRunner(t.runner, c!);
    expect(t.log.at(-1)).toBe('onSeek 0.60');
    t.run();
    expect(t.x()).toBeCloseTo(6);
    setTimelineCoreTransport(mainTimelineDirector(t.core), true);
    t.run();
    expect(seconds(t.core)).toBeCloseTo(0.7);
    setTimelineCoreTransport(mainTimelineDirector(t.core), false);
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
    expect(seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), 500)).toBeNull();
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
    seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), 1e300);
    expect(timelineCoreState(t.core).tick).toBe(1000);
    seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene), -5);
    expect(timelineCoreState(t.core).tick).toBe(0);
  });
});

describe('TL17: several directors (A2-4)', () => {
  // intro: Cube x 0 -> 10; lift: Cube y 0 -> 20; over: Cube x 100 -> 200 (each over 1 s)
  const files = () =>
    snap(1, ok('intro'), ok('lift', asset(1000, 1, 0, 20)), ok('over', asset(1000, 0, 100, 200)));
  const dirOf = (_core: TimelineCore, component: string) => ({ entity: 'dir', component });
  const stateOf = (t: { core: TimelineCore; s: { scene: Scene } }, component: string) =>
    timelineCoreState(t.core, timelineCoreDirector(t.core, t.s.scene, dirOf(t.core, component)));

  it('every enabled director is evaluated with its own clock and layer', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.play(true);
    t.run();
    t.run();
    expect(t.x()).toBeCloseTo(1);
    expect(t.y()).toBeCloseTo(2);
    expect(t.runner.timelineStack.layers).toHaveLength(2);
    expect(stateOf(t, 'd2')).toMatchObject({
      director: { entity: 'dir', component: 'd2', timeline: 'lift' },
      seconds: expect.closeTo(0.1) as number,
    });
    expect(t.warnings).toEqual([]);
  });

  it('a field two directors write: the later in scene order wins, one warning at bind', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'over' })), files());
    t.play(true);
    t.run();
    t.run();
    t.run();
    expect(t.x()).toBeCloseTo(120);
    const w = t.warnings.filter((m) => m.includes('more than one Timeline Director'));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/transform\.t of cube .*dir\/d1, dir\/d2.*\(dir\/d2\) wins/);
    // the other order: d1 on top
    t.s.scene = sceneOf(director('d2', { timeline: 'over' }), director('d1'));
    t.run();
    expect(t.x()).toBeCloseTo(3);
  });

  it('main = the first enabled: ctx.timeline / onTimeline / state; disabling it makes the next main', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.play(true);
    t.run();
    seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene, dirOf(t.core, 'd2')), 500);
    t.run();
    // the main director's clock (0.1 s), not d2's (0.5 s)
    expect(t.log.filter((l) => l.startsWith('onTimeline')).at(-1)).toBe('onTimeline 0.10');
    expect(timelineCoreState(t.core).director?.component).toBe('d1');
    expect(t.y()).toBeCloseTo(10);
    t.s.scene = sceneOf(director('d1', { enabled: false }), director('d2', { timeline: 'lift' }));
    t.run();
    expect(timelineCoreState(t.core).director?.component).toBe('d2');
    expect(t.log.filter((l) => l.startsWith('onTimeline')).at(-1)).toBe('onTimeline 0.60'); // d2's clock kept, now main
    expect(t.x()).toBe(5); // d1's layer gone
  });

  it('disabling / removing one director drops only its layer and clock; a rename restarts only it', () => {
    const t = setup(
      sceneOf(director('d1'), director('d2', { timeline: 'lift' })),
      snap(1, ok('intro'), ok('lift', asset(1000, 1, 0, 20)), ok('lift2', asset(1000, 1, 0, 40))),
    );
    t.play(true);
    for (let i = 0; i < 4; i++) t.run(); // 0.3 s
    t.s.scene = sceneOf(director('d1'), director('d2', { timeline: 'lift', enabled: false }));
    t.run();
    expect(t.y()).toBe(1); // authored
    expect(t.x()).toBeCloseTo(4); // d1 kept running
    expect(t.runner.timelineStack.layers).toHaveLength(1);
    t.s.scene = sceneOf(director('d1'), director('d2', { timeline: 'lift' }));
    t.run();
    expect(stateOf(t, 'd2').seconds).toBe(0); // back: from the start
    expect(t.x()).toBeCloseTo(5);
    t.run();
    t.s.scene = sceneOf(director('d1'), director('d2', { timeline: 'lift2' }));
    t.run();
    expect(stateOf(t, 'd2').seconds).toBe(0); // renamed: restarts
    expect(t.x()).toBeCloseTo(7); // d1 not
    t.s.scene = sceneOf(director('d1'));
    t.run();
    expect(t.y()).toBe(1);
    expect(t.x()).toBeCloseTo(8);
  });

  it('transport and seek per director; the others keep going', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.play(true);
    t.run();
    const d2 = timelineCoreDirector(t.core, t.s.scene, dirOf(t.core, 'd2'));
    expect(setTimelineCoreTransport(d2, false)).toBe(true);
    t.run();
    t.run();
    expect(stateOf(t, 'd2')).toMatchObject({ seconds: 0, playing: false });
    expect(seconds(t.core)).toBeCloseTo(0.2);
    expect(seekTimelineCore(t.core, d2, 250)?.time).toBe(0.25);
    t.run();
    expect(t.y()).toBeCloseTo(5);
    expect(seconds(t.core)).toBeCloseTo(0.3);
    // an unknown director: no run
    expect(
      timelineCoreDirector(t.core, t.s.scene, { entity: 'dir', component: 'nope' }),
    ).toBeNull();
    expect(timelineCoreState(t.core, null).director).toBeNull();
  });

  it('Edit Preview evaluates every director; the held fields are the union of the layers', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    seekTimelineCore(t.core, timelineCoreDirector(t.core, t.s.scene, dirOf(t.core, 'd2')), 500);
    setTimelineCorePreview(t.core, true);
    setPreviewScriptRunner(t.runner, true);
    t.run();
    expect(t.x()).toBeCloseTo(0);
    expect(t.y()).toBeCloseTo(10);
    expect(timelineStackDrivenFields(t.runner.timelineStack, t.s.scene)).toEqual([
      { id: 'cube', fields: ['transform.t'] },
    ]);
    expect(t.runner.timelineStack.layers.every((l) => l.held.size === 1)).toBe(true);
  });

  it('steady state: the director list and the stack are not rebuilt per frame', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.play(true);
    t.run();
    const list = t.core.directors;
    const layers = t.runner.timelineStack.layers;
    t.run();
    t.run();
    expect(t.core.directors).toBe(list);
    expect(t.runner.timelineStack.layers).toBe(layers);
  });
});

describe('TBR2: the {director: tick} stamp (0031 D16)', () => {
  const files = () => snap(1, ok('intro'), ok('lift', asset(1000, 1, 0, 20)));
  const k1 = directorStampKey({ entity: 'dir', component: 'd1' });
  const k2 = directorStampKey({ entity: 'dir', component: 'd2' });

  it('null while nothing evaluates (Edit without Preview); each director at the tick it evaluated', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.run();
    expect(timelineCoreStamp(t.core, null)).toBeNull();
    t.play(true);
    t.run();
    t.run();
    expect(timelineCoreStamp(t.core, null)).toMatchObject({ [k1]: 100, [k2]: 100 });
  });

  it('a seek between frames does not change the stamp until a frame evaluates it', () => {
    const t = setup(sceneOf(director('d1'), director('d2', { timeline: 'lift' })), files());
    t.play(true);
    t.run();
    const before = timelineCoreStamp(t.core, null);
    seekTimelineCore(
      t.core,
      timelineCoreDirector(t.core, t.s.scene, { entity: 'dir', component: 'd2' }),
      500,
    );
    expect(timelineCoreStamp(t.core, before)).toBe(before);
    t.run();
    // the frame after a seek shows the sought tick (the clock does not step past it)
    expect(timelineCoreStamp(t.core, before)).toMatchObject({ [k1]: 100, [k2]: 500 });
  });

  it('the same object while no tick changed (no allocation on a paused frame); Preview at the Edit playhead', () => {
    const t = setup(sceneOf(director('d1')), files());
    setTimelineCorePreview(t.core, true);
    setPreviewScriptRunner(t.runner, true);
    t.run();
    seekTimelineCore(t.core, mainTimelineDirector(t.core), 300);
    t.run();
    const a = timelineCoreStamp(t.core, null);
    expect(a).toMatchObject({ [k1]: 300 });
    t.run();
    expect(timelineCoreStamp(t.core, a)).toBe(a);
    setTimelineCorePreview(t.core, false);
    expect(timelineCoreStamp(t.core, a)).toBeNull();
  });

  it('RR3 L2: carries the snapshot version and the primary selection; a new one is a new stamp', () => {
    const t = setup(sceneOf(director('d1')), files());
    t.play(true);
    t.run();
    const a = timelineCoreStamp(t.core, null, 'x')!;
    // RR4: the stamp names the mirror batch (one series with the editor's) the frame evaluated
    expect(a[STAMP_SEQ_KEY]).toBe(7);
    expect(a[selectionStampKey('x')]).toBe(1);
    expect(timelineCoreStamp(t.core, a, 'x')).toBe(a);
    const b = timelineCoreStamp(t.core, a, 'y')!;
    expect(b).not.toBe(a);
    expect(b[selectionStampKey('y')]).toBe(1);
    expect(selectionStampKey('x') in b).toBe(false);
    const none = timelineCoreStamp(t.core, b, null)!;
    expect(none).not.toBe(b);
    expect(Object.keys(none)).toHaveLength(2);
    // a new mirror batch (a timeline edit / snapshot) is built from on the next evaluating frame:
    // a new stamp then, not before
    t.mirror.seq = 8;
    expect(timelineCoreStamp(t.core, none, null)).toBe(none);
    t.run();
    const c = timelineCoreStamp(t.core, none, null)!;
    expect(c).not.toBe(none);
    expect(c[STAMP_SEQ_KEY]).toBe(8);
  });
});

describe('M2b-3: the materials of the meshes', () => {
  it('a declaration that arrives, and new file values, show while the director holds', () => {
    const declaration = {
      doc: null,
      params: [
        ...[{ name: 'tint', type: 'vec3' as const, default: [1, 0.5, 0], offset: 0, size: 3 }],
      ].map((p) => ({ ...p, min: null, max: null, unit: null, doc: '' })),
    };
    let revision = 1;
    let declarations = 1;
    let now: { values: ReturnType<typeof resolveMaterialValues> | null; declaration: unknown } = {
      values: null,
      declaration: null,
    };
    const tell = (values: Record<string, unknown>) => {
      if (now.declaration !== declaration) declarations++;
      now = { values: resolveMaterialValues(values, declaration), declaration };
      revision++;
    };
    sceneRegistry.materials = {
      revision: () => revision,
      declarations: () => declarations,
      of: () => now as never,
    };
    try {
      const a = asset(1000, 1, 9, 9);
      const curve = (a.tracks[0] as unknown as { clips: { curves: Record<string, unknown>[] }[] })
        .clips[0]!.curves[0]!;
      Object.assign(curve, { component: 'mesh', property: 'params.tint' });
      const scene = sceneOf(director('d', { playOnAwake: false }));
      scene.entities[0]!.components.push({ id: 'm', type: 'mesh', data: { material: 'a' } });
      const t = setup(scene, snap(1, ok('intro', a)));
      const tint = () =>
        effectiveScriptRunner(t.runner, t.s.scene).entities[0]!.components.find(
          (c) => c.id === 'm',
        )!.data['params'];
      t.play(true);
      t.run();
      // not known yet: only what the curve says
      expect(tint()).toEqual({ tint: [0, 9] });
      tell({});
      t.run();
      expect(tint()).toEqual({ tint: [1, 9, 0] });
      const { bound } = t.core.directors[0]!;
      tell({ tint: [2, 3, 4] });
      t.run();
      expect(tint()).toEqual({ tint: [2, 9, 4] });
      // F4R: a value is read when the layer composes: nothing is bound again for it
      expect(t.core.directors[0]!.bound).toBe(bound);
      expect(t.core.directors[0]!.bound!.fields[0]).toMatchObject({ size: 3 });
      expect(t.warnings).toEqual([]);
      t.play(false);
      expect(tint()).toBeUndefined();
    } finally {
      sceneRegistry.materials = null;
    }
  });
});
