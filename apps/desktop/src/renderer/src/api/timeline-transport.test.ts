import { describe, expect, it, vi } from 'vitest';
import type { ApiTimelineState } from '../../../shared/api/methods-timeline';
import { isApiError } from '../../../shared/api/protocol';
import {
  parsePreviewParams,
  parseSeekParams,
  playTimeline,
  previewTimeline,
  seekProblem,
  seekTimeline,
  stopTimeline,
  type TimelineTransport,
} from './timeline-transport';

const base: ApiTimelineState = {
  director: { entity: 'e1', component: 'timeline-director', timeline: 'intro' },
  tick: 0,
  frame: 0,
  seconds: 0,
  playing: false,
  previewing: false,
  seq: 4,
};

export function fakeTransport(init: Partial<ApiTimelineState> = {}) {
  const s: ApiTimelineState = { ...base, ...init };
  const calls: string[] = [];
  const t: TimelineTransport = {
    state: () => Promise.resolve({ ...s }),
    transport: (p) => {
      calls.push(`transport ${p}`);
      s.playing = p;
      return Promise.resolve();
    },
    setPreview: (on) => {
      calls.push(`preview ${on}`);
      s.previewing = on;
      return Promise.resolve();
    },
    seek: (to) => {
      calls.push(`seek ${JSON.stringify(to)}`);
      s.tick = to.tick ?? 0;
      s.seq = (s.seq ?? 0) + 1;
      return Promise.resolve({ ...s });
    },
  };
  return { t, calls, s };
}

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (isApiError(e)) return e.apiError;
    throw e;
  }
  throw new Error('did not reject');
}

describe('seek params', () => {
  it('accepts exactly one of tick / frame / seconds, finite and >= 0', () => {
    expect(parseSeekParams({ frame: 120 })).toEqual({ frame: 120 });
    expect(parseSeekParams({ tick: 0 })).toEqual({ tick: 0 });
    expect(parseSeekParams({ seconds: 1.5 })).toEqual({ seconds: 1.5 });
  });
  it.each([
    [undefined, 'expected'],
    [{}, 'exactly one'],
    [{ tick: 1, frame: 2 }, 'exactly one'],
    [{ frame: -1 }, '>= 0'],
    [{ frame: Number.NaN }, '>= 0'],
    [{ frame: '3' }, '>= 0'],
    [{ time: 3 }, 'unknown key time'],
  ])('refuses %j', (v, text) => {
    expect(seekProblem(v)).toContain(text);
    expect(() => parseSeekParams(v)).toThrow();
  });
  it('names the key in the path', () => {
    try {
      parseSeekParams({ frame: -1 });
    } catch (e) {
      expect(isApiError(e) && e.apiError.data).toEqual({ path: ['frame'] });
    }
  });
});

describe('preview params', () => {
  it('takes {on?}', () => {
    expect(parsePreviewParams(undefined)).toEqual({});
    expect(parsePreviewParams({ on: true })).toEqual({ on: true });
    expect(() => parsePreviewParams({ on: 1 })).toThrow();
    expect(() => parsePreviewParams({ off: true })).toThrow();
  });
});

describe('transport operations', () => {
  it('play / pause answer the state after the call', async () => {
    const f = fakeTransport();
    expect((await playTimeline(f.t, true)).playing).toBe(true);
    expect((await playTimeline(f.t, false)).playing).toBe(false);
    expect(f.calls).toEqual(['transport true', 'transport false']);
  });
  it('stop pauses and seeks to tick 0', async () => {
    const f = fakeTransport({ playing: true, tick: 500 });
    const s = await stopTimeline(f.t);
    expect(f.calls).toEqual(['transport false', 'seek {"tick":0}']);
    expect(s).toMatchObject({ playing: false, tick: 0, seq: 5 });
  });
  it('seek answers the seq of the evaluating frame', async () => {
    const f = fakeTransport();
    expect((await seekTimeline(f.t, { frame: 120 })).seq).toBe(5);
    expect(f.calls).toEqual(['seek {"frame":120}']);
  });
  it('seek checks the params before it touches anything', async () => {
    const f = fakeTransport();
    expect((await errorOf(seekTimeline(f.t, { frame: 1, tick: 2 }))).code).toBe('invalid');
    expect(f.calls).toEqual([]);
  });
  it('play / pause / stop / seek are disabled without a director; preview is not', async () => {
    const f = fakeTransport({ director: null });
    for (const p of [playTimeline(f.t, true), stopTimeline(f.t), seekTimeline(f.t, { tick: 1 })])
      expect(await errorOf(p)).toMatchObject({ code: 'disabled', data: { reason: 'noDirector' } });
    expect(f.calls).toEqual([]);
    expect((await previewTimeline(f.t, { on: true })).previewing).toBe(true);
  });
  it('preview toggles without on', async () => {
    const f = fakeTransport();
    const set = vi.spyOn(f.t, 'setPreview');
    expect((await previewTimeline(f.t, undefined)).previewing).toBe(true);
    expect((await previewTimeline(f.t, {})).previewing).toBe(false);
    expect(set).toHaveBeenCalledTimes(2);
  });
});
