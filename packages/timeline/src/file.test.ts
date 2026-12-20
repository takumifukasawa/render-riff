import { describe, expect, it } from 'vitest';
import {
  isTimelineName,
  parseTimelineFile,
  serializeTimelineFile,
  timelineFileName,
  utf8ByteLength,
} from './file';
import { fullTimeline } from './test-fixtures';
import { createTimelineAsset, MAX_TIMELINE_FILE_BYTES } from './types';

describe('parseTimelineFile', () => {
  it('parses a valid file', () => {
    const r = parseTimelineFile(JSON.stringify(fullTimeline()));
    expect(r).toEqual({ ok: true, timeline: fullTimeline() });
  });
  it('not JSON -> one error at $', () => {
    const r = parseTimelineFile('{');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]).toEqual({ path: '$', message: expect.stringMatching(/not JSON/) });
    }
  });
  it('validation errors carry their JSON path', () => {
    const t = fullTimeline() as unknown as { tracks: { kind: string }[] };
    t.tracks[1]!.kind = 'curve';
    const r = parseTimelineFile(JSON.stringify(t));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.path)).toContain('$.tracks[1].kind');
  });
  it('a file name prefixes each message', () => {
    const r = parseTimelineFile('[]', 'timelines/main.timeline.json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]?.message).toMatch(/^timelines\/main\.timeline\.json: /);
  });
  it('larger than 16 MB -> rejected before parsing', () => {
    const text = `${' '.repeat(MAX_TIMELINE_FILE_BYTES)}{}`;
    const r = parseTimelineFile(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toEqual({ path: '$', message: expect.stringMatching(/16/) });
  });
  it('utf8ByteLength counts multi-byte characters', () => {
    expect(utf8ByteLength('a')).toBe(1);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('あ')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
  });
});

describe('serializeTimelineFile: canonical layout and round-trip', () => {
  it('serialize(parse(x)) is the same JSON for a valid file', () => {
    const text = JSON.stringify(fullTimeline());
    const r = parseTimelineFile(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(JSON.parse(serializeTimelineFile(r.timeline))).toEqual(JSON.parse(text));
  });
  it('an activation clip without the extrapolation fields round-trips without adding them (TL16)', () => {
    const t = createTimelineAsset(48_000);
    t.tracks.push({
      id: 'act',
      kind: 'activation',
      binding: 'Cube',
      clips: [{ id: 'c', start: 0, duration: 10 }],
    });
    const text = serializeTimelineFile(t);
    expect(text).not.toContain('xtrapolation');
    const r = parseTimelineFile(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.timeline.tracks[0]).toMatchObject({ clips: [{ id: 'c', start: 0, duration: 10 }] });
    expect(JSON.stringify(r.timeline)).not.toContain('xtrapolation');
    expect(serializeTimelineFile(r.timeline)).toBe(text);
  });
  it('a curve with no keys round-trips (UX4)', () => {
    const t = fullTimeline();
    type Cs = { clips: { curves: { keys: unknown[] }[] }[] };
    (t.tracks[1] as unknown as Cs).clips[0]!.curves[0]!.keys = [];
    const text = serializeTimelineFile(t);
    const r = parseTimelineFile(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect((r.timeline.tracks[1] as unknown as Cs).clips[0]!.curves[0]!.keys).toEqual([]);
    expect(serializeTimelineFile(r.timeline)).toBe(text);
  });
  it('the canonical text is a fixed point: same bytes again', () => {
    const once = serializeTimelineFile(fullTimeline());
    const r = parseTimelineFile(once);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(serializeTimelineFile(r.timeline)).toBe(once);
  });
  it('key order does not depend on the input object order', () => {
    const t = fullTimeline();
    const shuffled = JSON.parse(
      JSON.stringify(t, (_k, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).reverse())
          : v,
      ),
    ) as typeof t;
    expect(serializeTimelineFile(shuffled)).toBe(serializeTimelineFile(t));
  });
  it('audio (with volume) and tempo: one line each, after easings, before tracks (0037 §1)', () => {
    const t = createTimelineAsset(48_000);
    t.tempo = { offset: 2400, bpm: 128, beatsPerBar: 4 };
    t.audio = { volume: 0.5, offset: -2400, file: 'audio/a.wav' };
    t.easings = {};
    const text = serializeTimelineFile(t);
    expect(text).toContain(
      `  "easings": {},
  "audio": {"file": "audio/a.wav", "offset": -2400, "volume": 0.5},
  "tempo": {"bpm": 128, "beatsPerBar": 4, "offset": 2400},
  "tracks": []
`,
    );
    const r = parseTimelineFile(text);
    expect(r.ok).toBe(true);
    if (r.ok) expect(serializeTimelineFile(r.timeline)).toBe(text);
  });
  it('layout: fixed key order, a key or marker per line, number arrays on one line', () => {
    const t = createTimelineAsset(48_000);
    t.tracks.push(
      {
        id: 'tr',
        kind: 'property',
        binding: 'Cube',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 400,
            curves: [
              {
                property: 'transform.t',
                channel: 1,
                keys: [
                  { interpolation: 'linear', value: 1, tick: 0 },
                  { tick: 400, value: 2, interpolation: 'cubic', tangentMode: 'user', tangent: 0 },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'ev',
        kind: 'event',
        binding: 'Cube',
        markers: [{ arg: { rgb: [1, 0.5, 0] }, event: 'flash', tick: 0, id: 'm' }],
      },
    );
    expect(serializeTimelineFile(t)).toBe(
      `{
  "format": "render-riff.timeline",
  "version": 1,
  "tickResolution": 24000,
  "displayRate": {"num": 60, "den": 1},
  "evaluation": "subFrame",
  "duration": 48000,
  "tracks": [
    {
      "id": "tr",
      "kind": "property",
      "binding": "Cube",
      "clips": [
        {
          "id": "c",
          "start": 0,
          "duration": 400,
          "curves": [
            {
              "property": "transform.t",
              "channel": 1,
              "keys": [
                {"tick": 0, "value": 1, "interpolation": "linear"},
                {"tick": 400, "value": 2, "interpolation": "cubic", "tangentMode": "user", "tangent": 0}
              ]
            }
          ]
        }
      ]
    },
    {
      "id": "ev",
      "kind": "event",
      "binding": "Cube",
      "markers": [
        {"id": "m", "tick": 0, "event": "flash", "arg": {"rgb": [1, 0.5, 0]}}
      ]
    }
  ]
}
`,
    );
  });
  it('createTimelineAsset gives a valid timeline with the default time model', () => {
    const r = parseTimelineFile(serializeTimelineFile(createTimelineAsset(24_000)));
    expect(r.ok).toBe(true);
  });
});

describe('timeline file names (0014 Q33)', () => {
  it('timelines/<name>.timeline.json', () => {
    expect(timelineFileName('main')).toBe('timelines/main.timeline.json');
    expect(isTimelineName('intro-2_b')).toBe(true);
    expect(isTimelineName('a/b')).toBe(false);
    expect(isTimelineName('')).toBe(false);
    expect(() => timelineFileName('../x')).toThrow();
  });

  it('rejects Windows reserved device names (any case), with a clear message', () => {
    for (const n of ['CON', 'nul', 'Aux', 'PRN', 'COM1', 'com9', 'LPT3', 'lpt0'])
      expect(isTimelineName(n)).toBe(false);
    expect(() => timelineFileName('con')).toThrow(/reserved Windows device name/);
    expect(isTimelineName('console')).toBe(true);
    expect(isTimelineName('com10')).toBe(true);
    expect(isTimelineName('con-1')).toBe(true);
  });
});
