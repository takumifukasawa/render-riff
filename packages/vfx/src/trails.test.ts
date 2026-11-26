import { describe, expect, it } from 'vitest';
import {
  EVENT_BYTES,
  EventBuffersSim,
  eventBufferBytes,
  eventsInFrame,
  MAX_EVENTS_PER_FRAME,
  pointIndex,
  pointT,
  ringSlot,
  segmentCount,
  segmentSeqs,
  stripAlpha,
  stripPointsBytes,
  stripStateBytes,
  stripStateOffsets,
  StripPoolSim,
  stripWidth,
} from './trails';

describe('event rate per head', () => {
  it('60 events/s at 60 fps = one event per frame, none lost or doubled over a whole life', () => {
    const dt = 1 / 60;
    let total = 0;
    for (let i = 0; i < 84; i++) total += eventsInFrame(i * dt, (i + 1) * dt, 60).count; // 1.4 s
    expect(total).toBe(84);
  });

  it('the count over any frame split follows age * rate (phase is the head age)', () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 30, 0.05]) {
      let total = 0;
      for (let i = 0; i < 200; i++) total += eventsInFrame(i * dt, (i + 1) * dt, 60, 1000).count;
      expect(Math.abs(total - 200 * dt * 60)).toBeLessThan(1 + 1e-6);
    }
  });

  it('catches up at low fps up to the per-frame cap, ages are the event instants', () => {
    const r = eventsInFrame(0, 0.1, 60);
    expect(r.count).toBe(6);
    expect(r.ages[0]).toBeCloseTo(1 / 60);
    expect(r.ages[5]).toBeCloseTo(6 / 60);
    expect(eventsInFrame(0, 10, 60).count).toBe(MAX_EVENTS_PER_FRAME);
    expect(eventsInFrame(0, 1, 0).count).toBe(0);
    expect(eventsInFrame(0.5, 0.5, 60).count).toBe(0);
  });
});

describe('ring indexing', () => {
  it('seq maps to slot seq % points and the strip base offset', () => {
    expect(ringSlot(0, 32)).toBe(0);
    expect(ringSlot(31, 32)).toBe(31);
    expect(ringSlot(32, 32)).toBe(0);
    expect(ringSlot(70, 32)).toBe(6);
    expect(pointIndex(3, 70, 32)).toBe(3 * 32 + 6);
    expect(pointIndex(511, 31, 32)).toBe(512 * 32 - 1);
  });

  it('segments run newest first and cover points - 1 once the ring is full', () => {
    expect(segmentCount(0, 32)).toBe(0);
    expect(segmentCount(1, 32)).toBe(0);
    expect(segmentCount(2, 32)).toBe(1);
    expect(segmentCount(32, 32)).toBe(31);
    expect(segmentCount(1000, 32)).toBe(31);
    expect(segmentSeqs(10, 0)).toEqual({ a: 8, b: 9 });
    expect(segmentSeqs(100, 30)).toEqual({ a: 68, b: 69 });
  });

  it('buffer sizes follow the WGSL structs (48 B events, 16 B headers)', () => {
    expect(EVENT_BYTES).toBe(48);
    expect(eventBufferBytes(16384)).toBe(16 + 16384 * 48);
    expect(stripStateBytes(512)).toBe(16 + 512 * 4 + 512 * 16);
    expect(stripPointsBytes({ stripCount: 512, points: 32, eventCapacity: 1 })).toBe(512 * 32 * 48);
    expect(stripStateOffsets(512)).toEqual({ free: 0, freeList: 16, strips: 16 + 2048 });
  });
});

describe('width / alpha over life', () => {
  it('width goes widthStart -> widthEnd, alpha 1 -> 0, curves bend them', () => {
    expect(pointT(0, 0.15)).toBe(0);
    expect(pointT(0.075, 0.15)).toBeCloseTo(0.5);
    expect(pointT(1, 0.15)).toBe(1);
    expect(stripWidth(0, 0.025, 0.01, 1)).toBeCloseTo(0.025);
    expect(stripWidth(1, 0.025, 0.01, 1)).toBeCloseTo(0.01);
    expect(stripWidth(0.5, 0.025, 0.01, 1)).toBeCloseTo(0.0175);
    expect(stripWidth(0.5, 0.025, 0.01, 2)).toBeCloseTo(0.025 - 0.015 * 0.25);
    expect(stripAlpha(0, 1)).toBe(1);
    expect(stripAlpha(1, 1)).toBe(0);
    expect(stripAlpha(0.5, 2)).toBeCloseTo(0.25);
  });
});

describe('GPU event buffers (ping-pong)', () => {
  it('events appended in frame N are consumed in frame N+1, not N', () => {
    const b = new EventBuffersSim(8);
    expect(b.beginFrame().read).toEqual([]);
    b.append({ strip: 1, seq: 0, time: 0 });
    b.append({ strip: 2, seq: 0, time: 0 });
    const f2 = b.beginFrame();
    expect(f2.read.map((e) => e.strip)).toEqual([1, 2]);
    expect(f2.dispatchWorkgroups).toBe(1);
    b.append({ strip: 3, seq: 0, time: 0.016 });
    const f3 = b.beginFrame();
    expect(f3.read.map((e) => e.strip)).toEqual([3]);
    expect(b.beginFrame().read).toEqual([]);
  });

  it('counts past capacity are dropped (counter keeps counting) and the dispatch is clamped', () => {
    const b = new EventBuffersSim(100);
    for (let i = 0; i < 130; i++) b.append({ strip: 0, seq: i, time: 0 });
    expect(b.written).toBe(130);
    expect(b.dropped).toBe(30);
    const f = b.beginFrame();
    expect(f.read.length).toBe(100);
    expect(f.dispatchWorkgroups).toBe(2); // ceil(100 / 64)
    expect(b.written).toBe(0);
    expect(b.dropped).toBe(0);
  });

  it('dispatch size is ceil(count / 64)', () => {
    for (const [n, wg] of [
      [0, 0],
      [1, 1],
      [64, 1],
      [65, 2],
      [1024, 16],
    ] as const) {
      const b = new EventBuffersSim(4096);
      for (let i = 0; i < n; i++) b.append({ strip: 0, seq: i, time: 0 });
      expect(b.beginFrame().dispatchWorkgroups).toBe(wg);
    }
  });
});

describe('strip allocation', () => {
  const cfg = { stripCount: 4, points: 8 };

  it('starts with every strip free; alloc pops the stack and returns -1 when empty', () => {
    const p = new StripPoolSim(cfg);
    expect(p.freeCount).toBe(4);
    const ids = [p.alloc(), p.alloc(), p.alloc(), p.alloc()];
    expect(ids).toEqual([0, 1, 2, 3]); // freeList[i] = n - 1 - i, popped from the top
    expect(new Set(ids).size).toBe(4);
    expect(p.alloc()).toBe(-1);
    expect(p.inUse).toBe(4);
  });

  it('a dead head keeps its strip for one grace frame plus pointLife, then frees it', () => {
    const p = new StripPoolSim(cfg);
    const s = p.alloc();
    for (let k = 0; k < 5; k++) p.write({ strip: s, seq: k, time: 1 + k / 60 });
    p.headDied(s);
    const life = 0.15;
    const last = 1 + 4 / 60;
    expect(p.sweep(last + 0.01, life)).toEqual([]); // grace frame (events still in flight)
    expect(p.sweep(last + 0.1, life)).toEqual([]); // newest point still visible
    expect(p.sweep(last + life, life)).toEqual([]); // age == life: not yet (<=)
    expect(p.sweep(last + life + 1e-4, life)).toEqual([s]);
    expect(p.freeCount).toBe(4);
    expect(p.alloc()).toBe(s); // reused, with a fresh ring
    expect(p.strips[s]!.count).toBe(0);
  });

  it('a live head never loses its strip; a head that never emitted frees after the grace frame', () => {
    const p = new StripPoolSim(cfg);
    const a = p.alloc();
    const b = p.alloc();
    p.write({ strip: a, seq: 0, time: 0.1 });
    expect(p.sweep(100, 0.15)).toEqual([]);
    p.headDied(b);
    expect(p.sweep(100, 0.15)).toEqual([]);
    expect(p.sweep(100, 0.15)).toEqual([b]);
  });

  it('ring writes: out-of-order seqs land in seq % points, count = max seq + 1, wrap overwrites oldest', () => {
    const p = new StripPoolSim(cfg);
    const s = p.alloc();
    for (const seq of [2, 0, 1, 3]) p.write({ strip: s, seq, time: seq * 0.01 });
    expect(p.strips[s]!.count).toBe(4);
    for (let seq = 4; seq < 12; seq++) p.write({ strip: s, seq, time: seq * 0.01 });
    const st = p.strips[s]!;
    expect(st.count).toBe(12);
    expect(st.ring[3]!.seq).toBe(11);
    expect(st.ring[4]!.seq).toBe(4);
    expect(p.visibleSegments(s, 0.12, 1).length).toBe(7); // 8 points -> 7 segments
    expect(p.visibleSegments(s, 0.12, 1)[0]).toEqual({ a: 10, b: 11 });
  });

  it('segments with stale ring entries (dropped events) or expired points are not drawn', () => {
    const p = new StripPoolSim(cfg);
    const s = p.alloc();
    for (const seq of [0, 1, 2, 4, 5]) p.write({ strip: s, seq, time: seq * 0.05 }); // 3 dropped
    const segs = p.visibleSegments(s, 0.26, 10);
    expect(segs).toEqual([
      { a: 4, b: 5 },
      { a: 1, b: 2 },
      { a: 0, b: 1 },
    ]);
    // pointLife 0.15 at t = 0.26: points older than 0.11 are gone -> only (4, 5) (a age 0.06)
    expect(p.visibleSegments(s, 0.26, 0.15)).toEqual([{ a: 4, b: 5 }]);
    expect(p.visibleSegments(3, 0, 1)).toEqual([]); // unallocated
  });
});
