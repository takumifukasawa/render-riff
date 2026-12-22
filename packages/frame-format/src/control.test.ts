import { describe, expect, it } from 'vitest';
import {
  MessageKind,
  decodeMessage,
  decodeMessageBytes,
  encodeControlMessage,
  encodeMessage,
  type ControlMessage,
} from './index';

const roundTrip = (m: ControlMessage) => decodeMessage(decodeMessageBytes(encodeControlMessage(m)));

describe('control messages', () => {
  const all: ControlMessage[] = [
    { kind: 'ping', t0: 1764000000000.5 },
    { kind: 'pong', t0: 1, t1: 2.25, t2: 3.5 },
    { kind: 'start' },
    { kind: 'stop' },
    {
      kind: 'config',
      config: {
        rgb: { width: 960, height: 720, quality: 0.7 },
        fps: 30,
        depthEncoding: 'f32',
        personMask: true,
      },
    },
    {
      kind: 'status',
      status: {
        state: 'streaming',
        fps: 29.9,
        framesSent: 100,
        framesDropped: 2,
        personMaskSupported: true,
      },
    },
    { kind: 'error', code: 'arkit-unsupported', message: 'sceneDepth not supported' },
    ...remoteMessages(),
  ];

  it('round-trips every control kind', () => {
    for (const m of all) expect(roundTrip(m)).toEqual(m);
  });

  it('keeps optional status fields', () => {
    const m: ControlMessage = {
      kind: 'status',
      status: {
        state: 'idle',
        fps: 0,
        framesSent: 0,
        framesDropped: 0,
        personMaskSupported: false,
        thermalState: 'nominal',
        link: 'usb',
      },
    };
    expect(roundTrip(m)).toEqual(m);
  });

  it('payload is canonical JSON', () => {
    const raw = decodeMessageBytes(encodeControlMessage({ kind: 'pong', t2: 3, t0: 1, t1: 2 }));
    expect(raw.kind).toBe(MessageKind.pong);
    expect(new TextDecoder().decode(raw.payload)).toBe('{"t0":1,"t1":2,"t2":3}');
  });

  it('ignores unknown keys and rejects missing required ones', () => {
    const extra = encodeMessage(MessageKind.ping, new TextEncoder().encode('{"t0":5,"later":1}'));
    expect(decodeMessage(decodeMessageBytes(extra))).toEqual({ kind: 'ping', t0: 5 });
    const missing = encodeMessage(MessageKind.pong, new TextEncoder().encode('{"t0":5}'));
    expect(() => decodeMessage(decodeMessageBytes(missing))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
    const notJson = encodeMessage(MessageKind.ping, new TextEncoder().encode('{'));
    expect(() => decodeMessage(decodeMessageBytes(notJson))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });

  it('remote kinds: optional fields stay absent, action round-trips', () => {
    const input: ControlMessage = {
      kind: 'remoteInput',
      rev: 1,
      seq: 2,
      t: 3.5,
      writes: [],
      press: [],
      action: { op: 'preset.recall', name: 'Calm' },
    };
    expect(roundTrip(input)).toEqual(input);
    const raw = decodeMessageBytes(
      encodeControlMessage({ kind: 'remoteInput', rev: 1, seq: 2, t: 3, writes: [], press: [] }),
    );
    expect(raw.kind).toBe(MessageKind.remoteInput);
    expect(new TextDecoder().decode(raw.payload)).toBe(
      '{"press":[],"rev":1,"seq":2,"t":3,"writes":[]}',
    );
  });

  it('remote kinds reject mistyped nested fields (bad-control)', () => {
    const bad = (kind: number, json: string) => () =>
      decodeMessage(decodeMessageBytes(encodeMessage(kind, new TextEncoder().encode(json))));
    const err = expect.objectContaining({ name: 'FrameFormatError', code: 'bad-control' });
    expect(bad(MessageKind.remoteOpen, '{}')).toThrow(err);
    expect(
      bad(
        MessageKind.remoteInput,
        '{"rev":1,"seq":1,"t":0,"writes":[{"id":"a","n":"x"}],"press":[]}',
      ),
    ).toThrow(err);
    expect(bad(MessageKind.remoteInput, '{"rev":1,"seq":1,"t":0,"writes":[],"press":[3]}')).toThrow(
      err,
    );
    expect(bad(MessageKind.remoteInput, '{"rev":-1,"seq":1,"t":0,"writes":[],"press":[]}')).toThrow(
      err,
    );
    expect(bad(MessageKind.remoteValues, '{"rev":1,"seq":0,"values":[{"id":"a","n":1}]}')).toThrow(
      err,
    );
    expect(
      bad(
        MessageKind.remoteSurface,
        '{"rev":1,"part":0,"parts":1,"pages":[{"name":"p","controls":[{"type":"fader","params":"a"}]}],"params":[],"presets":[]}',
      ),
    ).toThrow(err);
  });

  it('passes unknown message kinds through untouched', () => {
    const m = decodeMessage(decodeMessageBytes(encodeMessage(200, Uint8Array.from([1, 2]))));
    expect(m.kind).toBe('unknown');
    if (m.kind === 'unknown') {
      expect(m.rawKind).toBe(200);
      expect(Array.from(m.payload)).toEqual([1, 2]);
    }
  });
});

/** One of each remote kind (F5), with every optional field set somewhere. */
function remoteMessages(): ControlMessage[] {
  return [
    { kind: 'remoteOpen', open: true },
    {
      kind: 'remoteSurface',
      rev: 3,
      part: 0,
      parts: 1,
      pages: [
        {
          name: 'Lanes',
          controls: [
            { type: 'fader', params: ['vfx.throttle'] },
            { type: 'xy', params: ['grade.vx', 'grade.vy'] },
            { type: 'toggle', params: ['field.mode'] },
            { type: 'button', params: ['missing.id'], disabled: 'unknown param' },
          ],
        },
      ],
      params: [
        {
          id: 'vfx.throttle',
          label: 'Throttle',
          type: 'float',
          min: 0,
          max: 2,
          n: 0.25,
          held: false,
        },
        { id: 'grade.vx', label: 'X', type: 'float', min: -1, max: 1, n: 0.5, held: true },
        { id: 'grade.vy', label: 'Y', type: 'int', min: 0, max: 10, n: 1, held: false },
        { id: 'field.mode', label: 'Mode', type: 'enum', options: ['a', 'b'], n: 0, held: false },
      ],
      presets: ['Calm', 'Peak'],
    },
    {
      kind: 'remoteValues',
      rev: 3,
      seq: 41,
      values: [{ id: 'vfx.throttle', n: 0.75, held: false }],
    },
    {
      kind: 'remoteInput',
      rev: 3,
      seq: 42,
      t: 1764000000123.5,
      writes: [{ id: 'vfx.throttle', n: 0.8 }],
      press: ['particles.reset'],
      action: { op: 'timeline.play' },
    },
  ];
}
