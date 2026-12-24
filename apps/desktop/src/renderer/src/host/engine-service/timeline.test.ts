import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTimelineStack,
  type RunnerFrame,
  type Scene,
  type TimelineEvaluator,
} from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { HostClient } from '../render-host';
import type { EngineContext } from './context';
import { setTimelineSnapshot, timelineCoreFired } from './timeline-core';
import {
  createTimelineAudio,
  START_LEAD,
  type AudioContextLike,
  type TimelineAudio,
} from './timeline-audio';
import { fakeAudioContext } from './timeline-audio-fake';
import { createTimeline, seekTick, type TimelineDeps } from './timeline';
import { createTimelineParamPort } from './timeline-params';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  registerParamSet,
  resolveParam,
} from '@render-riff/params';
import {
  playTimeline,
  previewTimeline,
  type TimelineTransport,
} from '../../api/timeline-transport';
import type { TimelineStateEvent } from '../protocol';
import { isApiError } from '../../../../shared/api/protocol';

// RF1: the host frame loop is driven by hand (no requestAnimationFrame here)
vi.mock('../render-host', () => ({
  addClientRenderHost: (h: { clients: HostClient[] }, c: HostClient) => {
    h.clients.push(c);
    h.clients.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    return () => void h.clients.splice(h.clients.indexOf(c), 1);
  },
  setTimelineRenderHost: () => {},
}));

describe('TL08: timeline.seek target', () => {
  it('tick first, then frame, then seconds; null without a timeline', () => {
    const none = { asset: null, bound: null };
    expect(seekTick(none, { seconds: 1 })).toBeNull();
    expect(seekTick(none, { tick: 5 })).toBe(5);
    expect(seekTick(null, { tick: 5 })).toBe(5);
    const d = {
      asset: { tickResolution: 1000 },
      bound: { ticksPerFrame: 100 },
    } as unknown as Parameters<typeof seekTick>[0];
    expect(seekTick(d, { frame: 3, seconds: 9 })).toBe(300);
    expect(seekTick(d, { seconds: 0.5 })).toBe(500);
    expect(seekTick(d, { seconds: Number.NaN })).toBeNull();
  });
});

/** 1 s timeline at 1000 ticks/s, 10 frames/s, no tracks. */
const asset = (): TimelineAsset =>
  ({
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 1000,
    tracks: [],
  }) as unknown as TimelineAsset;

const scene = {
  version: 8,
  entities: [
    testEntity({
      id: 'dir',
      name: 'Director',
      components: [
        {
          id: 'd',
          type: 'timelineDirector',
          data: { timeline: 'intro', playOnAwake: true, wrap: 'hold' },
        },
      ],
    }),
  ],
} as Scene;

/** The feature over fakes: `frame()` runs one host frame like the app (pre hook, runner, post hook). */
function setup(timeline: TimelineAsset = asset(), audio: TimelineAudio | null = null) {
  const emitted: { type: string; message?: string }[] = [];
  const connects: (() => void)[] = [];
  const postRegistry = createParamRegistry();
  const post = createParamSet(
    defineParams('bloom', [{ id: 'k', label: 'k', type: 'float', default: 1 }]),
  );
  registerParamSet(postRegistry, post);
  const panic = createParamSet(
    defineParams('panic', [
      { id: 'mode', label: 'm', type: 'enum', default: 'off', options: ['off', 'on'] },
    ]),
  );
  const host = {
    clients: [] as HostClient[],
    post: { registry: postRegistry, passes: { revision: 0 } },
    panic: { set: panic },
  };
  const ctx = {
    timelineParams: createTimelineParamPort(),
    runtime: null as { resolveParam?: (id: string) => ReturnType<typeof resolveParam> } | null,
    endpoint: {
      emit: (e: { type: string; message?: string }) => void emitted.push(e),
      onCommand: () => {},
      handle: () => {},
      onConnect: (cb: () => void) => void connects.push(cb),
    },
    playing: false,
    sceneMirror: { scene, seq: 7 },
  };
  let evaluate: TimelineEvaluator | null = null;
  let preview = false;
  const seeks: number[] = [];
  // a copy of each frame's answer (the evaluator reuses one object); `raw` keeps the objects
  const results: ({ seeked?: boolean } | null)[] = [];
  const raw: (object | null)[] = [];
  const stack = createTimelineStack();
  const scripts = {
    timelineStack: () => stack,
    setTimelineEvaluator: (e: TimelineEvaluator | null) => void (evaluate = e),
    setPreview: (on: boolean) => void (preview = on),
    seekTimeline: (c: { tick: number }) => void seeks.push(c.tick),
    setStampSource: () => {},
  };
  const f = createTimeline(
    ctx as unknown as EngineContext,
    {
      host,
      scripts,
      now: () => Date.now(),
      audio,
    } as unknown as TimelineDeps,
  );
  setTimelineSnapshot(f.core, {
    seq: 1,
    timelines: [{ name: 'intro', status: 'ok', timeline }],
  });
  const rf: RunnerFrame = { time: 0, dt: 0.1, steps: 0, fixedDt: 1 / 60 };
  const frame = () => {
    const [pre, post] = host.clients;
    pre!.frame!({} as never);
    // the runner: Play every frame, Edit only with Preview on
    if (ctx.playing || preview) {
      const r = evaluate?.({} as never, rf) ?? null;
      raw.push(r);
      results.push(r ? { ...r } : null);
    }
    post!.frame!({} as never);
  };
  return { f, ctx, frame, emitted, connects, seeks, results, raw, post, panic };
}

describe('TL18: the param write port resolves host post params, panic and the stage-3 view', () => {
  it('post / panic / the open view; re-resolves when the view opens or closes', () => {
    const t = setup();
    const port = t.ctx.timelineParams;
    expect(port.resolve!('bloom.k')?.set).toBe(t.post);
    expect(port.resolve!('panic.mode')).toEqual({ set: t.panic, param: 'mode' });
    expect(port.resolve!('panic.nope')).toBeNull();
    expect(port.resolve!('lighting.sun')).toBeNull();
    const view = createParamRegistry();
    const lighting = createParamSet(
      defineParams('lighting', [{ id: 'sun', label: 's', type: 'float', default: 0 }]),
    );
    registerParamSet(view, lighting);
    const before = port.resolveKey();
    t.ctx.runtime = { resolveParam: (id) => resolveParam(view, id) };
    expect(port.resolveKey()).not.toBe(before);
    expect(port.resolve!('lighting.sun')?.set).toBe(lighting);
  });
});

/** Whether `p` settles within the microtask queue (no timers). */
async function settledNow(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return done;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RK2 L8: a frame seek right after Preview turns on (before the first evaluation)', () => {
  it('lands on the frame: the asset gives the ticks per frame before the timeline is bound', async () => {
    const t = setup();
    t.f.setPreview(true);
    // nothing evaluated yet: no bound timeline, state frame 0 / seq null
    const p = t.f.seek({ frame: 5 });
    t.frame();
    const s = await p;
    expect(s).toMatchObject({ tick: 500, frame: 5, seq: expect.any(Number) });
    expect(t.f.state()).toMatchObject({ tick: 500, frame: 5 });
  });

  it('seekTick computes a frame from the asset when nothing is bound', () => {
    const d = { asset: { tickResolution: 1000, displayRate: { num: 10, den: 1 } }, bound: null };
    expect(seekTick(d as unknown as Parameters<typeof seekTick>[0], { frame: 3 })).toBe(300);
  });
});

describe('RF1: timeline.seek across a Play / Stop transition', () => {
  it('a seek right after Play (Edit Preview clock still there) lands on the Play clock', async () => {
    const t = setup();
    t.f.setPreview(true);
    t.frame();
    t.ctx.playing = true; // Play requested; the next frame has not run yet
    const p = t.f.seek({ tick: 500 });
    t.frame();
    expect((await p).tick).toBe(500);
    expect(t.f.state()).toMatchObject({ tick: 500, playing: true });
  });

  it('a seek right after Play (no clock yet) lands on the Play clock', async () => {
    const t = setup();
    t.ctx.playing = true;
    const p = t.f.seek({ tick: 500 });
    t.frame();
    expect((await p).tick).toBe(500);
    t.frame();
    expect(t.f.state().tick).toBeCloseTo(600);
  });

  it('a seek before the first Play frame reports seeked once; a plain Play does not', async () => {
    const t = setup();
    t.ctx.playing = true;
    const p = t.f.seek({ tick: 500 });
    t.frame();
    await p;
    t.frame();
    expect(t.results.map((r) => r?.seeked === true)).toEqual([true, false]);
    const u = setup();
    u.ctx.playing = true;
    u.frame();
    expect(u.results.map((r) => r?.seeked === true)).toEqual([false]);
  });

  it('a seek right after Stop moves the Edit playhead (not the dropped Play clock)', async () => {
    const t = setup();
    t.ctx.playing = true;
    t.frame();
    t.frame();
    t.ctx.playing = false; // Stop requested
    const p = t.f.seek({ tick: 600 });
    expect((await p).tick).toBe(600);
    expect(t.seeks).toEqual([]); // no onSeek for the Play clock being dropped
    t.frame();
    expect(t.f.state()).toMatchObject({ tick: 600, playing: false });
  });

  it('Play before its first frame is not settled (scene.get afterSeq waits for it)', () => {
    const t = setup();
    expect(t.f.settled(7)).toBe(true);
    t.ctx.playing = true;
    expect(t.f.settled(7)).toBe(false);
    t.frame();
    expect(t.f.settled(7)).toBe(true);
  });

  it('a seek past the end in Edit (no clock) is clamped to the duration', async () => {
    const t = setup();
    expect((await t.f.seek({ tick: 1e300 })).tick).toBe(1000);
    expect(t.f.state().tick).toBe(1000);
  });
});

describe('RF1: Edit Preview off releases the waiters; Preview shows in the app Console', () => {
  it('a pending seek resolves when Preview goes off (not after the 1 s timeout)', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.f.setPreview(true);
    t.frame();
    const p = t.f.seek({ tick: 300 });
    const w = t.f.whenEvaluated();
    t.f.setPreview(false);
    expect(await settledNow(p)).toBe(true);
    expect(await settledNow(w)).toBe(true);
  });

  it('Preview on / off goes to the app Console once per change', () => {
    const t = setup();
    t.f.setPreview(true);
    t.f.setPreview(true);
    t.f.setPreview(false);
    const lines = t.emitted.filter((e) => e.type === 'script.warn' && /Preview/.test(e.message!));
    expect(lines.map((e) => e.message)).toEqual([
      expect.stringMatching(/Edit Preview on/),
      expect.stringMatching(/Edit Preview off/),
    ]);
  });
});

describe('TL17: the transport names a director', () => {
  const two = {
    version: 8,
    entities: [
      testEntity({
        id: 'dir',
        name: 'Director',
        components: [
          { id: 'd', type: 'timelineDirector', data: { timeline: 'intro', wrap: 'hold' } },
          { id: 'd2', type: 'timelineDirector', data: { timeline: 'intro', wrap: 'hold' } },
        ],
      }),
    ],
  } as Scene;
  const d2 = { entity: 'dir', component: 'd2' };

  it('a seek on a director answers its state after the evaluating frame; no onSeek for a non-main one', async () => {
    const t = setup();
    t.ctx.sceneMirror.scene = two;
    t.ctx.playing = true;
    t.frame();
    const p = t.f.seek({ tick: 500, director: d2 });
    expect(await settledNow(p)).toBe(false);
    t.frame();
    expect(await p).toMatchObject({ director: { component: 'd2' }, tick: 500 });
    expect(t.seeks).toEqual([]); // onSeek is the main director's
    expect(t.f.state().tick).toBeCloseTo(100); // main untouched
    expect(t.f.setTransport(false, d2)).toBe(true);
    t.frame();
    expect(t.f.state(d2)).toMatchObject({ tick: 500, playing: false });
    expect(t.f.state().playing).toBe(true);
  });

  it('an unknown director: state director null; a seek answers at once', async () => {
    const t = setup();
    t.ctx.playing = true;
    t.frame();
    const nope = { entity: 'dir', component: 'nope' };
    expect(t.f.state(nope).director).toBeNull();
    expect(t.f.setTransport(true, nope)).toBe(false);
    const p = t.f.seek({ tick: 5, director: nope });
    expect(await settledNow(p)).toBe(true);
    expect((await p).director).toBeNull();
  });
});

/** The output's in-process transport over the feature (as api/output/timeline.ts). */
const transportOf = (f: ReturnType<typeof setup>['f']): TimelineTransport => ({
  state: (director) => Promise.resolve(f.state(director)),
  transport: (playing, director) => {
    f.setTransport(playing, director);
    return f.whenEvaluated();
  },
  setPreview: (on) => {
    f.setPreview(on);
    return f.whenEvaluated();
  },
  seek: (to) => f.seek(to),
});

/** Runs host frames until `p` settles (a transport answer waits for the evaluating frame). */
async function drive<T>(t: ReturnType<typeof setup>, p: Promise<T>): Promise<T> {
  for (let i = 0; i < 5 && !(await settledNow(p)); i++) t.frame();
  return p;
}

describe("RA1: Edit before any Play / Preview sees the scene's directors (A2 review F1 / F4)", () => {
  const d = { entity: 'dir', component: 'd' };
  const withD2 = {
    version: 8,
    entities: [
      testEntity({
        id: 'dir',
        name: 'Director',
        components: [
          { id: 'd', type: 'timelineDirector', data: { timeline: 'intro', wrap: 'hold' } },
          { id: 'd2', type: 'timelineDirector', data: { timeline: 'intro', wrap: 'hold' } },
        ],
      }),
    ],
  } as Scene;

  it("timeline.state names the scene's directors with no frame run yet", () => {
    const t = setup();
    expect(t.f.state().director).toMatchObject(d);
    expect(t.f.state(d).director).toMatchObject(d);
    // a director added in Edit shows at once
    t.ctx.sceneMirror.scene = withD2;
    expect(t.f.state({ entity: 'dir', component: 'd2' }).director).toMatchObject({
      component: 'd2',
    });
  });

  it("the director's Edit Preview toggle (timeline.preview {director}) works before any Play", async () => {
    const t = setup();
    const s = await drive(t, previewTimeline(transportOf(t.f), { on: true, director: d }));
    expect(s).toMatchObject({ director: d, previewing: true });
  });

  it('play {director} in Edit Preview; a director removed since the last frame is invalid', async () => {
    const t = setup();
    t.ctx.sceneMirror.scene = withD2;
    await drive(t, previewTimeline(transportOf(t.f), { on: true }));
    const d2 = { entity: 'dir', component: 'd2' };
    expect(await drive(t, playTimeline(transportOf(t.f), true, { director: d2 }))).toMatchObject({
      director: { component: 'd2' },
      playing: true,
    });
    t.ctx.sceneMirror.scene = scene; // d2 removed since the last frame
    const e = await playTimeline(transportOf(t.f), false, { director: d2 }).catch((x) => x);
    expect(isApiError(e) && e.apiError.code).toBe('invalid');
  });
});

/** The 1 s timeline with a param track holding bloom.k at 5 over the whole range. */
const paramAsset = (): TimelineAsset =>
  ({
    ...asset(),
    tracks: [
      {
        id: 'p',
        kind: 'param',
        param: 'bloom.k',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 1000,
            preExtrapolation: 'hold',
            postExtrapolation: 'hold',
            curves: [
              {
                keys: [
                  { tick: 0, value: 5, interpolation: 'linear' },
                  { tick: 1000, value: 5, interpolation: 'linear' },
                ],
              },
            ],
          },
        ],
      },
    ],
  }) as unknown as TimelineAsset;

describe('RA1: Play / Stop follow at once (A2 review F5)', () => {
  it('Stop releases the param holds before the next frame', () => {
    const t = setup(paramAsset());
    t.ctx.playing = true;
    t.frame();
    expect(getParam(t.post, 'k')).toBe(5);
    t.ctx.playing = false; // play.set Stop
    t.f.followPlaying();
    expect(getParam(t.post, 'k')).toBe(1);
  });

  it('Play with restart from Edit keeps the Edit playhead (Stop with restart too)', async () => {
    const t = setup();
    t.f.setPreview(true);
    t.frame();
    await drive(t, t.f.seek({ tick: 600 }));
    // play.set {playing: true, restart: true}: followPlaying, then the engine's restart
    t.ctx.playing = true;
    t.f.followPlaying();
    t.f.restart();
    t.frame();
    t.frame();
    expect(t.f.state().tick).toBeCloseTo(100); // Play from 0
    // play.set {playing: false, restart: true}
    t.ctx.playing = false;
    t.f.followPlaying();
    t.f.restart();
    t.frame();
    expect(t.f.state().tick).toBe(600); // the Edit Preview playhead
  });

  it('Restart in Edit Preview goes back to 0', async () => {
    const t = setup();
    t.f.setPreview(true);
    t.frame();
    await drive(t, t.f.seek({ tick: 600 }));
    t.f.restart();
    t.frame();
    expect(t.f.state().tick).toBe(0);
  });
});

describe('RA1: no allocation per evaluated frame (A2 review F6)', () => {
  it('the evaluator answers with one reused object', () => {
    const t = setup();
    t.ctx.playing = true;
    t.frame();
    t.frame();
    t.frame();
    expect(t.raw[0]).not.toBeNull();
    expect(t.raw[1]).toBe(t.raw[0]);
    expect(t.raw[2]).toBe(t.raw[0]);
  });
});

/** TB4: the `timeline.state` pushes of a setup. */
const pushes = (t: ReturnType<typeof setup>) =>
  t.emitted.filter((e) => e.type === 'timeline.state') as unknown as TimelineStateEvent[];

describe('TB4: timeline.state push (0029 §5)', () => {
  it('sends nothing while idle', () => {
    vi.useFakeTimers();
    const t = setup();
    t.frame(); // the first frame follows the scene's directors (the initial state)
    const n = pushes(t).length;
    expect(n).toBeLessThanOrEqual(2);
    for (let i = 0; i < 10; i++) t.frame();
    vi.advanceTimersByTime(2000);
    expect(pushes(t)).toHaveLength(n);
  });

  it('Preview on / transport / seek / Preview off each push at once; the payload follows 0029', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const t = setup();
    t.f.setPreview(true);
    expect(pushes(t)).toHaveLength(1);
    expect(pushes(t)[0]).toMatchObject({ previewing: true, playing: false, at: 1_000_000 });
    t.frame(); // the clock exists (paused: Edit Preview starts paused)
    t.f.setTransport(true);
    const afterFrame = pushes(t).at(-1)!;
    expect(afterFrame.playing).toBe(true);
    expect(afterFrame.directors).toEqual([
      expect.objectContaining({
        entity: 'dir',
        component: 'd',
        timeline: 'intro',
        playing: true,
        wrap: 'hold',
        duration: 1000,
        tickResolution: 1000,
      }),
    ]);
    const n = pushes(t).length;
    t.f.setTransport(false);
    expect(pushes(t)).toHaveLength(n + 1);
    expect(pushes(t).at(-1)).toMatchObject({ playing: false });
    void t.f.seek({ tick: 400 });
    expect(pushes(t)).toHaveLength(n + 2);
    expect(pushes(t).at(-1)!.directors[0]!.tick).toBe(400);
    t.f.setPreview(false);
    expect(pushes(t)).toHaveLength(n + 3);
    expect(pushes(t).at(-1)).toMatchObject({ previewing: false, playing: false });
    // idle again
    vi.advanceTimersByTime(2000);
    t.frame();
    expect(pushes(t)).toHaveLength(n + 3);
  });

  it('every 250 ms while a clock runs, none once it stops; frames alone do not push', () => {
    vi.useFakeTimers({ now: 5000 });
    const t = setup({ ...asset(), duration: 100_000 } as TimelineAsset);
    t.ctx.playing = true;
    t.frame();
    const n = pushes(t).length;
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) t.frame(); // a running tick is not a change
    expect(pushes(t)).toHaveLength(n);
    vi.advanceTimersByTime(250);
    expect(pushes(t)).toHaveLength(n + 1);
    vi.advanceTimersByTime(750);
    expect(pushes(t)).toHaveLength(n + 4);
    expect(pushes(t).at(-1)!.at).toBe(5000 + 1000);
    t.f.setTransport(false); // pause: one push, then silence
    const m = pushes(t).length;
    vi.advanceTimersByTime(2000);
    expect(pushes(t)).toHaveLength(m);
  });

  it('Play / Stop push; a clock that ends under hold pushes once (playing false)', () => {
    vi.useFakeTimers();
    const t = setup();
    t.ctx.playing = true;
    t.frame();
    for (let i = 0; i < 12; i++) t.frame(); // dt 0.1 s each: past the 1 s end
    const last = pushes(t).at(-1)!;
    expect(last.directors[0]).toMatchObject({ playing: false, tick: 1000 });
    const n = pushes(t).length;
    vi.advanceTimersByTime(1000);
    expect(pushes(t)).toHaveLength(n);
    t.ctx.playing = false;
    t.frame();
    expect(pushes(t).length).toBeGreaterThan(n);
  });

  it('a new link gets the current state', () => {
    vi.useFakeTimers();
    const t = setup();
    t.f.setPreview(true);
    const n = pushes(t).length;
    for (const cb of t.connects) cb();
    expect(pushes(t)).toHaveLength(n + 1);
    expect(pushes(t).at(-1)!.previewing).toBe(true);
  });

  it('a seek in Edit without Preview moves the playhead in the event', () => {
    vi.useFakeTimers();
    const t = setup();
    t.f.state(); // follows the scene's directors
    void t.f.seek({ tick: 300 });
    expect(pushes(t).at(-1)).toMatchObject({ previewing: false, playing: false });
    expect(pushes(t).at(-1)!.directors[0]!.tick).toBe(300);
  });
});

/** 1 s at 1000 ticks/s with markers on the Director entity. */
const withMarkers = (ticks: number[], extra: Partial<TimelineAsset> = {}): TimelineAsset =>
  ({
    ...asset(),
    duration: 10_000,
    tracks: [
      {
        kind: 'event',
        id: 'ev',
        binding: 'Director',
        markers: ticks.map((tick) => ({ id: `m${tick}`, tick, event: 'hit' })),
      },
    ],
    ...extra,
  }) as unknown as TimelineAsset;

const firedTicks = (t: ReturnType<typeof setup>) => timelineCoreFired(t.f.core).map((e) => e.tick);

describe('CA4: a scrub holds the director (0037 §3.8, M2)', () => {
  it('30 scrub steps between playing frames fire nothing; the release resumes, armed at the last tick', async () => {
    const t = setup(withMarkers([0, 150, 450, 1200]));
    t.ctx.playing = true;
    t.frame(); // start frame: the marker at 0
    expect(firedTicks(t)).toEqual([0]);
    for (let i = 1; i <= 30; i++) {
      void t.f.seek({ tick: 15 * i, scrub: true });
      t.frame();
      expect(firedTicks(t)).toEqual([]);
      expect(t.f.state().playing).toBe(false);
    }
    expect(t.f.state().tick).toBe(450);
    void t.f.seek({ tick: 450, scrub: false });
    t.frame(); // evaluates the seek (no pass)
    expect(firedTicks(t)).toEqual([]);
    expect(t.f.state().playing).toBe(true);
    t.frame(); // [450, 550]: armed at the release tick
    expect(firedTicks(t)).toEqual([450]);
  });

  it('a paused director stays paused after the release; a one-shot seek while playing keeps playing', async () => {
    const t = setup(withMarkers([]));
    t.ctx.playing = true;
    t.frame();
    t.f.setTransport(false);
    void t.f.seek({ tick: 100, scrub: true });
    void t.f.seek({ tick: 200, scrub: false });
    t.frame();
    expect(t.f.state()).toMatchObject({ tick: 200, playing: false });
    t.f.setTransport(true);
    void t.f.seek({ tick: 300 });
    t.frame();
    expect(t.f.state()).toMatchObject({ tick: 300, playing: true });
  });
});

describe('CA4: the audio clock in the feature (0037 §3.3, §3.14)', () => {
  const flushAll = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  function audioSetup() {
    const fake = fakeAudioContext(true);
    let perf = 0;
    const audio = createTimelineAudio({
      createContext: () => fake.ctx as unknown as AudioContextLike,
      now: () => perf,
      fetchBytes: () => Promise.resolve(new ArrayBuffer(4)),
      decode: () => Promise.resolve({ duration: 30 }),
      urlOf: (file) => `rr-audio://project/${file}`,
      background: true,
      warn: () => {},
    });
    const t = setup(
      withMarkers([], { audio: { file: 'audio/a.wav' } } as Partial<TimelineAsset>),
      audio,
    );
    const at = (ctxTime: number) => {
      perf += (ctxTime - fake.ctx.currentTime) * 1000;
      fake.ctx.currentTime = ctxTime;
      fake.ctx.ts = { contextTime: ctxTime - 0.02, performanceTime: perf };
      vi.advanceTimersByTime(16);
    };
    return { ...t, fake, at };
  }

  it('the hold sends evalAt = evaluation + the hold left; clock / audio changes push at once', async () => {
    vi.useFakeTimers({ now: 10_000 });
    const t = audioSetup();
    t.ctx.playing = true;
    t.at(0.5);
    t.frame(); // binds, the decode starts, Play waits for it at tick 0
    expect(pushes(t).at(-1)!.directors[0]).toMatchObject({ audio: { state: 'loading' } });
    await flushAll();
    t.at(1);
    const n = pushes(t).length;
    t.frame(); // anchored at when = 1.01; heard 0.98: held 30 ms
    const held = pushes(t).at(-1)!;
    expect(pushes(t).length).toBeGreaterThan(n);
    expect(held.directors[0]).toMatchObject({
      tick: 0,
      clock: 'audio',
      audio: { state: 'silent', reason: 'background mode' },
    });
    expect(held.directors[0]!.evalAt).toBeCloseTo(held.at + (1 + START_LEAD - 0.98) * 1000, 6);
    expect(t.f.state()).toMatchObject({ clock: 'audio', audio: { state: 'silent' } });
    // the hold ends: one push with evalAt back at the evaluation
    t.at(1.2);
    t.frame();
    const after = pushes(t).at(-1)!;
    expect(after.directors[0]!.evalAt).toBe(after.at);
    expect(after.directors[0]!.tick).toBeGreaterThan(0);
    expect(t.fake.sources).toHaveLength(1);
    // Stop: the source fades; no clock
    t.ctx.playing = false;
    t.frame();
    expect(t.fake.sources[0]!.stoppedAt).not.toBeNull();
  });
});
