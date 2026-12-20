/**
 * GPU events + strips, pure part (decision 0008: "GPU events let a parent spawn children").
 * The WGSL in trails-codegen.ts mirrors every function here; trails.test.ts checks these.
 *
 * ## GPU events (generic, reusable: trail strips today, splits / sub-emitters later)
 * An event is a fixed 48-byte record `Ev { position: vec4 (xyz, w = event time s),
 * color: vec4, info: vec4<u32> (x = child target id, y = parent slot, z = sequence, w = payload) }`.
 * A parent kernel appends with `atomicAdd(&evW.count, 1)`; indices >= capacity are dropped (counted
 * in `dropped`, the counter keeps counting so the overflow is visible). Two buffers ping-pong:
 * frame N appends into W, frame N+1's consumer reads that buffer (the previous frame's events,
 * "a child system consumes them next frame") while the parent writes the other one. The
 * `evPrepare` kernel sets the consumer's indirect dispatch (ceil(min(count, cap) / 64)) and clears
 * the write buffer's counters at the start of each frame.
 *
 * ## Strips
 * A strip is a ring buffer of `points` events (`stripPoints[strip * points + seq % points]`).
 * The parent (a head particle) owns its strip: it takes one from the free stack at spawn
 * (`AllocStrip`; none left = the head is rejected), numbers its events 0, 1, 2, ... (`seq`, kept
 * in `attrib.w`) and the consumer writes event `seq` into slot `seq % points` (no ordering between
 * threads is needed). A strip's `count` = highest written seq + 1. When the head dies its strip
 * goes "headDead"; once its newest point is older than `pointLife` the sweep kernel returns it to
 * the free stack. Drawing: segment j (newest first) joins seq count-2-j and count-1-j.
 */

/** Bytes of one event / strip point (WGSL `Ev`). */
export const EVENT_BYTES = 48;
/** Event buffer header: count, dropped, 2 pad (u32). */
export const EVENT_HEADER_BYTES = 16;
/** Strip record: count, flags, last (f32 bits), pad. */
export const STRIP_RECORD_BYTES = 16;
/** Strip state header: free count + 3 pad (u32). */
export const STRIP_HEADER_BYTES = 16;
/** Max events one head emits per frame (low fps catch-up). */
export const MAX_EVENTS_PER_FRAME = 8;
/** Consumer / sweep workgroup size. */
export const TRAIL_WORKGROUP = 64;

export const STRIP_FLAG = { headAlive: 1, allocated: 2, justDied: 4 } as const;

export interface TrailsConfig {
  stripCount: number;
  points: number;
  eventCapacity: number;
}

export const eventBufferBytes = (cap: number): number => EVENT_HEADER_BYTES + cap * EVENT_BYTES;
export const stripStateBytes = (strips: number): number =>
  STRIP_HEADER_BYTES + strips * 4 + strips * STRIP_RECORD_BYTES;
export const stripPointsBytes = (c: TrailsConfig): number => c.stripCount * c.points * EVENT_BYTES;

/** Byte offsets inside the strip state buffer (WGSL `StripState`). */
export const stripStateOffsets = (strips: number) => ({
  free: 0,
  freeList: STRIP_HEADER_BYTES,
  strips: STRIP_HEADER_BYTES + strips * 4,
});

/**
 * Events one head emits this frame, at `rate` events per second of the head's own age: the
 * events due in (age0, age1]. Event k happens at age (floor(age0 * rate) + 1 + k) / rate.
 */
export function eventsInFrame(
  age0: number,
  age1: number,
  rate: number,
  max = MAX_EVENTS_PER_FRAME,
): { count: number; ages: number[] } {
  const r = Math.max(0, rate);
  const b0 = Math.floor(age0 * r);
  const n = Math.min(Math.max(Math.floor(age1 * r) - b0, 0), max);
  const ages: number[] = [];
  for (let j = 0; j < n; j++) ages.push((b0 + 1 + j) / r);
  return { count: n, ages };
}

/** Ring slot of event `seq` in a strip of `points` points. */
export const ringSlot = (seq: number, points: number): number => seq % points;

/** Flat index into `stripPoints`. */
export const pointIndex = (strip: number, seq: number, points: number): number =>
  strip * points + ringSlot(seq, points);

/** Candidate segments of a strip with `count` events written (newest first). */
export const segmentCount = (count: number, points: number): number =>
  Math.max(0, Math.min(count, points) - 1);

/** Segment j (0 = newest) joins seq `a` (older) and `b` (newer). */
export const segmentSeqs = (count: number, j: number): { a: number; b: number } => ({
  a: count - 2 - j,
  b: count - 1 - j,
});

/** 0 at birth, 1 at pointLife (clamped). */
export const pointT = (age: number, pointLife: number): number =>
  pointLife > 0 ? Math.min(Math.max(age / pointLife, 0), 1) : 1;

/** Width over the point's life: widthStart at birth -> widthEnd at pointLife, shaped by pow(t, curve). */
export function stripWidth(t: number, widthStart: number, widthEnd: number, curve: number): number {
  return widthStart + (widthEnd - widthStart) * Math.pow(t, Math.max(curve, 0));
}

/** Alpha over the point's life: (1 - t)^curve. */
export const stripAlpha = (t: number, curve: number): number => Math.pow(1 - t, Math.max(curve, 0));

export interface SimEvent {
  strip: number;
  seq: number;
  time: number;
  parent?: number;
}
/**
 * CPU mirror of the ping-pong event buffers: `append` = the parent's atomicAdd + bounds check,
 * `swap` = what `evPrepare` does at the start of a frame (consumer gets last frame's events, the
 * write buffer is cleared).
 */
export type EventBuffersSim = {
  bufs: [SimEvent[], SimEvent[]];
  counts: [number, number];
  dropped_: [number, number];
  w: 0 | 1;
  readonly capacity: number;
};

export function createEventBuffersSim(capacity: number): EventBuffersSim {
  const self: EventBuffersSim = {
    bufs: [[], []],
    counts: [0, 0],
    dropped_: [0, 0],
    w: 0,
    capacity,
  };
  return self;
}

/** Start a frame: returns the events the consumer reads (the previous frame's, clamped). */
export function beginFrameEventBuffersSim(self: EventBuffersSim): {
  read: SimEvent[];
  dispatchWorkgroups: number;
} {
  self.w = self.w === 0 ? 1 : 0;
  const r = self.w === 0 ? 1 : 0;
  const n = Math.min(self.counts[r], self.capacity);
  self.counts[self.w] = 0;
  self.dropped_[self.w] = 0;
  self.bufs[self.w] = [];
  return {
    read: self.bufs[r].slice(0, n),
    dispatchWorkgroups: Math.ceil(n / TRAIL_WORKGROUP),
  };
}

/** Parent append (any order on the GPU; sequential here). Returns false when dropped. */
export function appendEventBuffersSim(self: EventBuffersSim, e: SimEvent): boolean {
  const i = self.counts[self.w]++;
  if (i >= self.capacity) {
    self.dropped_[self.w]++;
    return false;
  }
  self.bufs[self.w][i] = e;
  return true;
}

/** The write buffer's raw counter (may exceed capacity when events were dropped). */
export function writtenEventBuffersSim(self: EventBuffersSim): number {
  return self.counts[self.w];
}

export function droppedEventBuffersSim(self: EventBuffersSim): number {
  return self.dropped_[self.w];
}

interface SimStrip {
  count: number;
  flags: number;
  last: number;
  /** seq -> time of the point currently stored (ring), for tests. */
  ring: ({ seq: number; time: number } | null)[];
}
/** CPU mirror of the strip free stack, per-strip state machine and ring writes. */
export type StripPoolSim = {
  readonly strips: SimStrip[];
  freeList: number[];
  free: number;
  readonly cfg: Pick<TrailsConfig, 'stripCount' | 'points'>;
};

export function createStripPoolSim(cfg: Pick<TrailsConfig, 'stripCount' | 'points'>): StripPoolSim {
  const self: StripPoolSim = {
    strips: Array.from({ length: cfg.stripCount }, () => ({
      count: 0,
      flags: 0,
      last: 0,
      ring: new Array<{ seq: number; time: number } | null>(cfg.points).fill(null),
    })),
    freeList: Array.from({ length: cfg.stripCount }, (_, i) => cfg.stripCount - 1 - i),
    free: cfg.stripCount,
    cfg,
  };
  return self;
}

export function freeCountStripPoolSim(self: StripPoolSim): number {
  return self.free;
}

export function inUseStripPoolSim(self: StripPoolSim): number {
  return self.cfg.stripCount - self.free;
}

/** `AllocStrip`: -1 when the free stack is empty (the head is rejected). */
export function allocStripPoolSim(self: StripPoolSim): number {
  if (self.free === 0) return -1;
  const s = self.freeList[--self.free]!;
  const st = self.strips[s]!;
  st.count = 0;
  st.last = 0;
  st.flags = STRIP_FLAG.headAlive | STRIP_FLAG.allocated;
  st.ring.fill(null);
  return s;
}

/** The head died (post kernel kill path). */
export function headDiedStripPoolSim(self: StripPoolSim, s: number): void {
  const st = self.strips[s]!;
  st.flags = (st.flags & ~STRIP_FLAG.headAlive) | STRIP_FLAG.justDied;
}

/** Consume kernel: write one event into the ring. */
export function writeStripPoolSim(self: StripPoolSim, e: SimEvent): void {
  const st = self.strips[e.strip];
  if (!st) return;
  st.ring[ringSlot(e.seq, self.cfg.points)] = { seq: e.seq, time: e.time };
  st.count = Math.max(st.count, e.seq + 1);
  st.last = Math.max(st.last, Math.max(e.time, 0));
}

/** Sweep kernel (after consume + spawn): returns the strips freed this frame. */
export function sweepStripPoolSim(self: StripPoolSim, time: number, pointLife: number): number[] {
  const freed: number[] = [];
  self.strips.forEach((st, s) => {
    if ((st.flags & STRIP_FLAG.allocated) === 0 || (st.flags & STRIP_FLAG.headAlive) !== 0) return;
    if ((st.flags & STRIP_FLAG.justDied) !== 0) {
      st.flags &= ~STRIP_FLAG.justDied; // one frame grace: last events are still in flight
      return;
    }
    if (st.count > 0 && time - st.last <= pointLife) return;
    st.count = 0;
    st.flags = 0;
    st.last = 0;
    self.freeList[self.free++] = s;
    freed.push(s);
  });
  return freed;
}

/** Segments the vertex shader would draw for strip `s` at `time` (newest first, valid only). */
export function visibleSegmentsStripPoolSim(
  self: StripPoolSim,
  s: number,
  time: number,
  pointLife: number,
): { a: number; b: number }[] {
  const st = self.strips[s]!;
  if ((st.flags & STRIP_FLAG.allocated) === 0) return [];
  const out: { a: number; b: number }[] = [];
  const n = segmentCount(st.count, self.cfg.points);
  for (let j = 0; j < n; j++) {
    const seg = segmentSeqs(st.count, j);
    const pa = st.ring[ringSlot(seg.a, self.cfg.points)];
    const pb = st.ring[ringSlot(seg.b, self.cfg.points)];
    if (!pa || !pb || pa.seq !== seg.a || pb.seq !== seg.b) continue;
    if (time - pa.time >= pointLife) continue;
    out.push(seg);
  }
  return out;
}
