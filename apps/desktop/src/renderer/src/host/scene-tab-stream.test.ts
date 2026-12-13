import { describe, expect, it, vi } from 'vitest';
import {
  SCENE_TAB_MAX_IN_FLIGHT,
  clampSceneTabSize,
  createFrameReceiver,
  createFrameSender,
  offerFrameSender,
  postSceneFrame,
  resetFrameSender,
  sceneTabPixelSize,
  setPortFrameReceiver,
  setPortFrameSender,
  subscribeFrameReceiver,
  type PortLike,
  readSceneFrameCamera,
  type SceneFrameCamera,
  type SceneFrameMsg,
} from './scene-tab-stream';

type Posted = { msg: unknown; transfer: Transferable[] | undefined };

/** A port pair: what one end posts is delivered (synchronously) to the other's listeners. */
function fakePorts() {
  const make = () => {
    const listeners = new Map<string, Set<(e: MessageEvent) => void>>();
    const posted: Posted[] = [];
    const port = {
      posted,
      listeners,
      closed: false,
      peer: null as null | { deliver: (type: string, data: unknown) => void },
      postMessage: (msg: unknown, transfer?: Transferable[]) => {
        posted.push({ msg, transfer });
        port.peer?.deliver('message', msg);
      },
      addEventListener: (t: string, l: (e: MessageEvent) => void) => {
        if (!listeners.has(t)) listeners.set(t, new Set());
        listeners.get(t)!.add(l);
      },
      removeEventListener: (t: string, l: (e: MessageEvent) => void) =>
        void listeners.get(t)?.delete(l),
      start: vi.fn(),
      close: vi.fn(() => void (port.closed = true)),
      deliver: (type: string, data: unknown) => {
        for (const l of [...(listeners.get(type) ?? [])]) l({ data } as MessageEvent);
      },
    };
    return port;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return { a, b };
}

const bitmap = (w = 4, h = 3) =>
  ({ width: w, height: h, close: vi.fn() }) as unknown as ImageBitmap & { close: () => void };
const canvas = (w = 4, h = 3) =>
  ({ width: w, height: h }) as unknown as HTMLCanvasElement & { width: number; height: number };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('scene tab stream (SC08)', () => {
  it('posts every frame WITH the bitmap in the transfer list (never a structured clone)', () => {
    const port = { postMessage: vi.fn() };
    const b = bitmap();
    const msg: SceneFrameMsg = { type: 'frame', seq: 1, width: 4, height: 3, sentAt: 0, bitmap: b };
    postSceneFrame(port, msg);
    expect(port.postMessage).toHaveBeenCalledWith(msg, [b]);
  });

  it('tab pixel size = CSS x dpr, clamped; no area = hidden (null)', () => {
    expect(sceneTabPixelSize(480, 270, 2)).toEqual({ width: 960, height: 540 });
    expect(sceneTabPixelSize(100.4, 50.2, 1)).toEqual({ width: 100, height: 50 });
    expect(sceneTabPixelSize(5000, 10, 2)).toEqual({ width: 4096, height: 20 });
    expect(sceneTabPixelSize(100, 100, 0)).toEqual({ width: 100, height: 100 });
    expect(sceneTabPixelSize(0, 300, 2)).toBeNull();
    expect(sceneTabPixelSize(300, Number.NaN, 2)).toBeNull();
    // the output re-checks what comes off the port
    expect(clampSceneTabSize(960.4, 540)).toEqual({ width: 960, height: 540 });
    expect(clampSceneTabSize(99999, 2)).toEqual({ width: 4096, height: 2 });
    expect(clampSceneTabSize(0, 10)).toBeNull();
    expect(clampSceneTabSize('10', 10)).toBeNull();
    expect(clampSceneTabSize(Infinity, 10)).toBeNull();
  });

  it(`keeps at most ${SCENE_TAB_MAX_IN_FLIGHT} frames in flight and drops the rest until acked`, async () => {
    const { a } = fakePorts();
    a.peer = null; // nobody acks
    const snaps: ImageBitmap[] = [];
    const s = createFrameSender({
      snapshot: async () => {
        const b = bitmap();
        snaps.push(b);
        return b;
      },
    });
    expect(offerFrameSender(s, canvas())).toBe('idle');
    setPortFrameSender(s, a as unknown as PortLike);
    expect(a.start).toHaveBeenCalled();
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('dropped');
    await flush();
    expect(s.stats).toMatchObject({ sent: 2, dropped: 1, acked: 0, errors: 0 });
    expect(a.posted.map((p) => (p.msg as SceneFrameMsg).seq)).toEqual([1, 2]);
    for (const p of a.posted) expect(p.transfer).toEqual([(p.msg as SceneFrameMsg).bitmap]);
    // one ack frees one place
    a.deliver('message', { type: 'ack', seq: 1 });
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('dropped');
    expect(s.stats.postMs.length).toBe(2);
    expect(s.stats.createMs.length).toBe(2);
  });

  it('an ack frees a place only for a frame in flight (R413, review 4b A6)', async () => {
    const { a } = fakePorts();
    a.peer = null; // acks are delivered by hand
    const s = createFrameSender({ snapshot: async () => bitmap() });
    setPortFrameSender(s, a as unknown as PortLike);
    offerFrameSender(s, canvas());
    offerFrameSender(s, canvas());
    await flush();
    expect(s.inFlight).toBe(2);
    // unknown, duplicate, malformed acks: nothing is freed
    a.deliver('message', { type: 'ack', seq: 7 });
    a.deliver('message', { type: 'ack' });
    a.deliver('message', { type: 'ack', seq: '1' });
    expect(s.inFlight).toBe(2);
    expect(offerFrameSender(s, canvas())).toBe('dropped');
    a.deliver('message', { type: 'ack', seq: 1 });
    a.deliver('message', { type: 'ack', seq: 1 }); // a duplicate
    expect(s.inFlight).toBe(1);
    expect(s.stats.acked).toBe(1);
    // -1 = a frame the editor could not read: frees the oldest frame in flight
    a.deliver('message', { type: 'ack', seq: -1 });
    expect(s.inFlight).toBe(0);
    a.deliver('message', { type: 'ack', seq: -1 }); // nothing in flight: ignored
    a.deliver('message', { type: 'ack', seq: 2 }); // already freed by the -1
    expect(s.inFlight).toBe(0);
    expect(s.stats.acked).toBe(2);
    // the cap holds: two more go out, the third is dropped
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('dropped');
  });

  it('a new link closes the old port, resets the in-flight count and closes bitmaps of the old link', async () => {
    const one = fakePorts().a;
    const two = fakePorts().a;
    one.peer = null;
    two.peer = null;
    let resolve: ((b: ImageBitmap) => void) | null = null;
    const s = createFrameSender({ snapshot: () => new Promise((r) => (resolve = r)) });
    setPortFrameSender(s, one as unknown as PortLike);
    expect(offerFrameSender(s, canvas())).toBe('sent');
    const late = bitmap();
    setPortFrameSender(s, two as unknown as PortLike);
    expect(one.close).toHaveBeenCalled();
    expect(s.inFlight).toBe(0);
    resolve!(late);
    await flush();
    expect(late.close).toHaveBeenCalled();
    expect(one.posted).toEqual([]);
    expect(two.posted).toEqual([]);
    // acks on the old port no longer count
    one.deliver('message', { type: 'ack', seq: 1 });
    expect(s.stats.acked).toBe(0);
    setPortFrameSender(s, null);
    expect(two.close).toHaveBeenCalled();
    expect(offerFrameSender(s, canvas())).toBe('idle');
  });

  it('a failed snapshot frees its place and is counted', async () => {
    const { a } = fakePorts();
    a.peer = null;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = createFrameSender({ snapshot: () => Promise.reject(new Error('lost')) });
    setPortFrameSender(s, a as unknown as PortLike);
    offerFrameSender(s, canvas());
    offerFrameSender(s, canvas());
    await flush();
    expect(s.stats.errors).toBe(2);
    expect(s.inFlight).toBe(0);
    warn.mockRestore();
  });

  it('RV02: a snapshot that never settles frees its place after the timeout; its late bitmap is closed', async () => {
    const { a } = fakePorts();
    a.peer = null;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const timers: Array<() => void> = [];
    const resolves: Array<(b: ImageBitmap) => void> = [];
    const s = createFrameSender({
      snapshot: () => new Promise((r) => resolves.push(r)),
      setTimer: (cb) => timers.push(cb),
      clearTimer: () => {},
    });
    setPortFrameSender(s, a as unknown as PortLike);
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('sent');
    expect(offerFrameSender(s, canvas())).toBe('dropped'); // wedged: 2 hung snapshots
    for (const t of timers.splice(0)) t(); // the timeout
    expect(s.inFlight).toBe(0);
    expect(s.stats.timeouts).toBe(2);
    expect(offerFrameSender(s, canvas())).toBe('sent'); // the stream goes on
    const late = bitmap();
    resolves[0]!(late);
    await flush();
    expect(late.close).toHaveBeenCalled(); // never posted
    expect(a.posted).toEqual([]);
    expect(s.inFlight).toBe(1); // only the new one
    warn.mockRestore();
  });

  it('RV02: a device loss reset frees every place; snapshots of the old device are closed', async () => {
    const { a } = fakePorts();
    a.peer = null;
    const resolves: Array<(b: ImageBitmap) => void> = [];
    const s = createFrameSender({ snapshot: () => new Promise((r) => resolves.push(r)) });
    setPortFrameSender(s, a as unknown as PortLike);
    offerFrameSender(s, canvas());
    offerFrameSender(s, canvas());
    expect(offerFrameSender(s, canvas())).toBe('dropped');
    resetFrameSender(s);
    expect(s.inFlight).toBe(0);
    expect(a.close).not.toHaveBeenCalled(); // the port stays
    const late = bitmap();
    resolves[0]!(late);
    await flush();
    expect(late.close).toHaveBeenCalled();
    expect(a.posted).toEqual([]);
    expect(offerFrameSender(s, canvas())).toBe('sent');
  });

  it('sender -> receiver: drawn, acked, size reported; an undrawn bitmap is closed', async () => {
    const { a, b } = fakePorts();
    const drawn: ImageBitmap[] = [];
    let take = true;
    const r = createFrameReceiver({
      draw: (bmp) => {
        drawn.push(bmp);
        return take;
      },
    });
    const changes = vi.fn();
    subscribeFrameReceiver(r, changes);
    setPortFrameReceiver(r, b as unknown as PortLike);
    expect(changes).toHaveBeenCalledTimes(1); // "waiting for output" again
    const s = createFrameSender({
      snapshot: async (src) => bitmap((src as HTMLCanvasElement).width, 3),
    });
    setPortFrameSender(s, a as unknown as PortLike);
    for (let i = 0; i < 5; i++) {
      offerFrameSender(s, canvas(8, 3));
      await flush();
    }
    expect(s.stats).toMatchObject({ sent: 5, acked: 5, dropped: 0 });
    expect(r.stats.received).toBe(5);
    expect(r.stats.size).toEqual({ width: 8, height: 3 });
    expect(changes).toHaveBeenCalledTimes(2); // + the first frame (size known)
    take = false;
    offerFrameSender(s, canvas(16, 3));
    await flush();
    expect((drawn.at(-1) as unknown as { close: () => void }).close).toHaveBeenCalled();
    expect(r.stats.size).toEqual({ width: 16, height: 3 });
    // a frame that cannot be deserialised is acked so the sender goes on
    b.deliver('messageerror', null);
    expect(r.stats.errors).toBe(1);
    expect(b.posted.at(-1)!.msg).toEqual({ type: 'ack', seq: -1 });
    // a new port: no frame yet
    setPortFrameReceiver(r, null);
    expect(b.close).toHaveBeenCalled();
    expect(r.stats.size).toBeNull();
  });

  it('SC04: the camera travels with its frame; a malformed one reaches the editor as null', async () => {
    const { a, b } = fakePorts();
    const cams: (SceneFrameCamera | null)[] = [];
    const r = createFrameReceiver({
      draw: (_bmp, cam) => {
        cams.push(cam);
        return true;
      },
    });
    setPortFrameReceiver(r, b as unknown as PortLike);
    const s = createFrameSender({ snapshot: async () => bitmap(8, 3) });
    setPortFrameSender(s, a as unknown as PortLike);
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const cam: SceneFrameCamera = { view: id, proj: id.map((x) => x * 2), width: 8, height: 3 };
    offerFrameSender(s, canvas(8, 3), cam);
    await flush();
    expect((a.posted[0]!.msg as SceneFrameMsg).cam).toEqual(cam);
    expect(cams).toEqual([cam]);
    offerFrameSender(s, canvas(8, 3));
    await flush();
    expect('cam' in (a.posted.at(-1)!.msg as object)).toBe(false);
    expect(cams.at(-1)).toBeNull();
    expect(readSceneFrameCamera({ ...cam, view: id.slice(1) })).toBeNull();
    expect(readSceneFrameCamera({ ...cam, proj: [...id.slice(1), Number.NaN] })).toBeNull();
    expect(readSceneFrameCamera({ ...cam, width: 0 })).toBeNull();
    expect(readSceneFrameCamera('x')).toBeNull();
    expect(readSceneFrameCamera(cam)).toEqual(cam);
    // RF02: the batch the frame shows (an integer; anything else is dropped, the frame stays)
    expect(readSceneFrameCamera({ ...cam, docSeq: 12 })).toEqual({ ...cam, docSeq: 12 });
    expect(readSceneFrameCamera({ ...cam, docSeq: 1.5 })).toEqual(cam);
    expect(readSceneFrameCamera({ ...cam, docSeq: '3' })).toEqual(cam);
    // G401: the cameras of the frame; a malformed entry is dropped, the frame stays
    const v = { id: 'vc', c2w: id, proj: id, live: true };
    expect(
      readSceneFrameCamera({ ...cam, cameras: [v, { id: 'bad', c2w: id.slice(1), proj: id }, 3] }),
    ).toEqual({ ...cam, cameras: [v] });
    // G402: the Main Camera entry keeps its flag
    const m = { id: 'main', c2w: id, proj: id, live: false, main: true };
    expect(readSceneFrameCamera({ ...cam, cameras: [m] })).toEqual({ ...cam, cameras: [m] });
    // SA04b: the scripts' override patch the frame rendered with; a malformed one is dropped
    const overrides = { cube: { transform: { t: [0, 1.5, 0] } } };
    expect(readSceneFrameCamera({ ...cam, overrides })).toEqual({ ...cam, overrides });
    expect(
      readSceneFrameCamera({ ...cam, overrides: { cube: { transform: { t: [0] } } } }),
    ).toEqual(cam);
    // TBR2: the selection's effective values with their {director: tick} stamp; malformed: dropped
    const effective = { held: overrides, stamp: { 'dir\u0000c': 4800 } };
    expect(readSceneFrameCamera({ ...cam, effective })).toEqual({ ...cam, effective });
    expect(
      readSceneFrameCamera({ ...cam, effective: { held: overrides, stamp: { x: 'a' } } }),
    ).toEqual(cam);
  });
});
