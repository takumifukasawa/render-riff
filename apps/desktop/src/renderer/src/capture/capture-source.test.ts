import { describe, expect, it } from 'vitest';
import type { CapturePortInbound, CapturePortOutbound } from '../../../shared/capture';
import { ARKIT_CONVENTIONS, CLOCK_BASE, encodeFramePayload } from '@render-riff/frame-format';
import {
  createCaptureSource,
  createLiveCaptureSource,
  createPortHub,
  type CapturedFrame,
} from './capture-source';
import { parseCaptureTarget } from './target';

function framePayload(frameId: number): Uint8Array {
  return encodeFramePayload(
    {
      frameId,
      timestamps: { arkit: 0, sentAt: 0, clockBase: { ...CLOCK_BASE } },
      intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, referenceWidth: 2, referenceHeight: 2 },
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      conventions: { ...ARKIT_CONVENTIONS },
      trackingState: 'normal',
    },
    [
      { name: 'rgb', format: 'jpeg', width: 2, height: 2, data: Uint8Array.from([0xff, 0xd8]) },
      { name: 'depth', format: 'f32', width: 2, height: 2, data: new Float32Array(4) },
    ],
  );
}

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Port provider stand-in: the test hands ports over like the preload would. */
function provider() {
  let cb: ((p: MessagePort) => void) | null = null;
  let requested = 0;
  return {
    subscribe(fn: (p: MessagePort) => void) {
      cb = fn;
      requested++;
      return () => {
        cb = null;
      };
    },
    give(p: MessagePort) {
      cb?.(p);
    },
    get requested() {
      return requested;
    },
  };
}

function sendFrame(port: MessagePort, frameId: number, source?: 'live' | 'recorded') {
  const bytes = framePayload(frameId);
  const payload = bytes.slice().buffer;
  const m: CapturePortOutbound = {
    type: 'frame',
    frameId,
    ...(source ? { source } : {}),
    receivedAt: 1,
    clockOffsetMs: 2,
    payload,
  };
  port.postMessage(m, [payload]);
}

describe('live CaptureSource', () => {
  it('decodes frames from the port, emits {meta, sections} and acks each one', async () => {
    const p = provider();
    const src = createLiveCaptureSource(p);
    expect(src.kind).toBe('live');
    const got: CapturedFrame[] = [];
    src.onFrame((f) => got.push(f));
    const ch = new MessageChannel();
    p.give(ch.port2);
    const acks: unknown[] = [];
    ch.port1.onmessage = (e) => acks.push(e.data);
    sendFrame(ch.port1, 7);
    sendFrame(ch.port1, 8);
    await wait(30);
    expect(got.map((f) => f.meta.frameId)).toEqual([7, 8]);
    expect(got[0]!.sections.map((s) => s.name)).toEqual(['rgb', 'depth']);
    expect(got[0]!.receivedAt).toBe(1);
    expect(got[0]!.clockOffsetMs).toBe(2);
    expect(acks).toEqual([
      { type: 'ack', frameId: 7 },
      { type: 'ack', frameId: 8 },
    ]);
    src.close();
    ch.port1.close();
  });

  it('acks even an undecodable frame (so the utility is not stalled) and counts it', async () => {
    const p = provider();
    const src = createLiveCaptureSource(p);
    const ch = new MessageChannel();
    p.give(ch.port2);
    const acks: unknown[] = [];
    ch.port1.onmessage = (e) => acks.push(e.data);
    const junk = new ArrayBuffer(8);
    ch.port1.postMessage({
      type: 'frame',
      frameId: 3,
      receivedAt: 0,
      clockOffsetMs: null,
      payload: junk,
    });
    await wait(30);
    expect(acks).toEqual([{ type: 'ack', frameId: 3 }]);
    expect(src.stats().decodeErrors).toBe(1);
    src.close();
    ch.port1.close();
  });

  it('switches to a new port (page reload / utility restart) and stops listening on close', async () => {
    const p = provider();
    const src = createLiveCaptureSource(p);
    const ids: number[] = [];
    src.onFrame((f) => ids.push(f.meta.frameId));
    const a = new MessageChannel();
    p.give(a.port2);
    sendFrame(a.port1, 1);
    await wait(20);
    const b = new MessageChannel();
    p.give(b.port2);
    sendFrame(a.port1, 2); // old port: closed, ignored
    sendFrame(b.port1, 3);
    await wait(20);
    src.close();
    sendFrame(b.port1, 4);
    await wait(20);
    expect(ids).toEqual([1, 3]);
    a.port1.close();
    b.port1.close();
  });

  it('a subscriber arriving after the last one left asks for a port again and gets frames', async () => {
    const p = provider();
    const hub = createPortHub(p);
    const first: number[] = [];
    const off = hub.subscribe((m) => m.type === 'frame' && first.push(m.frameId));
    const a = new MessageChannel();
    p.give(a.port2);
    off(); // last listener leaves: the port is released
    expect(p.requested).toBe(1);
    const second: number[] = [];
    const off2 = hub.subscribe((m) => m.type === 'frame' && second.push(m.frameId));
    expect(p.requested).toBe(2); // asked the provider for a new port
    const b = new MessageChannel();
    p.give(b.port2);
    sendFrame(b.port1, 9);
    await wait(20);
    expect(second).toEqual([9]);
    off2();
    a.port1.close();
    b.port1.close();
  });

  it('forwards control messages to onControl', async () => {
    const p = provider();
    const src = createLiveCaptureSource(p);
    const kinds: string[] = [];
    src.onControl((m) => kinds.push(m.kind));
    const ch = new MessageChannel();
    p.give(ch.port2);
    ch.port1.postMessage({ type: 'control', message: { kind: 'error', code: 'x', message: 'y' } });
    await wait(20);
    expect(kinds).toEqual(['error']);
    src.close();
    ch.port1.close();
  });
});

describe('input selector', () => {
  it('live and recorded share one port: each source gets its own frames, every frame is acked once', async () => {
    const p = provider();
    const hub = createPortHub(p);
    const live = createCaptureSource('live', hub);
    const rec = createCaptureSource('recorded', hub);
    expect([live.kind, rec.kind]).toEqual(['live', 'recorded']);
    const l: CapturedFrame[] = [];
    const r: CapturedFrame[] = [];
    live.onFrame((f) => l.push(f));
    rec.onFrame((f) => r.push(f));
    const ch = new MessageChannel();
    p.give(ch.port2);
    const acks: unknown[] = [];
    ch.port1.onmessage = (e) => acks.push(e.data);
    sendFrame(ch.port1, 1); // untagged = live
    sendFrame(ch.port1, 2, 'recorded');
    sendFrame(ch.port1, 2, 'recorded'); // a loop repeats ids
    sendFrame(ch.port1, 3, 'live');
    await wait(30);
    expect(l.map((f) => [f.meta.frameId, f.source])).toEqual([
      [1, 'live'],
      [3, 'live'],
    ]);
    expect(r.map((f) => [f.meta.frameId, f.source])).toEqual([
      [2, 'recorded'],
      [2, 'recorded'],
    ]);
    expect(acks).toHaveLength(4);
    expect(p.requested).toBe(1);
    live.close();
    rec.close();
    ch.port1.close();
  });

  it('ndi is reserved', () => {
    expect(() => createCaptureSource('ndi', createPortHub(provider()))).toThrow(/NDI/);
  });
});

describe('parseCaptureTarget', () => {
  it.each([
    [undefined, { kind: 'auto' }],
    ['', { kind: 'auto' }],
    ['auto', { kind: 'auto' }],
    ['wifi', { kind: 'wifi' }],
    ['127.0.0.1:47800', { kind: 'tcp', host: '127.0.0.1', port: 47800 }],
    ['iphone.local', { kind: 'tcp', host: 'iphone.local', port: 47800 }],
    ['usb:3', { kind: 'usb', deviceId: 3 }],
    ['usb:3:47801', { kind: 'usb', deviceId: 3, port: 47801 }],
  ])('%s', (input, expected) => {
    expect(parseCaptureTarget(input)).toEqual(expected);
  });
  it('rejects garbage', () => {
    expect(() => parseCaptureTarget('usb:x')).toThrow();
    expect(() => parseCaptureTarget('h:99999')).toThrow();
  });
});

describe('port hub remote (F5-3b)', () => {
  it('onRemote is passive: no port is asked for; remote messages reach it once a port exists', async () => {
    const p = provider();
    const hub = createPortHub(p);
    const got: string[] = [];
    const offRemote = hub.onRemote((m) => got.push(m.kind));
    expect(p.requested).toBe(0); // remote listening alone costs nothing
    expect(
      hub.send({
        type: 'remote-send',
        message: { kind: 'remoteValues', rev: 1, seq: 0, values: [] },
      }),
    ).toBe(false);
    const frames: number[] = [];
    const off = hub.subscribe((m) => m.type === 'frame' && frames.push(m.frameId));
    const ch = new MessageChannel();
    p.give(ch.port2);
    const sent: unknown[] = [];
    ch.port1.onmessage = (e) => sent.push(e.data);
    ch.port1.postMessage({ type: 'remote', message: { kind: 'remoteOpen', open: true } });
    sendFrame(ch.port1, 4);
    await wait(20);
    expect(got).toEqual(['remoteOpen']);
    expect(frames).toEqual([4]);
    const out: CapturePortInbound = {
      type: 'remote-send',
      message: { kind: 'remoteValues', rev: 1, seq: 2, values: [] },
    };
    expect(hub.send(out)).toBe(true);
    await wait(20);
    expect(sent).toContainEqual(out);
    offRemote();
    ch.port1.postMessage({ type: 'remote', message: { kind: 'remoteOpen', open: false } });
    await wait(20);
    expect(got).toEqual(['remoteOpen']);
    off();
    ch.port1.close();
  });

  it('releasing the port (Stage 3 closed) tells the remote it is closed (F5-R1)', async () => {
    const p = provider();
    const hub = createPortHub(p);
    const got: unknown[] = [];
    hub.onRemote((m) => got.push(m));
    const off = hub.subscribe(() => {});
    const ch = new MessageChannel();
    p.give(ch.port2);
    ch.port1.postMessage({ type: 'remote', message: { kind: 'remoteOpen', open: true } });
    await wait(20);
    off();
    expect(got).toEqual([
      { kind: 'remoteOpen', open: true },
      { kind: 'remoteOpen', open: false },
    ]);
    ch.port1.close();
  });
});
