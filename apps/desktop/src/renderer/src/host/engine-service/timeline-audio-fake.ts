/**
 * CA4: a fake `AudioContext` for the audio clock's tests (settable `currentTime`, `state`,
 * `outputLatency` and output timestamp; sources record their start / stop). Test code only.
 */
import type { BufferSourceLike, GainLike } from './timeline-audio';

export type FakeSource = BufferSourceLike & {
  startedAt: number | null;
  bufferOffset: number | null;
  stoppedAt: number | null;
  gain: FakeGain | null;
};
export type FakeGain = GainLike & { ramps: [number, number][] };

export function fakeAudioContext(sinkNone: boolean) {
  const sources: FakeSource[] = [];
  const ctx = {
    currentTime: 0,
    outputLatency: 0.02,
    state: 'running',
    destination: { dest: true },
    sinkNone,
    ts: { contextTime: 0, performanceTime: 0 },
    getOutputTimestamp() {
      return this.ts;
    },
    createGain(): FakeGain {
      let value = 1;
      const g: FakeGain = {
        ramps: [],
        gain: {
          // an AudioParam holds a float32
          get value() {
            return value;
          },
          set value(v: number) {
            value = Math.fround(v);
          },
          setValueAtTime: () => undefined,
          cancelScheduledValues: () => undefined,
          linearRampToValueAtTime: (v: number, t: number) => {
            g.ramps.push([v, t]);
            g.gain.value = v;
          },
        },
        connect: () => undefined,
        disconnect: () => undefined,
      };
      return g;
    },
    createBufferSource(): FakeSource {
      const s: FakeSource = {
        buffer: null,
        startedAt: null,
        bufferOffset: null,
        stoppedAt: null,
        gain: null,
        connect: (g: unknown) => {
          s.gain = g as FakeGain;
        },
        start: (when: number, offset?: number) => {
          s.startedAt = when;
          s.bufferOffset = offset ?? 0;
        },
        stop: (when?: number) => {
          s.stoppedAt = when ?? ctx.currentTime;
        },
      };
      sources.push(s);
      return s;
    },
    resumes: 0,
    resume() {
      this.resumes++;
      return Promise.resolve();
    },
  };
  return { ctx, sources };
}
