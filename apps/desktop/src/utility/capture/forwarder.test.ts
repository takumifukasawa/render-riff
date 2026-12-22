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
  pushRemoteInputFrameForwarder,
  pushRemoteOpenFrameForwarder,
  flushRemoteFrameForwarder,
  MAX_QUEUED_CONTROLS,
  MAX_COALESCED_WRITES,
} from './forwarder';
import type { RemoteInputMessage } from '@render-riff/frame-format';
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

/**
 * Attach, check the remote open state every attach posts first (F5-R1), and drop it from
 * `posted` so a test reads only what came after.
 */
function attach(f: ReturnType<typeof createFrameForwarder>, port: FakePort): void {
  attachFrameForwarder(f, port);
  const at = port.posted.findIndex((m) => m.type === 'remote');
  expect(port.posted[at]).toEqual({
    type: 'remote',
    message: { kind: 'remoteOpen', open: f.remote.open },
  });
  port.posted.splice(at, 1);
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
    attach(f, port);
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
    attach(f, port);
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
    attach(f, port);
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
    attach(f, port);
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
    attach(f, port);
    expect(port.posted.map((m) => (m.type === 'frame' ? m.frameId : 'control'))).toEqual([
      4,
      5,
      'control',
    ]);
  });

  it('a new port (renderer reload) replaces the old one and resets credits', () => {
    const f = createFrameForwarder({ maxInFlight: 1, queueCapacity: 4 });
    const a = createFakePort();
    attach(f, a);
    pushFrameFrameForwarder(f, frame(1)); // never acked by the old page
    pushFrameFrameForwarder(f, frame(2));
    const b = createFakePort();
    attach(f, b);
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
    attach(f, port);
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
    attach(f, port);
    expect(frameIdsFakePort(port)).toEqual([]);
    expect(port.posted.map((m) => m.type)).toEqual(['control']);
  });

  it('counts a repeated frameId as separate credits (loop playback)', () => {
    const f = createFrameForwarder({ maxInFlight: 2, queueCapacity: 8 });
    const port = createFakePort();
    attach(f, port);
    for (let i = 0; i < 5; i++) pushFrameFrameForwarder(f, frame(7));
    expect(frameIdsFakePort(port)).toEqual([7, 7]);
    ackFakePort(port, 7);
    expect(frameIdsFakePort(port)).toEqual([7, 7, 7]);
    ackFakePort(port, 7);
    ackFakePort(port, 7);
    expect(frameIdsFakePort(port).length).toBe(5);
  });
});

const input = (
  seq: number,
  writes: [string, number][] = [],
  press: string[] = [],
  extra: Partial<RemoteInputMessage> = {},
): RemoteInputMessage => ({
  kind: 'remoteInput',
  rev: 1,
  seq,
  t: 100 + seq,
  writes: writes.map(([id, n]) => ({ id, n })),
  press,
  ...extra,
});

function remoteOf(port: FakePort) {
  return port.posted.flatMap((m) => (m.type === 'remote' ? [m.message] : []));
}

/** A forwarder whose deferred flush runs only when the test calls `flushRemoteFrameForwarder`. */
function manual(opts: { maxInFlight?: number; queueCapacity?: number } = {}) {
  return createFrameForwarder({ ...opts, defer: () => {} });
}

describe('FrameForwarder remote', () => {
  it('coalesces writes-only inputs to the latest value per id, keeping the newest seq', () => {
    const f = manual();
    const port = createFakePort();
    attach(f, port);
    pushRemoteInputFrameForwarder(
      f,
      input(1, [
        ['a', 0.1],
        ['b', 0.2],
      ]),
    );
    pushRemoteInputFrameForwarder(f, input(2, [['a', 0.3]]));
    pushRemoteInputFrameForwarder(
      f,
      input(3, [
        ['c', 0.4],
        ['b', 0.5],
      ]),
    );
    expect(remoteOf(port)).toEqual([]);
    flushRemoteFrameForwarder(f);
    expect(remoteOf(port)).toEqual([
      input(3, [
        ['a', 0.3],
        ['b', 0.5],
        ['c', 0.4],
      ]),
    ]);
    expect(f.remote.inputsCoalesced).toBe(2);
  });

  it('keeps every press in order: an input with presses is never merged into a later one', () => {
    const f = manual();
    const port = createFakePort();
    attach(f, port);
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]]));
    pushRemoteInputFrameForwarder(f, input(2, [['a', 0.2]], ['go']));
    pushRemoteInputFrameForwarder(f, input(3, [], ['go']));
    pushRemoteInputFrameForwarder(f, input(4, [], [], { action: { op: 'timeline.play' } }));
    pushRemoteInputFrameForwarder(f, input(5, [['a', 0.9]]));
    flushRemoteFrameForwarder(f);
    expect(remoteOf(port)).toEqual([
      // writes-only 1 folds into 2 (its writes come first anyway)
      input(2, [['a', 0.2]], ['go']),
      input(3, [], ['go']),
      input(4, [], [], { action: { op: 'timeline.play' } }),
      input(5, [['a', 0.9]]),
    ]);
  });

  it('does not merge inputs for different surface revisions', () => {
    const f = manual();
    const port = createFakePort();
    attach(f, port);
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]]));
    pushRemoteInputFrameForwarder(f, input(2, [['a', 0.2]], [], { rev: 2 }));
    flushRemoteFrameForwarder(f);
    expect(remoteOf(port).map((m) => m.kind === 'remoteInput' && m.rev)).toEqual([1, 2]);
  });

  it('caps the distinct ids of one coalesced input: past the cap the pending one is sent first', () => {
    const f = manual();
    const port = createFakePort();
    attach(f, port);
    for (let i = 0; i <= MAX_COALESCED_WRITES; i++) {
      pushRemoteInputFrameForwarder(f, input(i + 1, [[`p${i}`, 0.5]]));
    }
    flushRemoteFrameForwarder(f);
    const sent = remoteOf(port);
    expect(sent.length).toBe(2);
    expect(sent[0]!.kind === 'remoteInput' && sent[0]!.writes.length).toBe(MAX_COALESCED_WRITES);
  });

  it('drops remote input while no port is attached (nothing is queued)', () => {
    const f = manual();
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]], ['go']));
    const port = createFakePort();
    attach(f, port);
    flushRemoteFrameForwarder(f);
    expect(remoteOf(port)).toEqual([]);
    expect(f.remote.inputsDropped).toBe(1);
  });

  it('flushes on the default deferral after a burst (one post per burst)', async () => {
    const f = createFrameForwarder();
    const port = createFakePort();
    attach(f, port);
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]]));
    pushRemoteInputFrameForwarder(f, input(2, [['a', 0.2]]));
    await Promise.resolve();
    expect(remoteOf(port)).toEqual([input(2, [['a', 0.2]])]);
    expect(f.remote.inputsForwarded).toBe(1);
  });

  it('posts the open state, sends pending input before a close, and resends open on a new port', () => {
    const f = manual();
    const p1 = createFakePort();
    attachFrameForwarder(f, p1);
    expect(remoteOf(p1)).toEqual([{ kind: 'remoteOpen', open: false }]);
    p1.posted.length = 0;
    pushRemoteOpenFrameForwarder(f, true);
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]]));
    pushRemoteOpenFrameForwarder(f, false);
    expect(remoteOf(p1)).toEqual([
      { kind: 'remoteOpen', open: true },
      input(1, [['a', 0.1]]),
      { kind: 'remoteOpen', open: false },
    ]);
    pushRemoteOpenFrameForwarder(f, true);
    const p2 = createFakePort();
    attachFrameForwarder(f, p2);
    expect(p1.closed).toBe(true);
    expect(remoteOf(p2)).toEqual([{ kind: 'remoteOpen', open: true }]);
  });

  it('remembers the open state while no port is attached and tells the port when it comes', () => {
    const f = manual();
    pushRemoteOpenFrameForwarder(f, true);
    const port = createFakePort();
    attachFrameForwarder(f, port);
    expect(remoteOf(port)).toEqual([{ kind: 'remoteOpen', open: true }]);
    const p2 = createFakePort();
    pushRemoteOpenFrameForwarder(f, false);
    attachFrameForwarder(f, p2);
    // F5-R1: a closed state is stated too (a renderer that still thinks it is open closes)
    expect(remoteOf(p2)).toEqual([{ kind: 'remoteOpen', open: false }]);
  });

  it('drops input pending for the old port when the port is replaced', () => {
    const f = manual();
    attach(f, createFakePort());
    pushRemoteInputFrameForwarder(f, input(1, [['a', 0.1]]));
    const p2 = createFakePort();
    attach(f, p2);
    flushRemoteFrameForwarder(f);
    expect(remoteOf(p2)).toEqual([]);
    expect(f.remote.inputsDropped).toBe(1);
  });

  it('hands remote-send from the current port to onRemoteSend; ignores malformed and old ports', () => {
    const f = manual();
    const got: unknown[] = [];
    f.onRemoteSend = (m) => got.push(m);
    const p1 = createFakePort();
    attach(f, p1);
    const values = { kind: 'remoteValues', rev: 1, seq: 0, values: [] };
    p1.cb?.({ type: 'remote-send', message: values });
    p1.cb?.({ type: 'remote-send', message: { kind: 'remoteInput' } });
    p1.cb?.({ type: 'remote-send', message: null });
    p1.cb?.({ type: 'remote-send' });
    const old = p1.cb;
    attach(f, createFakePort());
    old?.({ type: 'remote-send', message: values });
    expect(got).toEqual([values]);
  });

  it('caps control messages queued while no port is attached (oldest dropped)', () => {
    const f = manual();
    for (let i = 0; i < MAX_QUEUED_CONTROLS + 5; i++) {
      pushControlFrameForwarder(f, { ...status, status: { ...status.status, framesSent: i } });
    }
    expect(f.controlsDropped).toBe(5);
    const port = createFakePort();
    attach(f, port);
    const sent = port.posted.flatMap((m) =>
      m.type === 'control' && m.message.kind === 'status' ? [m.message.status.framesSent] : [],
    );
    expect(sent.length).toBe(MAX_QUEUED_CONTROLS);
    expect(sent[0]).toBe(5);
  });
});
