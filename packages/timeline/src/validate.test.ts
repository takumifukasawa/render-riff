import { describe, expect, it } from 'vitest';
import { fullTimeline } from './test-fixtures';
import { INT32_MAX } from './ticks';
import type { TimelineAsset } from './types';
import { validateTimeline } from './validate';

/* eslint-disable @typescript-eslint/no-explicit-any -- tests write invalid shapes on purpose */

/** Validate a broken copy of the full fixture; returns the error paths and messages. */
function errorsOf(mutate: (t: any) => void): { path: string; message: string }[] {
  const t = fullTimeline() as any;
  mutate(t);
  const r = validateTimeline(t);
  if (r.ok) throw new Error('expected the timeline to be rejected');
  return r.errors;
}

function expectError(mutate: (t: any) => void, path: string, message: RegExp): void {
  const errors = errorsOf(mutate);
  expect(errors, JSON.stringify(errors)).toEqual(
    expect.arrayContaining([{ path, message: expect.stringMatching(message) }]),
  );
}

const camKeys = '$.tracks[0].clips[0].curves[0].keys';

describe('validateTimeline: valid input', () => {
  it('the full fixture is valid and returned as is', () => {
    const t = fullTimeline();
    const r = validateTimeline(t);
    expect(r).toEqual({ ok: true, timeline: t });
    if (r.ok) expect(r.timeline).toBe(t);
  });
  it('a minimal timeline (no easings, no audio, no tracks) is valid', () => {
    const t: TimelineAsset = { ...fullTimeline(), tracks: [] };
    delete t.easings;
    delete t.audio;
    expect(validateTimeline(t).ok).toBe(true);
  });
  it('clips may touch (end of one = start of the next)', () => {
    expect(validateTimeline(fullTimeline()).ok).toBe(true); // a1 [0, 400), a2 [400, 800)
  });
});

describe('validateTimeline: envelope and time model', () => {
  it('not an object', () => {
    const r = validateTimeline([]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]?.path).toBe('$');
  });
  it('foreign format / newer version', () => {
    expectError((t) => (t.format = 'render-riff.scene'), '$.format', /not a timeline/);
    expectError((t) => (t.version = 2), '$.version', /version/);
  });
  it('unknown top-level key', () => {
    expectError((t) => (t.speed = 2), '$.speed', /unknown key/);
  });
  it('non-integral ticksPerFrame', () => {
    expectError((t) => (t.displayRate = { num: 7, den: 1 }), '$.displayRate', /ticksPerFrame/);
  });
  it('tickResolution not a positive int32', () => {
    expectError((t) => (t.tickResolution = 0), '$.tickResolution', /positive/);
    expectError((t) => (t.tickResolution = 1.5), '$.tickResolution', /integer/);
  });
  it('displayRate parts', () => {
    expectError((t) => (t.displayRate = { num: 60 }), '$.displayRate.den', /positive/);
  });
  it('evaluation kind', () => {
    expectError((t) => (t.evaluation = 'nearest'), '$.evaluation', /subFrame/);
  });
  it('duration: non-integer, beyond int32, not positive', () => {
    expectError((t) => (t.duration = 10.5), '$.duration', /integer/);
    expectError((t) => (t.duration = INT32_MAX + 1), '$.duration', /int32/);
    expectError((t) => (t.duration = 0), '$.duration', /> 0/);
  });
  it('audio', () => {
    expectError((t) => (t.audio.file = 'music/a.wav'), '$.audio.file', /audio\//);
    expectError((t) => (t.audio.file = 'audio/../x.wav'), '$.audio.file', /audio\//);
    expectError((t) => (t.audio.offset = 0.5), '$.audio.offset', /integer/);
  });
  it('audio.volume (0037 §1): finite in 0..1, optional', () => {
    for (const v of [0, 0.5, 1]) {
      const t = fullTimeline();
      t.audio = { file: 'audio/a.wav', volume: v };
      expect(validateTimeline(t).ok, String(v)).toBe(true);
    }
    expectError((t) => (t.audio.volume = 1.01), '$.audio.volume', /0\.\.1/);
    expectError((t) => (t.audio.volume = -0.1), '$.audio.volume', /0\.\.1/);
    expectError((t) => (t.audio.volume = Number.NaN), '$.audio.volume', /0\.\.1/);
    expectError((t) => (t.audio.volume = '1'), '$.audio.volume', /0\.\.1/);
    expectError((t) => (t.audio.gain = 1), '$.audio.gain', /unknown key/);
  });
  it('tempo (0037 §1): bpm 20..999, beatsPerBar int 1..32, offset int tick', () => {
    for (const tempo of [
      { bpm: 128 },
      { bpm: 20, beatsPerBar: 1, offset: 0 },
      { bpm: 999, beatsPerBar: 32, offset: -4800 },
      { bpm: 99.5, beatsPerBar: 7, offset: 12_000 },
    ]) {
      const t = fullTimeline();
      t.tempo = tempo;
      expect(validateTimeline(t).ok, JSON.stringify(tempo)).toBe(true);
    }
    expectError((t) => (t.tempo = 128), '$.tempo', /tempo must be/);
    expectError((t) => (t.tempo = {}), '$.tempo.bpm', /20\.\.999/);
    expectError((t) => (t.tempo = { bpm: 19.9 }), '$.tempo.bpm', /20\.\.999/);
    expectError((t) => (t.tempo = { bpm: 1000 }), '$.tempo.bpm', /20\.\.999/);
    expectError((t) => (t.tempo = { bpm: Infinity }), '$.tempo.bpm', /20\.\.999/);
    expectError((t) => (t.tempo = { bpm: 120, beatsPerBar: 0 }), '$.tempo.beatsPerBar', /1\.\.32/);
    expectError((t) => (t.tempo = { bpm: 120, beatsPerBar: 33 }), '$.tempo.beatsPerBar', /1\.\.32/);
    expectError(
      (t) => (t.tempo = { bpm: 120, beatsPerBar: 3.5 }),
      '$.tempo.beatsPerBar',
      /1\.\.32/,
    );
    expectError((t) => (t.tempo = { bpm: 120, offset: 0.5 }), '$.tempo.offset', /integer/);
    expectError((t) => (t.tempo = { bpm: 120, swing: 1 }), '$.tempo.swing', /unknown key/);
  });
});

describe('validateTimeline: tracks', () => {
  it('unknown track kind', () => {
    expectError((t) => (t.tracks[0].kind = 'animation'), '$.tracks[0].kind', /unknown track kind/);
  });
  it('duplicate ids (one namespace for tracks, clips, markers)', () => {
    expectError((t) => (t.tracks[1].id = 'cam-move'), '$.tracks[1].id', /duplicate id/);
    expectError((t) => (t.tracks[2].clips[1].id = 'c1'), '$.tracks[2].clips[1].id', /duplicate/);
    expectError((t) => (t.tracks[3].markers[1].id = 'm1'), '$.tracks[3].markers[1].id', /dup/);
  });
  it('binding required on entity tracks, param id on param tracks', () => {
    expectError((t) => delete t.tracks[0].binding, '$.tracks[0].binding', /binding/);
    expectError((t) => (t.tracks[1].param = ''), '$.tracks[1].param', /param id/);
    expectError((t) => (t.tracks[1].liveOverride = 1), '$.tracks[1].liveOverride', /boolean/);
  });
  it('key of another kind on a track', () => {
    expectError((t) => (t.tracks[2].markers = []), '$.tracks[2].markers', /unknown key/);
  });
  it('more than 1000 tracks', () => {
    expectError(
      (t) => {
        t.tracks = Array.from({ length: 1001 }, (_, i) => ({
          id: `t${i}`,
          kind: 'activation',
          binding: 'x',
          clips: [],
        }));
      },
      '$.tracks',
      /1000/,
    );
  });
});

describe('validateTimeline: clips', () => {
  it('overlapping clips', () => {
    expectError((t) => (t.tracks[2].clips[1].start = 399), '$.tracks[2].clips[1]', /overlaps/);
  });
  it('clips out of start order', () => {
    expectError((t) => t.tracks[2].clips.reverse(), '$.tracks[2].clips[1]', /start order|overlaps/);
  });
  it('clip start / duration ticks', () => {
    expectError((t) => (t.tracks[2].clips[0].start = 0.5), '$.tracks[2].clips[0].start', /int/);
    expectError((t) => (t.tracks[2].clips[0].start = -1), '$.tracks[2].clips[0].start', />= 0/);
    expectError((t) => (t.tracks[2].clips[0].duration = 0), '$.tracks[2].clips[0].duration', />/);
    expectError(
      (t) => {
        t.tracks[2].clips = [{ id: 'z', start: INT32_MAX, duration: 2 }];
      },
      '$.tracks[2].clips[0].duration',
      /int32/,
    );
  });
  it('ease in with pre hold (the default) / ease out with post hold', () => {
    expectError(
      (t) => delete t.tracks[0].clips[1].preExtrapolation,
      '$.tracks[0].clips[1].preExtrapolation',
      /none/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].postExtrapolation = 'hold'),
      '$.tracks[0].clips[0].postExtrapolation',
      /none/,
    );
  });
  it('param clips: ease with an absent extrapolation is valid (default none); explicit hold is not; property clips need explicit none (RA2)', () => {
    const paramClip = (extra: object) => ({
      id: 'z',
      start: 0,
      duration: 1000,
      easeIn: { ticks: 10 },
      easeOut: { ticks: 10 },
      curves: [{ keys: [{ tick: 0, value: 0, interpolation: 'linear' }] }],
      ...extra,
    });
    const build = (extra: object) => {
      const t = fullTimeline() as any;
      t.tracks.push({ id: 'ptr', kind: 'param', param: 'fx.amount', clips: [paramClip(extra)] });
      return { t, p: `$.tracks[${t.tracks.length - 1}].clips[0]` };
    };
    for (const extra of [{}, { preExtrapolation: 'none', postExtrapolation: 'none' }]) {
      const r = validateTimeline(build(extra).t);
      expect(r.ok, JSON.stringify(r)).toBe(true);
    }
    for (const f of ['preExtrapolation', 'postExtrapolation']) {
      const { t, p } = build({ [f]: 'hold' });
      const r = validateTimeline(t);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.map((e) => e.path)).toContain(`${p}.${f}`);
    }
  });
  it('a zero-tick ease does not need none', () => {
    const t = fullTimeline() as any;
    t.tracks[0].clips[1].easeIn = { ticks: 0 };
    delete t.tracks[0].clips[1].preExtrapolation;
    expect(validateTimeline(t).ok).toBe(true);
  });
  it('ease in + ease out longer than the clip', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].easeIn = { ticks: 48_000 }),
      '$.tracks[0].clips[0]',
      /easeIn.ticks \+ easeOut.ticks/,
    );
  });
  it('ease name unknown / custom easing missing', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].easeOut.ease = 'bounceOut'),
      '$.tracks[0].clips[0].easeOut.ease',
      /unknown easing/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].easeOut.ease = 'custom:nope'),
      '$.tracks[0].clips[0].easeOut.ease',
      /no custom easing/,
    );
  });
  it('extrapolation kind', () => {
    expectError(
      (t) => (t.tracks[2].clips[0].preExtrapolation = 'loop'),
      '$.tracks[2].clips[0].preExtrapolation',
      /hold/,
    );
  });
  it('activation clips carry no curves or ease', () => {
    expectError(
      (t) => (t.tracks[2].clips[0].curves = []),
      '$.tracks[2].clips[0].curves',
      /unknown/,
    );
  });
});

describe('validateTimeline: curves', () => {
  it('transform property channel 0..2', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].channel = 3),
      '$.tracks[0].clips[0].curves[0].channel',
      /0\.\.2/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].property = 'transform.q'),
      '$.tracks[0].clips[0].curves[0].property',
      /transform/,
    );
  });
  it('component address', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[1].component = 'camera#x'),
      '$.tracks[0].clips[0].curves[1].component',
      /type id/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[1].property = 'a..b'),
      '$.tracks[0].clips[0].curves[1].property',
      /prop/,
    );
  });
  it('a curve on a param track names no property', () => {
    expectError(
      (t) => (t.tracks[1].clips[0].curves[0].property = 'transform.t'),
      '$.tracks[1].clips[0].curves[0].property',
      /unknown key/,
    );
  });
  it('a curve with no keys is valid (UX4: an empty channel row stays)', () => {
    const t = fullTimeline();
    (t.tracks[1] as any).clips[0].curves[0].keys = [];
    expect(validateTimeline(t).ok).toBe(true);
  });
  it('more than 100 000 keys', () => {
    expectError(
      (t) => {
        t.tracks[1].clips[0].curves[0].keys = Array.from({ length: 100_001 }, (_, i) => ({
          tick: i,
          value: 0,
          interpolation: 'linear',
        }));
      },
      '$.tracks[1].clips[0].curves[0].keys',
      /100000/,
    );
  });
});

describe('validateTimeline: keys', () => {
  it('non-integer / out-of-int32 key ticks', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[1].tick = 1.5),
      `${camKeys}[1].tick`,
      /integer/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[2].tick = INT32_MAX + 1),
      `${camKeys}[2].tick`,
      /int32/,
    );
  });
  it('duplicate key ticks / decreasing ticks', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[1].tick = 0),
      `${camKeys}[1].tick`,
      /strictly increasing/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[2].tick = 100),
      `${camKeys}[2].tick`,
      /strictly increasing/,
    );
  });
  it('auto keys carrying tangents', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[0].tangent = 1),
      `${camKeys}[0].tangent`,
      /auto/,
    );
    expectError(
      (t) => {
        const k = t.tracks[0].clips[0].curves[0].keys[1];
        k.tangentMode = 'auto';
      },
      `${camKeys}[1].tangent`,
      /auto/,
    );
  });
  it('tangent fields of the wrong mode', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[1].inTangent = 1),
      `${camKeys}[1].inTangent`,
      /break/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[2].tangent = 1),
      `${camKeys}[2].tangent`,
      /user/,
    );
    expectError(
      (t) => delete t.tracks[0].clips[0].curves[0].keys[1].tangent,
      `${camKeys}[1].tangent`,
      /user/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[1].tangentMode = 'smooth'),
      `${camKeys}[1].tangentMode`,
      /auto/,
    );
  });
  it('non-finite numbers', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[0].value = Number.NaN),
      `${camKeys}[0].value`,
      /finite/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[1].tangent = Number.POSITIVE_INFINITY),
      `${camKeys}[1].tangent`,
      /finite/,
    );
  });
  it('interpolation and ease', () => {
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[0].interpolation = 'bezier'),
      `${camKeys}[0].interpolation`,
      /constant/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[0].keys[0].ease = 'quadIn'),
      `${camKeys}[0].ease`,
      /only with interpolation ease/,
    );
    expectError(
      (t) => delete t.tracks[0].clips[0].curves[2].keys[0].ease,
      '$.tracks[0].clips[0].curves[2].keys[0].ease',
      /required/,
    );
  });
  it('string / boolean / binding values: constant only, no tangents, one type per curve', () => {
    const k = '$.tracks[0].clips[1].curves[0].keys';
    expectError(
      (t) => (t.tracks[0].clips[1].curves[0].keys[0].interpolation = 'linear'),
      `${k}[0].interpolation`,
      /constant/,
    );
    expectError(
      (t) => (t.tracks[0].clips[1].curves[0].keys[0].tangentMode = 'user'),
      `${k}[0].tangentMode`,
      /number/,
    );
    expectError((t) => (t.tracks[0].clips[1].curves[0].keys[1].value = 2), `${k}[1].value`, /type/);
    expectError(
      (t) => (t.tracks[0].clips[0].curves[1].keys[0].value = { binding: '' }),
      '$.tracks[0].clips[0].curves[1].keys[0].value',
      /binding/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].curves[1].keys[0].value = [1, 2]),
      '$.tracks[0].clips[0].curves[1].keys[0].value',
      /value/,
    );
  });
});

describe('validateTimeline: custom easings', () => {
  const e = '$.easings.snap.keys';
  it('first key (0, 0), last (1, 1)', () => {
    expectError((t) => (t.easings.snap.keys[0].y = 0.1), `${e}[0]`, /\(0, 0\)/);
    expectError((t) => (t.easings.snap.keys[2].x = 0.9), `${e}[2]`, /\(1, 1\)/);
  });
  it('x strictly increasing', () => {
    expectError((t) => (t.easings.snap.keys[1].x = 0), `${e}[1].x`, /strictly increasing/);
  });
  it('no custom: inside a custom easing', () => {
    expectError((t) => (t.easings.snap.keys[1].ease = 'custom:snap'), `${e}[1].ease`, /named/);
  });
  it('auto with tangents', () => {
    expectError((t) => (t.easings.snap.keys[1].outTangent = 1), `${e}[1].outTangent`, /auto/);
  });
  it('bad easing name', () => {
    expectError((t) => (t.easings['a b'] = t.easings.snap), '$.easings["a b"]', /name/);
  });
});

describe('validateTimeline: markers', () => {
  const m = '$.tracks[3].markers';
  it('tick in int32, in order', () => {
    expectError((t) => (t.tracks[3].markers[1].tick = 0.5), `${m}[1].tick`, /integer/);
    expectError((t) => (t.tracks[3].markers[0].tick = 30_000), `${m}[1].tick`, /tick order/);
  });
  it('arg must be plain JSON of at most 4 KB', () => {
    expectError((t) => (t.tracks[3].markers[1].arg = 'x'.repeat(4096)), `${m}[1].arg`, /4096/);
    expectError((t) => (t.tracks[3].markers[1].arg = { a: Number.NaN }), `${m}[1].arg`, /JSON/);
  });
  it('event name', () => {
    expectError((t) => (t.tracks[3].markers[1].event = ''), `${m}[1].event`, /event/);
  });
  it('a marker after duration stays valid (0037 §1.3, §5.5)', () => {
    const t = fullTimeline();
    const ev = t.tracks[3] as { markers: { id: string; tick: number; event: string }[] };
    ev.markers.push({ id: 'late', tick: t.duration + 24_000, event: 'flash' });
    expect(validateTimeline(t).ok).toBe(true);
  });
});

describe('validateTimeline: clip speed / loop (LS1)', () => {
  const clipPath = '$.tracks[0].clips[0]';
  it('valid speed / loop on curve clips', () => {
    for (const speed of [0.01, 0.1, 1, 1.5, 1.001, 2.125, 100]) {
      const t = fullTimeline() as any;
      t.tracks[0].clips[0].speed = speed;
      t.tracks[0].clips[0].loop = { ticks: 1 };
      const r = validateTimeline(t);
      expect(r.ok, `${speed} ${JSON.stringify(r)}`).toBe(true);
    }
  });
  it('speed: number in 0.01..100 with at most 3 decimals', () => {
    for (const speed of [0, -1, 0.009, 100.001, 1.0005, Infinity, NaN, '1', null]) {
      expectError(
        (t) => (t.tracks[0].clips[0].speed = speed),
        `${clipPath}.speed`,
        /speed must be a number in 0.01..100 with at most 3 decimals/,
      );
    }
  });
  it('loop: {ticks} with ticks an int > 0', () => {
    expectError((t) => (t.tracks[0].clips[0].loop = 5), `${clipPath}.loop`, /must be \{ticks\}/);
    expectError(
      (t) => (t.tracks[0].clips[0].loop = { ticks: 0 }),
      `${clipPath}.loop.ticks`,
      /ticks must be > 0/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].loop = { ticks: 1.5 }),
      `${clipPath}.loop.ticks`,
      /integer tick/,
    );
    expectError(
      (t) => (t.tracks[0].clips[0].loop = { ticks: 10, count: 2 }),
      `${clipPath}.loop.count`,
      /unknown key/,
    );
  });
  it('activation clips refuse speed / loop (curve clips only)', () => {
    const t = fullTimeline() as any;
    const ti = t.tracks.findIndex((x: any) => x.kind === 'activation');
    t.tracks[ti].clips[0].speed = 2;
    const r = validateTimeline(t);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(JSON.stringify(r.errors)).toMatch(/speed/);
  });
});
