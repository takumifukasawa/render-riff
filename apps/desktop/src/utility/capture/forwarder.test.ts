import { describe, expect, it } from 'vitest';
import type { CapturePortOutbound } from '../../shared/capture';
import {
  type FramePortLike,
  createFrameForwarder,
  attachFrameForwarder,
  pushFrameFrameForwarder,
  statsFrameForwarder,
  pushControlFrameForwarder,
  resetFrameForwarder,
} from './forwarder';
type FakePort = FramePortLike & {
  posted: CapturePortOutbound[];
  closed: boolean;
  cb: ((m: unknown) => void) | null;
  postMessage(m: CapturePortOutbound): void;
  onMessage(cb: (m: unknown) => void): void;
  close(): void;
};

function createFakePort(): FakePort {
  const self: FakePort = {
    posted: [],
    closed: false,
    cb: null,
    postMessage: (m) => postMessageFakePort(self, m),
    onMessage: (cb) => onMessageFakePort(self, cb),
    close: () => closeFakePort(self),
  };
  return self;
}

function postMessageFakePort(self: FakePort, m: CapturePortOutbound): void {
  self.posted.push(m);
}

function onMessageFakePort(self: FakePort, cb: (m: unknown) => void): void {
  self.cb = cb;
}

function closeFakePort(self: FakePort): void {
  self.closed = true;
}

function ackFakePort(self: FakePort, frameId: number): void {
  self.cb?.({ type: 'ack', frameId });
}

function frameIdsFakePort(self: FakePort): number[] {
  return self.posted.flatMap((m) => (m.type === 'frame' ? [m.frameId] : []));
}

const frame = (id: number, bytes = 4) => ({
  frameId: id,
  payload: new Uint8Array(bytes).fill(id & 0xff),
  receivedAt: 1000 + id,
  clockOffsetMs: 5,
});
const status = {
  kind: 'status' as const,
  status: {
    state: 'streaming',
    fps: 30,
    framesSent: 1,
    framesDropped: 0,
    personMaskSupported: true,
  },
};

describe('FrameForwarder', () => {
  it('posts frames as owned ArrayBuffers with id, time and offset', () => {
    const f = createFrameForwarder({ maxInFlight: 2, queueCapacity: 2 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    const src = new Uint8Array(16).fill(7);
    pushFrameFrameForwarder(f, {
      frameId: 1,
      payload: src.subarray(4, 12),
      receivedAt: 5,
      clockOffsetMs: null,
    });
    const m = port.posted[0]!;
    if (m.type !== 'frame') throw new Error('expected frame');
    expect(m.frameId).toBe(1);
    expect(m.payload).toBeInstanceOf(ArrayBuffer);
    expect(m.payload.byteLength).toBe(8); // exactly the payload, not the whole socket chunk
    expect(m.receivedAt).toBe(5);
    expect(statsFrameForwarder(f).framesForwarded).toBe(1);
  });

  it('copies exactly the payload even when it is a view into a Node Buffer chunk', () => {
    const f = createFrameForwarder();
    const port = createFakePort();
    attachFrameForwarder(f, port);
    const chunk = Buffer.alloc(64, 1);
    chunk.fill(9, 10, 20);
    pushFrameFrameForwarder(f, {
      frameId: 1,
      payload: chunk.subarray(10, 20),
      receivedAt: 0,
      clockOffsetMs: null,
    });
    const m = port.posted[0]!;
    if (m.type !== 'frame') throw new Error('expected frame');
    expect(m.payload.byteLength).toBe(10);
    expect([...new Uint8Array(m.payload)]).toEqual(new Array(10).fill(9));
    chunk.fill(0); // the socket chunk being reused does not affect the posted copy
    expect(new Uint8Array(m.payload)[0]).toBe(9);
  });

  it('limits frames in flight and drops the oldest queued frames when the renderer is behind', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 2 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    for (let i = 1; i <= 6; i++) pushFrameFrameForwarder(f, frame(i));
    expect(frameIdsFakePort(port)).toEqual([1]); // 2..4 dropped as 5, 6 arrived
    expect(statsFrameForwarder(f)).toMatchObject({
      framesForwarded: 1,
      framesDropped: 3,
      queueDepth: 2,
    });
    ackFakePort(port, 1);
    expect(frameIdsFakePort(port)).toEqual([1, 5]);
    ackFakePort(port, 5);
    expect(frameIdsFakePort(port)).toEqual([1, 5, 6]);
    expect(statsFrameForwarder(f).queueDepth).toBe(0);
  });

  it('never drops control messages and does not hold them behind frames waiting for credit', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 1 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    pushFrameFrameForwarder(f, frame(1)); // in flight
    pushFrameFrameForwarder(f, frame(2));
    pushControlFrameForwarder(f, status);
    pushFrameFrameForwarder(f, frame(3)); // drops 2
    for (let i = 0; i < 20; i++) pushControlFrameForwarder(f, status);
    // Controls are not gated by frame credits.
    expect(port.posted.filter((m) => m.type === 'control').length).toBe(21);
    ackFakePort(port, 1);
    expect(frameIdsFakePort(port)).toEqual([1, 3]);
    expect(statsFrameForwarder(f).framesDropped).toBe(1);
  });

  it('holds a bounded backlog while no renderer port is attached, then flushes it', () => {
    const f = createFrameForwarder({ maxInFlight: 2, queueCapacity: 2 });
    for (let i = 1; i <= 5; i++) pushFrameFrameForwarder(f, frame(i));
    pushControlFrameForwarder(f, status);
    expect(statsFrameForwarder(f)).toMatchObject({ framesDropped: 3, queueDepth: 3 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    expect(port.posted.map((m) => (m.type === 'frame' ? m.frameId : 'control'))).toEqual([
      4,
      5,
      'control',
    ]);
  });

  it('a new port (renderer reload) replaces the old one and resets credits', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    const a = createFakePort();
    attachFrameForwarder(f, a);
    pushFrameFrameForwarder(f, frame(1)); // never acked by the old page
    pushFrameFrameForwarder(f, frame(2));
    const b = createFakePort();
    attachFrameForwarder(f, b);
    expect(a.closed).toBe(true);
    expect(frameIdsFakePort(b)).toEqual([2]);
    ackFakePort(a, 1); // a stale ack from the old port does not add credit
    pushFrameFrameForwarder(f, frame(3));
    expect(frameIdsFakePort(b)).toEqual([2]);
    ackFakePort(b, 2);
    expect(frameIdsFakePort(b)).toEqual([2, 3]);
  });

  it('ignores malformed and unknown-id acks', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    pushFrameFrameForwarder(f, frame(1));
    pushFrameFrameForwarder(f, frame(2));
    ackFakePort(port, 99);
    (port as unknown as { cb: (m: unknown) => void }).cb('junk');
    expect(frameIdsFakePort(port)).toEqual([1]);
  });

  it('reset() drops the backlog (new target) without counting it as renderer drops', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    pushFrameFrameForwarder(f, frame(1));
    pushFrameFrameForwarder(f, frame(2));
    resetFrameForwarder(f);
    expect(statsFrameForwarder(f)).toMatchObject({ queueDepth: 0, framesDropped: 0 });
  });

  it('reset() keeps queued control messages (only frames are forgotten)', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    pushControlFrameForwarder(f, status);
    pushFrameFrameForwarder(f, frame(1));
    resetFrameForwarder(f);
    const port = createFakePort();
    attachFrameForwarder(f, port);
    expect(frameIdsFakePort(port)).toEqual([]);
    expect(port.posted.map((m) => m.type)).toEqual(['control']);
  });

  it('counts a repeated frameId as separate credits (loop playback)', () => {
    const f = createFrameForwarder({ maxInFlight: 2, queueCapacity: 8 });
    const port = createFakePort();
    attachFrameForwarder(f, port);
    for (let i = 0; i < 5; i++) pushFrameFrameForwarder(f, frame(7));
    expect(frameIdsFakePort(port)).toEqual([7, 7]);
    ackFakePort(port, 7);
    expect(frameIdsFakePort(port)).toEqual([7, 7, 7]);
    ackFakePort(port, 7);
    ackFakePort(port, 7);
    expect(frameIdsFakePort(port).length).toBe(5);
  });
});
