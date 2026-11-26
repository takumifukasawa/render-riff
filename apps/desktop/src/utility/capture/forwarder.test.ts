import { describe, expect, it } from 'vitest';
import type { CapturePortOutbound } from '../../shared/capture';
import { FrameForwarder, type FramePortLike } from './forwarder';

class FakePort implements FramePortLike {
  posted: CapturePortOutbound[] = [];
  closed = false;
  private cb: ((m: unknown) => void) | null = null;
  postMessage(m: CapturePortOutbound): void {
    this.posted.push(m);
  }
  onMessage(cb: (m: unknown) => void): void {
    this.cb = cb;
  }
  close(): void {
    this.closed = true;
  }
  ack(frameId: number): void {
    this.cb?.({ type: 'ack', frameId });
  }
  frameIds(): number[] {
    return this.posted.flatMap((m) => (m.type === 'frame' ? [m.frameId] : []));
  }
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
    const f = new FrameForwarder({ maxInFlight: 2, queueCapacity: 2 });
    const port = new FakePort();
    f.attach(port);
    const src = new Uint8Array(16).fill(7);
    f.pushFrame({ frameId: 1, payload: src.subarray(4, 12), receivedAt: 5, clockOffsetMs: null });
    const m = port.posted[0]!;
    if (m.type !== 'frame') throw new Error('expected frame');
    expect(m.frameId).toBe(1);
    expect(m.payload).toBeInstanceOf(ArrayBuffer);
    expect(m.payload.byteLength).toBe(8); // exactly the payload, not the whole socket chunk
    expect(m.receivedAt).toBe(5);
    expect(f.stats().framesForwarded).toBe(1);
  });

  it('copies exactly the payload even when it is a view into a Node Buffer chunk', () => {
    const f = new FrameForwarder();
    const port = new FakePort();
    f.attach(port);
    const chunk = Buffer.alloc(64, 1);
    chunk.fill(9, 10, 20);
    f.pushFrame({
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
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 2 });
    const port = new FakePort();
    f.attach(port);
    for (let i = 1; i <= 6; i++) f.pushFrame(frame(i));
    expect(port.frameIds()).toEqual([1]); // 2..4 dropped as 5, 6 arrived
    expect(f.stats()).toMatchObject({ framesForwarded: 1, framesDropped: 3, queueDepth: 2 });
    port.ack(1);
    expect(port.frameIds()).toEqual([1, 5]);
    port.ack(5);
    expect(port.frameIds()).toEqual([1, 5, 6]);
    expect(f.stats().queueDepth).toBe(0);
  });

  it('never drops control messages and does not hold them behind frames waiting for credit', () => {
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 1 });
    const port = new FakePort();
    f.attach(port);
    f.pushFrame(frame(1)); // in flight
    f.pushFrame(frame(2));
    f.pushControl(status);
    f.pushFrame(frame(3)); // drops 2
    for (let i = 0; i < 20; i++) f.pushControl(status);
    // Controls are not gated by frame credits.
    expect(port.posted.filter((m) => m.type === 'control').length).toBe(21);
    port.ack(1);
    expect(port.frameIds()).toEqual([1, 3]);
    expect(f.stats().framesDropped).toBe(1);
  });

  it('holds a bounded backlog while no renderer port is attached, then flushes it', () => {
    const f = new FrameForwarder({ maxInFlight: 2, queueCapacity: 2 });
    for (let i = 1; i <= 5; i++) f.pushFrame(frame(i));
    f.pushControl(status);
    expect(f.stats()).toMatchObject({ framesDropped: 3, queueDepth: 3 });
    const port = new FakePort();
    f.attach(port);
    expect(port.posted.map((m) => (m.type === 'frame' ? m.frameId : 'control'))).toEqual([
      4,
      5,
      'control',
    ]);
  });

  it('a new port (renderer reload) replaces the old one and resets credits', () => {
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    const a = new FakePort();
    f.attach(a);
    f.pushFrame(frame(1)); // never acked by the old page
    f.pushFrame(frame(2));
    const b = new FakePort();
    f.attach(b);
    expect(a.closed).toBe(true);
    expect(b.frameIds()).toEqual([2]);
    a.ack(1); // a stale ack from the old port does not add credit
    f.pushFrame(frame(3));
    expect(b.frameIds()).toEqual([2]);
    b.ack(2);
    expect(b.frameIds()).toEqual([2, 3]);
  });

  it('ignores malformed and unknown-id acks', () => {
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    const port = new FakePort();
    f.attach(port);
    f.pushFrame(frame(1));
    f.pushFrame(frame(2));
    port.ack(99);
    (port as unknown as { cb: (m: unknown) => void }).cb('junk');
    expect(port.frameIds()).toEqual([1]);
  });

  it('reset() drops the backlog (new target) without counting it as renderer drops', () => {
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    f.pushFrame(frame(1));
    f.pushFrame(frame(2));
    f.reset();
    expect(f.stats()).toMatchObject({ queueDepth: 0, framesDropped: 0 });
  });

  it('reset() keeps queued control messages (only frames are forgotten)', () => {
    const f = new FrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    f.pushControl(status);
    f.pushFrame(frame(1));
    f.reset();
    const port = new FakePort();
    f.attach(port);
    expect(port.frameIds()).toEqual([]);
    expect(port.posted.map((m) => m.type)).toEqual(['control']);
  });

  it('counts a repeated frameId as separate credits (loop playback)', () => {
    const f = new FrameForwarder({ maxInFlight: 2, queueCapacity: 8 });
    const port = new FakePort();
    f.attach(port);
    for (let i = 0; i < 5; i++) f.pushFrame(frame(7));
    expect(port.frameIds()).toEqual([7, 7]);
    port.ack(7);
    expect(port.frameIds()).toEqual([7, 7, 7]);
    port.ack(7);
    port.ack(7);
    expect(port.frameIds().length).toBe(5);
  });
});
