import { describe, expect, it } from 'vitest';
import { explainInterval, explainOverVsyncs, summarizeVerdicts } from './frame-trace.mjs';

const V = 8.3;
/** A tick at rAF time t whose callback ran [t + 0.5, t + 0.5 + work]. */
const tk = (t, o = {}) => ({
  t,
  start: t + 0.5,
  end: t + 0.5 + (o.work ?? 2),
  gct: o.gct ?? 0.1,
  submit: o.submit ?? 0.2,
  gpuDone: o.gpuDone === undefined ? t + 5 : o.gpuDone,
  heap: o.heap ?? null,
});
const trace = (ticks, o = {}) => ({
  ticks,
  stalls: o.stalls ?? [],
  longFrames: o.longFrames ?? [],
  messages: o.messages ?? [],
});

describe('explainInterval (CS06)', () => {
  it('main thread free, GPU done, no drawable wait: the frame was not delivered (no-frame)', () => {
    const tr = trace([tk(0), tk(8.3), tk(41.5)]);
    const r = explainInterval(tr, { start: 8.3, end: 41.5 }, V);
    expect(r.verdict).toBe('no-frame');
  });
  it('a long host tick callback at the interval start is the app (app-tick)', () => {
    const tr = trace([tk(0), tk(8.3, { work: 20 }), tk(33.2)]);
    expect(explainInterval(tr, { start: 8.3, end: 33.2 }, V).verdict).toBe('app-tick');
  });
  it('a main-thread stall inside the interval (another task, GC) is main-thread', () => {
    const tr = trace([tk(0), tk(8.3), tk(41.5)], { stalls: [[12, 22]] });
    const r = explainInterval(tr, { start: 8.3, end: 41.5 }, V);
    expect(r.verdict).toBe('main-thread');
    expect(r.stallMs).toBe(22);
  });
  it('a stall outside the interval does not count', () => {
    const tr = trace([tk(0), tk(8.3), tk(41.5)], { stalls: [[50, 22]] });
    expect(explainInterval(tr, { start: 8.3, end: 41.5 }, V).verdict).toBe('no-frame');
  });
  it('the previous frame finishing late on the GPU is gpu', () => {
    const tr = trace([tk(0), tk(8.3, { gpuDone: 38 }), tk(41.5)]);
    const r = explainInterval(tr, { start: 8.3, end: 41.5 }, V);
    expect(r.verdict).toBe('gpu');
    expect(r.gpuMs).toBeCloseTo(38 - 10.8, 5);
  });
  it('getCurrentTexture blocking in the next tick is drawable', () => {
    const tr = trace([tk(0), tk(8.3), tk(41.5, { gct: 6 })]);
    expect(explainInterval(tr, { start: 8.3, end: 41.5 }, V).verdict).toBe('drawable');
  });
  it('a heap drop across the interval is reported (GC evidence), with the messages inside', () => {
    const tr = trace([tk(0, { heap: 50e6 }), tk(8.3, { heap: 52e6 }), tk(41.5, { heap: 30e6 })], {
      messages: [[20, 'scene.restart']],
      stalls: [[10, 25]],
    });
    const r = explainInterval(tr, { start: 8.3, end: 41.5 }, V);
    expect(r.heapDropMB).toBeCloseTo(22, 5);
    expect(r.messages).toEqual(['scene.restart']);
    expect(r.verdict).toBe('main-thread');
  });
  it('long animation frames overlapping the interval are listed with their scripts', () => {
    const lf = { start: 9, duration: 60, blocking: 10, scripts: [{ invoker: 'X', duration: 40 }] };
    const tr = trace([tk(0), tk(8.3), tk(70)], { longFrames: [lf] });
    const r = explainInterval(tr, { start: 8.3, end: 70 }, V);
    expect(r.longFrames).toEqual([lf]);
  });
  it('without the ticks bounding the interval it is unknown', () => {
    expect(explainInterval(trace([]), { start: 8.3, end: 41.5 }, V).verdict).toBe('unknown');
  });
});

describe('explainOverVsyncs / summarizeVerdicts', () => {
  it('explains only intervals over 2.5 vsync and counts verdicts', () => {
    const tr = trace([tk(0), tk(8.3), tk(41.5), tk(49.8, { work: 20 }), tk(80)]);
    const xs = explainOverVsyncs(tr, V);
    expect(xs.map((x) => x.verdict)).toEqual(['no-frame', 'app-tick']);
    expect(summarizeVerdicts(xs)).toEqual({ 'no-frame': 1, 'app-tick': 1 });
  });
});
