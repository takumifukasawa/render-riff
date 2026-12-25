import { describe, expect, it } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  type ComponentItem,
  type Scene,
} from '@render-riff/scene';
import type {
  TimelineAsset,
  TimelineAudio as AssetAudio,
  TimelineMarker,
} from '@render-riff/timeline';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { TimelineSnapshot } from '../../../../shared/timeline-files';
import {
  createTimelineCore,
  evaluateTimelineCore,
  mainTimelineDirector,
  restartTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  setTimelineSnapshot,
  takeTimelineCoreStartSeeked,
  timelineCoreFired,
  syncTimelineDirectors,
} from './timeline-core';
import { fakeAudioContext as fakeContext } from './timeline-audio-fake';
import {
  AUDIO_LOAD_WAIT_MS,
  AUDIO_RETRY_MS,
  createTimelineAudio,
  heardTime,
  reconcileTimelineAudio,
  setTimelineAudioMuted,
  setTimelineAudioOffset,
  START_LEAD,
  type AudioBufferLike,
  type AudioContextLike,
} from './timeline-audio';
import { sceneSnapshotTimelineMirror } from './timeline-mirror';

/** CA4 (decision 0037 §3, test plan C2): the audio clock over a fake AudioContext. */

const RES = 1000; // ticks per second

function asset(
  audio: AssetAudio | undefined,
  opts: { duration?: number; markers?: TimelineMarker[] } = {},
): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: RES,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: opts.duration ?? 4000,
    ...(audio ? { audio } : {}),
    tracks: [{ kind: 'event', id: 'ev', binding: 'Cube', markers: opts.markers ?? [] }],
  } as TimelineAsset;
}

const director = (id: string, data: Record<string, unknown> = {}): ComponentItem => ({
  id,
  type: 'timelineDirector',
  data: { timeline: 'song', playOnAwake: true, wrap: 'hold', ...data },
});

const scene = (...directors: ComponentItem[]): Scene =>
  ({
    version: 8,
    entities: [
      testEntity({ id: 'cube', name: 'Cube' }),
      testEntity({ id: 'dir', name: 'Director', components: directors }),
    ],
  }) as Scene;

const flush = () => new Promise((r) => setTimeout(r, 0));

type SetupOpts = {
  timeline?: TimelineAsset;
  scene?: Scene;
  background?: boolean;
  /** Decode by hand (`decodeNow`); default: decoded at once. */
  manualDecode?: boolean;
  decodeFails?: string;
  bufferSeconds?: number;
};

function setup(o: SetupOpts = {}) {
  let now = 0;
  const warnings: string[] = [];
  const f = fakeContext(o.background ?? false);
  const created: boolean[] = [];
  let pending: (() => void) | null = null;
  let fails = o.decodeFails;
  let decodes = 0;
  const buffer: AudioBufferLike = { duration: o.bufferSeconds ?? 10 };
  const a = createTimelineAudio({
    createContext: (bg) => {
      created.push(bg);
      return f.ctx as unknown as AudioContextLike;
    },
    now: () => now,
    fetchBytes: () => Promise.resolve(new ArrayBuffer(4)),
    decode: () =>
      (decodes++, fails)
        ? Promise.reject(new Error(fails))
        : o.manualDecode
          ? new Promise<AudioBufferLike>((r) => {
              pending = () => r(buffer);
            })
          : Promise.resolve(buffer),
    urlOf: (file) => `rr-audio://project/${file}`,
    background: o.background ?? false,
    warn: (m) => warnings.push(m),
  });
  const runner = createScriptRunner({ registry: createModuleRegistry() });
  const core = createTimelineCore(runner.timelineStack, () => {}, null, a.clockSource);
  let s = o.scene ?? scene(director('d'));
  const setTimeline = (t: TimelineAsset, seq = 1) =>
    setTimelineSnapshot(core, {
      seq,
      timelines: [{ name: 'song', status: 'ok', timeline: t }],
    } as TimelineSnapshot);
  setTimeline(o.timeline ?? asset({ file: 'audio/song.wav' }));
  /**
   * One frame at context time `ctxTime` (s; also the output timestamp: heard = ctxTime − 0.02
   * through the timestamp) and `now` (ms) moved by the same amount.
   */
  const frame = (ctxTime: number, dt = 1 / 60) => {
    const step = ctxTime - f.ctx.currentTime;
    f.ctx.currentTime = ctxTime;
    now += step * 1000;
    f.ctx.ts = { contextTime: Math.max(0, ctxTime - 0.02), performanceTime: now };
    evaluateTimelineCore(core, s, dt, 1);
    reconcileTimelineAudio(a, core);
    return mainTimelineDirector(core)!;
  };
  return {
    a,
    core,
    f,
    warnings,
    created,
    frame,
    setTimeline,
    setScene: (next: Scene) => {
      s = next;
    },
    setDecodeFails: (m: string | undefined) => {
      fails = m;
    },
    decodes: () => decodes,
    advanceNow: (ms: number) => {
      now += ms;
    },
    decodeNow: async () => {
      await flush(); // the fetch resolves, the decode is asked for
      pending?.();
      await flush();
    },
    fired: () => timelineCoreFired(core).map((e) => `${e.event}@${e.tick}`),
    // not faded out by a stop (a stop at the timeline's end is scheduled later)
    live: () =>
      f.sources.filter((x) => x.stoppedAt === null || x.stoppedAt > f.ctx.currentTime + 0.0051),
  };
}

/** Play, decode, first frame at context time 1: anchored at when = 1 + START_LEAD. */
async function playing(o: SetupOpts = {}) {
  const t = setup(o);
  setTimelineCorePlaying(t.core, true);
  t.frame(0.5); // binds, starts the decode (Play waits at tick 0)
  await flush();
  const d = t.frame(1);
  return { ...t, d, when: 1 + START_LEAD };
}

describe('heardTime (§3.2, measured rules)', () => {
  const ctx = (cur: number, ct: number, pt: number, lat = 0.03) =>
    ({
      currentTime: cur,
      outputLatency: lat,
      getOutputTimestamp: () => ({ contextTime: ct, performanceTime: pt }),
    }) as unknown as AudioContextLike;

  it('uses the output timestamp moved on by the time since it was taken', () => {
    expect(heardTime(ctx(2, 1.97, 1000), 1010)).toBeCloseTo(1.98, 9);
  });
  it('performanceTime 0, contextTime 0 (no output yet) or ahead of currentTime: currentTime − outputLatency', () => {
    expect(heardTime(ctx(2, 1.97, 0), 1010)).toBeCloseTo(1.97, 9);
    expect(heardTime(ctx(2, 0, 500), 1010)).toBeCloseTo(1.97, 9);
    expect(heardTime(ctx(2, 2.5, 1000), 1010)).toBeCloseTo(1.97, 9);
  });
  it('never ahead of currentTime; plus the A/V offset', () => {
    expect(heardTime(ctx(2, 1.99, 1000), 1500)).toBe(2);
    expect(heardTime(ctx(2, 1.97, 1000), 1010, 50)).toBeCloseTo(2.03, 9);
  });
});

describe('anchor and hold (§3.2, §3.3, M1)', () => {
  it('the source plays the start tick at when = currentTime + START_LEAD; T holds at tick0 until it is heard', async () => {
    const t = await playing();
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]).toMatchObject({ startedAt: t.when, bufferOffset: 0 });
    expect(t.d.clock!.tick).toBe(0);
    expect(t.d.clockKind).toBe('audio');
    expect(t.d.audio).toEqual({ state: 'ready' });
    // heard = ctx − 0.02 < when: held
    t.frame(1.02);
    expect(t.d.clock!.tick).toBe(0);
    expect(t.d.clock!.pass).toBe('none');
    expect(t.d.holdMs).toBeGreaterThan(0);
    // heard = when + 1 s: T = tick0 + res
    t.frame(t.when + 1 + 0.02);
    expect(t.d.clock!.tick).toBeCloseTo(RES, 6);
    expect(t.d.holdMs).toBe(0);
    expect(t.live()).toHaveLength(1); // one source for the whole play
  });

  it('pass none during the hold, then [tick0, T]: a marker at tick0 fires when heard, once', async () => {
    const t = await playing({
      timeline: asset(
        { file: 'audio/song.wav' },
        { markers: [{ id: 'm0', tick: 0, event: 'go' }] },
      ),
    });
    expect(t.fired()).toEqual([]);
    t.frame(1.02);
    expect(t.fired()).toEqual([]);
    t.frame(1.05);
    expect(t.d.clock!.passInclusive).toBe(true);
    expect(t.fired()).toEqual(['go@0']);
    t.frame(1.1);
    expect(t.fired()).toEqual([]);
  });

  it('T never decreases while playing (a rising output latency freezes it)', async () => {
    const t = await playing();
    t.frame(1.5);
    const before = t.d.clock!.tick;
    t.f.ctx.ts = { contextTime: 0, performanceTime: 0 }; // fallback formula
    t.f.ctx.outputLatency = 0.3;
    t.f.ctx.currentTime = 1.6; // heard 1.3 < 1.48
    evaluateTimelineCore(t.core, scene(director('d')), 1 / 60, 1);
    expect(t.d.clock!.tick).toBe(before);
  });

  it('buffer offset: a negative offset skips the intro; a positive one starts the buffer later', async () => {
    const neg = await playing({ timeline: asset({ file: 'audio/song.wav', offset: -2000 }) });
    expect(neg.live()[0]).toMatchObject({ startedAt: neg.when, bufferOffset: 2 });
    const pos = await playing({ timeline: asset({ file: 'audio/song.wav', offset: 500 }) });
    expect(pos.live()[0]).toMatchObject({ startedAt: pos.when + 0.5, bufferOffset: 0 });
    // the clock still runs on the context before the offset (D3)
    pos.frame(pos.when + 0.25 + 0.02);
    expect(pos.d.clockKind).toBe('audio');
    expect(pos.d.clock!.tick).toBeCloseTo(250, 6);
  });

  it('hold / stop: the source stops at the end of the timeline (longer audio is cut)', async () => {
    const t = await playing({ timeline: asset({ file: 'audio/song.wav' }, { duration: 3000 }) });
    expect(t.live()[0]!.stoppedAt).toBeCloseTo(t.when + 3, 9);
  });
});

describe('reconciliation (§3.6)', () => {
  it('pause stops the source; resume re-anchors at the current T (hold again, no jump)', async () => {
    const t = await playing();
    t.frame(1.52); // T = 500
    const tick = t.d.clock!.tick;
    setTimelineCoreTransport(t.d, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(t.live()).toHaveLength(0);
    t.frame(3);
    expect(t.d.clock!.tick).toBe(tick);
    setTimelineCoreTransport(t.d, true);
    t.frame(4);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]).toMatchObject({ startedAt: 4 + START_LEAD });
    expect(t.live()[0]!.bufferOffset).toBeCloseTo(tick / RES, 9);
    expect(t.d.clock!.tick).toBe(tick);
  });

  it('a one-shot seek while playing restarts the source once and arms [S, T]', async () => {
    const t = await playing({
      timeline: asset(
        { file: 'audio/song.wav' },
        { markers: [{ id: 'm', tick: 2000, event: 's' }] },
      ),
    });
    t.frame(1.5);
    seekTimelineCore(t.core, t.d, 2000);
    t.frame(1.6);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]).toMatchObject({ startedAt: 1.6 + START_LEAD, bufferOffset: 2 });
    expect(t.fired()).toEqual([]);
    t.frame(1.6 + START_LEAD + 0.05);
    expect(t.fired()).toEqual(['s@2000']);
  });

  it('Stop, Preview off, Restart, director removed: no clock or a new one = no stale source', async () => {
    const t = await playing();
    setTimelineCorePlaying(t.core, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(t.live()).toHaveLength(0);
    // Edit Preview plays audio too (D9), off stops it
    setTimelineCorePreview(t.core, true);
    t.frame(2);
    setTimelineCoreTransport(mainTimelineDirector(t.core), true);
    t.frame(2.1);
    expect(t.live()).toHaveLength(1);
    setTimelineCorePreview(t.core, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(t.live()).toHaveLength(0);
    // Restart: back to 0, one new source
    setTimelineCorePlaying(t.core, true);
    t.frame(3);
    t.frame(3.5);
    restartTimelineCore(t.core);
    const d = t.frame(3.6);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]).toMatchObject({ startedAt: 3.6 + START_LEAD, bufferOffset: 0 });
    expect(d.clock!.tick).toBe(0);
    // director disabled / removed
    t.setScene(scene(director('d', { enabled: false })));
    t.frame(3.7);
    expect(t.live()).toHaveLength(0);
    expect(t.a.dirs.size).toBe(0);
  });

  it('renamed timeline / file replaced / wrap stop end: the source follows', async () => {
    const t = await playing();
    t.frame(1.52);
    // file replaced during Play: re-anchored at the current T with the new file
    t.setTimeline(asset({ file: 'audio/other.wav' }), 2);
    t.frame(1.6);
    await flush();
    const d = t.frame(1.7);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.bufferOffset).toBeCloseTo(d.clock!.tick / RES, 9);
    // the timeline name points nowhere: no binding, no clock, no source
    t.setScene(scene(director('d', { timeline: 'gone' })));
    t.frame(1.8);
    expect(t.live()).toHaveLength(0);
  });

  it('Play-time edit of offset / duration re-anchors at the current T; volume / mute only move the gain', async () => {
    const t = await playing();
    t.frame(1.52);
    const n = t.f.sources.length;
    t.setTimeline(asset({ file: 'audio/song.wav', volume: 0.5 }), 2);
    t.frame(1.55);
    expect(t.f.sources.length).toBe(n);
    expect(t.live()[0]!.gain!.gain.value).toBe(0.5);
    setTimelineAudioMuted(t.a, t.d, true);
    expect(t.live()[0]!.gain!.gain.value).toBe(0);
    expect(t.d.audio).toEqual({ state: 'ready', muted: true });
    setTimelineAudioMuted(t.a, t.d, false);
    t.setTimeline(asset({ file: 'audio/song.wav', offset: 100, volume: 0.5 }), 3);
    const d = t.frame(1.6);
    expect(t.f.sources.length).toBe(n + 1);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.bufferOffset).toBeCloseTo((d.clock!.tick - 100) / RES, 9);
    t.setTimeline(
      asset({ file: 'audio/song.wav', offset: 100, volume: 0.5 }, { duration: 3000 }),
      4,
    );
    t.frame(1.7);
    expect(t.f.sources.length).toBe(n + 2);
  });

  it('TF1: a volume that is no float32 ramps once, not on every frame', async () => {
    const t = await playing();
    t.setTimeline(asset({ file: 'audio/song.wav', volume: 0.8 }), 2);
    for (let i = 1; i <= 5; i++) t.frame(1.5 + i / 60);
    const g = t.live()[0]!.gain!;
    expect(g.gain.value).toBeCloseTo(0.8, 6);
    expect(g.ramps).toHaveLength(1);
  });

  it('TF1: Mute stays when the director is disabled and enabled again', async () => {
    const t = await playing();
    setTimelineAudioMuted(t.a, t.d, true);
    t.setScene(scene(director('d', { enabled: false })));
    t.frame(1.6);
    expect(t.core.directors).toHaveLength(0);
    t.setScene(scene(director('d')));
    t.frame(1.7);
    await flush(); // no director named the file meanwhile: it is decoded again
    const d = t.frame(1.8);
    expect(d).not.toBe(t.d);
    expect(d.audio.muted).toBe(true);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.gain!.gain.value).toBe(0);
    // unmuted stays unmuted, too
    setTimelineAudioMuted(t.a, d, false);
    t.setScene(scene(director('d', { enabled: false })));
    t.frame(1.9);
    t.setScene(scene(director('d')));
    expect(t.frame(2).audio.muted).toBeUndefined();
  });

  it('TF1: another scene forgets the mutes; a resync of the same scene keeps them', async () => {
    const t = await playing();
    const link = (name: string, seq: number) =>
      sceneSnapshotTimelineMirror(t.core, { name, seq, source: 'editor' }, { seq });
    link('main', 1);
    setTimelineAudioMuted(t.a, t.d, true);
    link('main', 2);
    expect(t.frame(1.6).audio.muted).toBe(true);
    // a copy of the scene file has the same entity and component ids
    link('copy', 3);
    expect(t.d.audio.muted).toBeUndefined();
    expect(t.frame(1.7).audio.muted).toBeUndefined();
    expect(t.live()[0]!.gain!.gain.value).toBe(1);
    // also a mute kept for a director that is off when the scene goes
    setTimelineAudioMuted(t.a, t.d, true);
    t.setScene(scene(director('d', { enabled: false })));
    t.frame(1.8);
    link('main', 4);
    t.setScene(scene(director('d')));
    expect(t.frame(1.9).audio.muted).toBeUndefined();
  });

  it('a stopped source fades out over 5 ms', async () => {
    const t = await playing();
    const s = t.live()[0]!;
    setTimelineCoreTransport(t.d, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(s.stoppedAt).toBeCloseTo(1 + 0.005, 9);
    expect(s.gain!.ramps.at(-1)).toEqual([0, 1.005]);
  });

  it('a paused (held scrub) clock creates no source, however often it seeks', async () => {
    const t = await playing();
    setTimelineCoreTransport(t.d, false);
    const n = t.f.sources.length;
    for (let i = 0; i < 30; i++) {
      seekTimelineCore(t.core, t.d, 100 * i);
      t.frame(2 + i / 60);
    }
    expect(t.f.sources.length).toBe(n);
    expect(t.fired()).toEqual([]);
  });
});

describe('loop (§3.7)', () => {
  const loop = () => scene(director('d', { wrap: 'loop' }));

  it('the next period is scheduled 200 ms before the end at its exact context time', async () => {
    const t = await playing({
      scene: loop(),
      timeline: asset({ file: 'audio/song.wav' }, { duration: 2000 }),
    });
    const end = t.when + 2;
    expect(t.live()[0]!.stoppedAt).toBeCloseTo(end, 9);
    t.frame(end - 0.25);
    expect(t.f.sources).toHaveLength(1);
    t.frame(end - 0.15);
    expect(t.f.sources).toHaveLength(2);
    expect(t.f.sources[1]).toMatchObject({ bufferOffset: 0 });
    expect(t.f.sources[1]!.startedAt).toBeCloseTo(end, 9);
    expect(t.f.sources[1]!.stoppedAt).toBeCloseTo(end + 2, 9);
    // the clock wraps with the heard sound
    const d = t.frame(end + 0.1 + 0.02);
    expect(d.clock!.pass).toBe('wrap');
    expect(d.clock!.tick).toBeCloseTo(100, 6);
  });

  it('TF1: finished sources are dropped as the next period is scheduled', async () => {
    const t = await playing({
      scene: loop(),
      timeline: asset({ file: 'audio/song.wav' }, { duration: 1000 }),
    });
    for (let c = t.when; c < t.when + 30; c += 0.1) t.frame(c);
    expect(t.f.sources.length).toBeGreaterThan(29);
    expect(t.a.dirs.get(t.d)!.gen!.sources.length).toBeLessThanOrEqual(2);
    // the ones that still sound are stopped by a pause
    setTimelineCoreTransport(t.d, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(t.live()).toHaveLength(0);
  });

  it('a pause inside the look-ahead cancels the scheduled period', async () => {
    const t = await playing({
      scene: loop(),
      timeline: asset({ file: 'audio/song.wav' }, { duration: 2000 }),
    });
    t.frame(t.when + 2 - 0.1);
    expect(t.f.sources).toHaveLength(2);
    setTimelineCoreTransport(t.d, false);
    reconcileTimelineAudio(t.a, t.core);
    expect(
      t.f.sources.every((s) => s.stoppedAt !== null && s.stoppedAt <= t.f.ctx.currentTime + 0.005),
    ).toBe(true);
  });

  it('an end passed unscheduled (frame gap > 200 ms) starts at the computed position', async () => {
    const t = await playing({
      scene: loop(),
      timeline: asset({ file: 'audio/song.wav' }, { duration: 2000 }),
    });
    t.frame(t.when + 1.5);
    const d = t.frame(t.when + 2.3);
    expect(t.live()).toHaveLength(1);
    const s = t.live()[0]!;
    expect(s.startedAt).toBeCloseTo(t.when + 2.3 + START_LEAD, 9);
    expect(s.bufferOffset).toBeCloseTo(d.clock!.tick / RES, 9);
  });
});

describe('stall limit (§3.5, S1)', () => {
  it('a gap just below 1 s is one pass (markers fire, dt is the gap)', async () => {
    const t = await playing({
      timeline: asset(
        { file: 'audio/song.wav' },
        { markers: [{ id: 'm', tick: 500, event: 'x' }] },
      ),
    });
    t.frame(1.2);
    const d = t.frame(1.2 + 0.99);
    expect(d.clock!.dt).toBeCloseTo(0.99, 6);
    expect(t.fired()).toEqual(['x@500']);
    expect(t.warnings.some((w) => w.includes('skipped'))).toBe(false);
  });

  it('above 1 s it is a seek: onSeek, no events, dt 0, one Console line', async () => {
    const t = await playing({
      timeline: asset(
        { file: 'audio/song.wav' },
        { markers: [{ id: 'm', tick: 500, event: 'x' }] },
      ),
    });
    t.frame(1.2);
    takeTimelineCoreStartSeeked(t.core);
    const d = t.frame(1.2 + 1.5);
    expect(d.clock!.dt).toBe(0);
    expect(d.clock!.tick).toBeCloseTo(2700 - 1000 - 10 - 20, 6);
    expect(t.fired()).toEqual([]);
    expect(takeTimelineCoreStartSeeked(t.core)).toBe(true);
    expect(
      t.warnings.filter((w) => w.includes('timeline skipped 1.5 s (output stalled)')),
    ).toHaveLength(1);
    t.frame(2.8);
    expect(d.clock!.dt).toBeGreaterThan(0);
  });
});

describe('failures and fallback (§3.9)', () => {
  it('Play before the decode ends waits at the start tick up to 2 s, then runs accumulated', async () => {
    const t = setup({ manualDecode: true });
    setTimelineCorePlaying(t.core, true);
    let d = t.frame(0.1);
    expect(d.audio.state).toBe('loading');
    d = t.frame(1);
    expect(d.clock!.tick).toBe(0);
    expect(d.clockKind).toBe('audio');
    d = t.frame(0.1 + AUDIO_LOAD_WAIT_MS / 1000 + 0.05);
    expect(d.clockKind).toBe('accumulated');
    expect(d.clock!.tick).toBeGreaterThan(0);
    // decoded later: the source starts at the current T (no jump)
    await t.decodeNow();
    d = t.frame(2.3);
    const tick = d.clock!.tick;
    expect(d.clockKind).toBe('audio');
    expect(t.live()[0]!.bufferOffset).toBeCloseTo(tick / RES, 9);
  });

  it('decoded within the wait: starts at tick 0 with the sound', async () => {
    const t = setup({ manualDecode: true });
    setTimelineCorePlaying(t.core, true);
    t.frame(0.1);
    t.frame(1);
    await t.decodeNow();
    const d = t.frame(1.5);
    expect(t.live()[0]).toMatchObject({ startedAt: 1.5 + START_LEAD, bufferOffset: 0 });
    expect(d.clock!.tick).toBe(0);
  });

  it('decode failure: fallback with the reason, one warning, accumulated clock', async () => {
    const t = setup({ decodeFails: 'EncodingError: unable to decode' });
    setTimelineCorePlaying(t.core, true);
    t.frame(0.1);
    await flush();
    t.frame(0.2);
    const d = t.frame(0.3);
    expect(d.audio).toEqual({ state: 'fallback', reason: 'EncodingError: unable to decode' });
    expect(d.clockKind).toBe('accumulated');
    expect(d.clock!.tick).toBeGreaterThan(0);
    expect(t.warnings.filter((w) => w.includes('unable to decode'))).toHaveLength(1);
    expect(t.f.sources).toHaveLength(0);
  });

  it('F7: a failed decode is retried after the back-off, not on every frame', async () => {
    const t = setup({ decodeFails: 'EncodingError: unable to decode' });
    setTimelineCorePlaying(t.core, true);
    t.frame(0.1);
    await flush();
    t.frame(0.2);
    t.frame(0.3);
    expect(t.decodes()).toBe(1); // frames do not retry
    t.setDecodeFails(undefined);
    t.advanceNow(AUDIO_RETRY_MS + 1);
    t.frame(0.4); // retry starts
    await flush();
    expect(t.decodes()).toBe(2);
    t.frame(0.5);
    await flush();
    const d = t.frame(1);
    expect(d.audio.state).not.toBe('fallback');
    expect(d.clockKind).toBe('audio');
  });

  it('F3: a dropped clock (Stop) resets evalAt to 0 and the clock kind to accumulated', async () => {
    const t = await playing();
    expect(t.d.clockKind).toBe('audio');
    t.d.evalAt = 12345;
    setTimelineCorePlaying(t.core, false);
    const d = t.frame(1.2);
    expect(d.clockKind).toBe('accumulated');
    expect(d.evalAt).toBe(0);
  });

  it('longer than 20 min is refused with the reason', async () => {
    const t = await playing({ bufferSeconds: 21 * 60 });
    expect(t.d.audio.state).toBe('fallback');
    expect(t.d.audio.reason).toContain('longer than 20 min');
  });

  it('context suspended > 500 ms: accumulated from the current T; running again restarts at T (no jump)', async () => {
    const t = await playing();
    let d = t.frame(1.52);
    const at = d.clock!.tick;
    t.f.ctx.state = 'suspended';
    d = t.frame(1.52); // the context time stops with it
    t.advanceNow(300);
    evaluateTimelineCore(t.core, scene(director('d')), 0.3, 1);
    expect(d.clockKind).toBe('audio');
    expect(d.clock!.tick).toBeCloseTo(at, 6);
    t.advanceNow(300);
    evaluateTimelineCore(t.core, scene(director('d')), 0.05, 1);
    reconcileTimelineAudio(t.a, t.core);
    expect(d.clockKind).toBe('accumulated');
    expect(d.audio).toMatchObject({ state: 'fallback', reason: 'the audio context is suspended' });
    expect(d.clock!.tick).toBeCloseTo(at + 50, 6);
    expect(t.live()).toHaveLength(0);
    expect(t.f.ctx.resumes).toBeGreaterThan(0);
    const tick = d.clock!.tick;
    t.f.ctx.state = 'running';
    d = t.frame(1.6);
    expect(d.clockKind).toBe('audio');
    expect(d.clock!.tick).toBe(tick);
    expect(t.live()[0]!.bufferOffset).toBeCloseTo(tick / RES, 9);
  });

  it('a running context whose time does not advance (no device) falls back after 500 ms', async () => {
    const t = await playing();
    const d = t.frame(1.52);
    for (let i = 0; i < 40; i++) {
      t.advanceNow(16);
      evaluateTimelineCore(t.core, scene(director('d')), 0.016, 1);
    }
    expect(d.clockKind).toBe('accumulated');
    expect(d.audio.reason).toContain('does not advance');
  });

  it('a timeline without audio: accumulated, state none, no context', () => {
    const t = setup({ timeline: asset(undefined) });
    setTimelineCorePlaying(t.core, true);
    const d = t.frame(0.1);
    t.frame(0.2);
    expect(d.clockKind).toBe('accumulated');
    expect(d.audio).toEqual({ state: 'none' });
    expect(t.created).toEqual([]);
  });
});

describe('A/V offset, background (§3.10, §3.12)', () => {
  it('avOffsetMs is added to the heard time (picture shown late: the picture shows the later sound)', async () => {
    const t = await playing();
    setTimelineAudioOffset(t.a, 100);
    const d = t.frame(t.when + 1 + 0.02);
    expect(d.clock!.tick).toBeCloseTo(RES + 100, 6);
  });

  it('background: the context is made with the silent sink; state silent / background mode', async () => {
    const t = await playing({ background: true });
    expect(t.created).toEqual([true]);
    expect(t.d.audio).toEqual({ state: 'silent', reason: 'background mode' });
    expect(t.d.clockKind).toBe('audio');
  });

  it('the decode starts on bind, also in Edit without Preview', async () => {
    const t = setup();
    syncTimelineDirectors(t.core, scene(director('d')));
    reconcileTimelineAudio(t.a, t.core);
    expect(t.a.loads.size).toBe(1);
    expect(t.created).toEqual([false]);
  });
});
