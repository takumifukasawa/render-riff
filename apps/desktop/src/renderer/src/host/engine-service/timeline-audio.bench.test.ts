import { describe, expect, it } from 'vitest';
import { createModuleRegistry, createScriptRunner, type Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { TimelineSnapshot } from '../../../../shared/timeline-files';
import {
  createTimelineCore,
  evaluateTimelineCore,
  mainTimelineDirector,
  setTimelineCorePlaying,
  setTimelineSnapshot,
  timelineCoreFired,
} from './timeline-core';
import { fakeAudioContext } from './timeline-audio-fake';
import {
  createTimelineAudio,
  reconcileTimelineAudio,
  type AudioBufferLike,
  type AudioContextLike,
} from './timeline-audio';

/**
 * CA8b bench (decision 0037 §9 "Audio clock"): a playing frame on the audio clock with 1000 markers
 * reads the output timestamp once, and the per-frame reconciliation finds nothing changed: no new
 * source or gain node, no gain ramp. The whole frame (core evaluation with the marker pass + the
 * reconciliation) stays within the marker-pass budget of 0.05 ms (the same threshold as the CA1
 * benches; best of 9 runs).
 */
declare const process: { stdout: { write(s: string): void } };

const RES = 24_000;
const SECONDS = 300;
const MARKERS = 1000;

function benchAsset(): TimelineAsset {
  const duration = RES * SECONDS;
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: RES,
    displayRate: { num: 60, den: 1 },
    evaluation: 'subFrame',
    duration,
    audio: { file: 'audio/song.wav' },
    tracks: [
      {
        kind: 'event',
        id: 'ev',
        binding: 'Cube',
        markers: Array.from({ length: MARKERS }, (_, i) => ({
          id: `m${i}`,
          tick: Math.floor((i * duration) / MARKERS),
          event: 'hit',
        })),
      },
    ],
  } as TimelineAsset;
}

const scene = {
  version: 7,
  entities: [
    testEntity({ id: 'cube', name: 'Cube' }),
    testEntity({
      id: 'dir',
      name: 'Director',
      components: [
        {
          id: 'd',
          type: 'timelineDirector',
          data: { timeline: 'song', playOnAwake: true, wrap: 'hold' },
        },
      ],
    }),
  ],
} as Scene;

describe('audio clock bench (0037 §9)', () => {
  it('1000 markers, playing on the audio clock: one output timestamp per frame, nothing restarted, <= 0.05 ms per frame', async () => {
    const f = fakeAudioContext(true);
    let timestamps = 0;
    const read = f.ctx.getOutputTimestamp.bind(f.ctx);
    f.ctx.getOutputTimestamp = () => {
      timestamps++;
      return read();
    };
    let now = 0;
    const buffer: AudioBufferLike = { duration: SECONDS };
    const a = createTimelineAudio({
      createContext: () => f.ctx as unknown as AudioContextLike,
      now: () => now,
      fetchBytes: () => Promise.resolve(new ArrayBuffer(4)),
      decode: () => Promise.resolve(buffer),
      urlOf: (file) => `rr-audio://project/${file}`,
      background: true,
      warn: () => undefined,
    });
    const runner = createScriptRunner({ registry: createModuleRegistry() });
    const core = createTimelineCore(runner.timelineStack, () => {}, null, a.clockSource);
    setTimelineSnapshot(core, {
      seq: 1,
      timelines: [{ name: 'song', status: 'ok', timeline: benchAsset() }],
    } as TimelineSnapshot);
    setTimelineCorePlaying(core, true);
    const dt = 1 / 60;
    let fired = 0;
    const frame = (): void => {
      f.ctx.currentTime += dt;
      now += dt * 1000;
      f.ctx.ts = { contextTime: Math.max(0, f.ctx.currentTime - 0.02), performanceTime: now };
      evaluateTimelineCore(core, scene, dt, 1);
      reconcileTimelineAudio(a, core);
      fired += timelineCoreFired(core).length;
    };
    frame(); // binds, starts the decode
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 60; i++) frame(); // anchored, past the start hold
    expect(mainTimelineDirector(core)!.clock).toMatchObject({ playing: true });
    expect(f.sources.length).toBe(1);

    const sources = f.sources.length;
    const ramps = f.sources[0]!.gain!.ramps.length;
    // hold: the stop at the timeline's end is scheduled with the start
    const stopAt = f.sources[0]!.stoppedAt;
    for (let i = 0; i < 3000; i++) frame(); // warm up (JIT): 50 s of the 300 s timeline
    let ms = Infinity;
    let frames = 0;
    timestamps = 0;
    for (let run = 0; run < 9; run++) {
      const t0 = performance.now();
      for (let i = 0; i < 500; i++) frame();
      frames += 500;
      ms = Math.min(ms, (performance.now() - t0) / 500);
    }
    process.stdout.write(
      `CA8b audio clock bench: ${(ms * 1000).toFixed(2)} us/frame, ${fired} markers fired\n`,
    );
    // still inside the timeline (no wrap / end restart), the clock is the audio one
    expect(mainTimelineDirector(core)!.clock!.tick).toBeLessThan(RES * SECONDS);
    expect(fired).toBeGreaterThan(100);
    expect(timestamps).toBe(frames);
    expect(f.sources.length).toBe(sources);
    expect(f.sources[0]!.stoppedAt).toBe(stopAt);
    expect(stopAt ?? Infinity).toBeGreaterThan(f.ctx.currentTime);
    expect(f.sources[0]!.gain!.ramps.length).toBe(ramps);
    expect(ms).toBeLessThan(0.05);
  });
});
