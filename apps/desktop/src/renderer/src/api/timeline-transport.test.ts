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
  timelineState,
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
  it('CA4: takes scrub (a boolean) beside the one target', () => {
    expect(parseSeekParams({ tick: 5, scrub: true })).toEqual({ tick: 5, scrub: true });
    expect(seekProblem({ scrub: false })).toContain('exactly one');
    expect(seekProblem({ tick: 5, scrub: 1 })).toContain('scrub must be a boolean');
    expect(() => parseSeekParams({ tick: 5, scrub: 'y' })).toThrow(
      expect.objectContaining({ apiError: expect.objectContaining({ data: { path: ['scrub'] } }) }),
    );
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

describe('TL17: a director param', () => {
  /** e1/timeline-director and e1/d2 exist; others answer director null (unknown). */
  function twoDirectors() {
    const f = fakeTransport();
    const asked: unknown[] = [];
    f.t.state = (d) => {
      asked.push(d);
      if (d && d.component !== 'timeline-director' && d.component !== 'd2')
        return Promise.resolve({ ...f.s, director: null });
      return Promise.resolve({
        ...f.s,
        director: { entity: 'e1', component: d?.component ?? 'timeline-director', timeline: 'x' },
      });
    };
    const transport = f.t.transport;
    f.t.transport = (p, d) => {
      f.calls.push(`director ${d ? d.component : 'main'}`);
      return transport(p, d);
    };
    return { ...f, asked };
  }
  const d2 = { entity: 'e1', component: 'd2', timeline: 'x' };

  it('goes to the transport without its timeline key; defaults to the main director', async () => {
    const f = twoDirectors();
    expect((await playTimeline(f.t, true, { director: d2 })).director?.component).toBe('d2');
    await playTimeline(f.t, false);
    await stopTimeline(f.t, { director: d2 });
    await seekTimeline(f.t, { seconds: 1, director: d2 });
    expect(f.calls).toEqual([
      'director d2',
      'transport true',
      'director main',
      'transport false',
      'director d2',
      'transport false',
      'seek {"tick":0,"director":{"entity":"e1","component":"d2"}}',
      'seek {"seconds":1,"director":{"entity":"e1","component":"d2"}}',
    ]);
    expect(f.asked[0]).toEqual({ entity: 'e1', component: 'd2' });
    expect((await timelineState(f.t, { director: d2 })).director?.component).toBe('d2');
    expect((await timelineState(f.t, undefined)).director?.component).toBe('timeline-director');
  });

  it('an unknown director is invalid (path director) for every method; nothing runs', async () => {
    const f = twoDirectors();
    const director = { entity: 'e1', component: 'nope' };
    for (const p of [
      timelineState(f.t, { director }),
      playTimeline(f.t, true, { director }),
      stopTimeline(f.t, { director }),
      seekTimeline(f.t, { tick: 1, director }),
      previewTimeline(f.t, { on: true, director }),
    ])
      expect(await errorOf(p)).toMatchObject({ code: 'invalid', data: { path: ['director'] } });
    expect(f.calls).toEqual([]);
  });

  it('a named director gone by the time the operation ran is invalid, not director null (RA1)', async () => {
    for (const run of [
      (t: TimelineTransport) => playTimeline(t, true, { director: d2 }),
      (t: TimelineTransport) => stopTimeline(t, { director: d2 }),
      (t: TimelineTransport) => seekTimeline(t, { tick: 1, director: d2 }),
      (t: TimelineTransport) => previewTimeline(t, { on: true, director: d2 }),
    ]) {
      const f = twoDirectors();
      // removed between the check and the action: the action's answer has director null
      const gone = { ...f.s, director: null };
      const state = f.t.state;
      let asked = 0;
      f.t.state = (d) => (asked++ === 0 ? state(d) : Promise.resolve(gone));
      f.t.seek = () => Promise.resolve(gone);
      expect(await errorOf(run(f.t))).toMatchObject({
        code: 'invalid',
        data: { path: ['director'] },
      });
    }
  });

  it('a malformed director or an extra key is invalid', async () => {
    const f = twoDirectors();
    expect(seekProblem({ tick: 1, director: { entity: 'e1' } })).toMatch(/component/);
    expect(seekProblem({ tick: 1, director: { ...d2, x: 1 } })).toMatch(/unknown key x/);
    expect(seekProblem({ director: d2 })).toMatch(/exactly one/);
    expect(seekProblem({ tick: 1, director: d2 })).toBeNull();
    expect((await errorOf(playTimeline(f.t, true, { other: 1 }))).code).toBe('invalid');
    expect((await errorOf(timelineState(f.t, { director: 'd2' }))).code).toBe('invalid');
    expect(() => parsePreviewParams({ director: {} })).toThrow();
  });
});
