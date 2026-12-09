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

  it('passes unknown message kinds through untouched', () => {
    const m = decodeMessage(decodeMessageBytes(encodeMessage(200, Uint8Array.from([1, 2]))));
    expect(m.kind).toBe('unknown');
    if (m.kind === 'unknown') {
      expect(m.rawKind).toBe(200);
      expect(Array.from(m.payload)).toEqual([1, 2]);
    }
  });
});
