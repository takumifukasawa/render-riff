// CS06: a frame trace of the OUTPUT process, test builds only (imported by output-test-hooks). While
// a trace runs it records, per host tick, the callback's start / end, the time spent in
// getCurrentTexture and queue.submit and when the GPU finished that tick's work
// (onSubmittedWorkDone), the JS heap; plus main-thread stalls (a 4 ms interval timer that fires
// late), long animation frames with their scripts, and the port messages received with their handler
// time. scripts/frame-trace.mjs explains each dropped frame from it. Nothing here runs outside a
// trace: start installs the wrappers, stop removes them.
import type { RenderHost } from '../host/render-host';
import { setMessagePortTap } from '../host/transport';
import type { Envelope } from '../host/protocol';

// The shapes scripts/frame-trace.d.mts reads (kept in step by hand: the renderer does not import
// from scripts/).
export type FrameTraceTick = {
  t: number;
  start: number;
  end: number;
  gct: number;
  submit: number;
  gpuDone: number | null;
  heap: number | null;
  /**
   * Where the tick's time went, only parts >= 1 ms (ms): `pre` (one-shot callbacks, before the
   * clients), `client:<order>#<i>`, `graph` (after the last client: encode, submit, after-submit
   * callbacks), `write` (queue.writeBuffer / writeTexture) with `writeMB`.
   */
  phases?: Record<string, number>;
};
export type LongFrame = {
  start: number;
  duration: number;
  blocking: number;
  scripts: Array<{ invoker: string; source?: string; duration: number }>;
};
export type FrameTrace = {
  ticks: FrameTraceTick[];
  stalls: Array<[number, number]>;
  longFrames: LongFrame[];
  messages: Array<[number, string]>;
};

const STALL_PERIOD_MS = 4;
/** A timer firing this much later than due counts as a main-thread stall. */
const STALL_MS = 6;
const MAX_TICKS = 200_000;

export type FrameTracer = {
  host: RenderHost;
  running: boolean;
  data: FrameTrace;
  cur: FrameTraceTick | null;
  undo: Array<() => void>;
};

const wall = (t: number) => performance.timeOrigin + t;
const heapNow = (): number | null =>
  (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ??
  null;

export function createFrameTracer(host: RenderHost): FrameTracer {
  return {
    host,
    running: false,
    data: { ticks: [], stalls: [], longFrames: [], messages: [] },
    cur: null,
    undo: [],
  };
}

function envKind(env: Envelope): string {
  if (env.kind === 'command' || env.kind === 'event') return `${env.kind}:${env.msg.type}`;
  if (env.kind === 'request') return `request:${env.type}`;
  return 'response';
}

/** Adds `ms` to a tick's phase; parts under 1 ms are dropped unless `sum` (summed first). */
function phase(t: FrameTraceTick, name: string, ms: number, sum = false): void {
  if (!sum && ms < 1) return;
  const p = (t.phases ??= {});
  p[name] = (p[name] ?? 0) + ms;
}

function writeBytes(k: 'writeBuffer' | 'writeTexture', a: unknown[]): number {
  if (k === 'writeBuffer') {
    const data = a[2] as ArrayBufferView | ArrayBuffer;
    const size = a[4] as number | undefined;
    if (typeof size === 'number')
      return size * ((data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1);
    return data.byteLength - ((a[3] as number | undefined) ?? 0);
  }
  return (a[1] as ArrayBufferView | ArrayBuffer).byteLength;
}

export function startFrameTracer(self: FrameTracer): void {
  if (self.running) stopFrameTracer(self);
  self.running = true;
  self.data = { ticks: [], stalls: [], longFrames: [], messages: [] };
  const host = self.host as { raf: RenderHost['raf'] };
  const device = self.host.dev;

  // the host tick: wrap the rAF the host re-arms every tick (takes effect from the next tick)
  const origRaf = host.raf;
  host.raf = (cb) =>
    origRaf((t) => {
      const tick: FrameTraceTick = {
        t: wall(t),
        start: wall(performance.now()),
        end: 0,
        gct: 0,
        submit: 0,
        gpuDone: null,
        heap: null,
      };
      self.cur = tick;
      clientMark = null;
      firstClient = null;
      try {
        cb(t);
      } finally {
        tick.end = wall(performance.now());
        if (firstClient !== null) phase(tick, 'pre', firstClient - tick.start);
        if (clientMark !== null) phase(tick, 'graph', tick.end - clientMark);
        if (tick.phases && (tick.phases['write'] ?? 0) < 1) {
          delete tick.phases['write'];
          delete tick.phases['writeMB'];
          if (Object.keys(tick.phases).length === 0) delete tick.phases;
        }
        tick.heap = heapNow();
        self.cur = null;
        if (self.data.ticks.length < MAX_TICKS) self.data.ticks.push(tick);
      }
    });
  self.undo.push(() => {
    host.raf = origRaf;
  });

  // the host's clients (those registered now; restored on stop)
  let clientMark: number | null = null;
  let firstClient: number | null = null;
  self.host.clients.forEach((c, i) => {
    const w = c as { frame: (f: Parameters<typeof c.frame>[0]) => void };
    const orig = w.frame;
    const name = `client:${c.order ?? 0}#${i}`;
    w.frame = function (this: unknown, f) {
      const s = performance.now();
      firstClient ??= wall(s);
      try {
        orig.call(this, f);
      } finally {
        const e = performance.now();
        clientMark = wall(e);
        if (self.cur) phase(self.cur, name, e - s);
      }
    };
    self.undo.push(() => {
      w.frame = orig;
    });
  });

  // getCurrentTexture / submit (prototype wrappers, removed on stop)
  const ctxProto = GPUCanvasContext.prototype;
  const origGct = ctxProto.getCurrentTexture;
  ctxProto.getCurrentTexture = function (this: GPUCanvasContext) {
    const s = performance.now();
    try {
      return origGct.call(this);
    } finally {
      if (self.cur) self.cur.gct += performance.now() - s;
    }
  };
  self.undo.push(() => {
    ctxProto.getCurrentTexture = origGct;
  });
  if (device) {
    const queue = device.queue;
    const origSubmit = queue.submit;
    queue.submit = function (this: GPUQueue, bufs: Iterable<GPUCommandBuffer>) {
      const s = performance.now();
      origSubmit.call(this, bufs);
      const tick = self.cur;
      if (!tick) return;
      tick.submit += performance.now() - s;
      void queue.onSubmittedWorkDone().then(() => {
        tick.gpuDone = wall(performance.now());
      });
    };
    self.undo.push(() => {
      queue.submit = origSubmit;
    });
    const q = queue as unknown as Record<'writeBuffer' | 'writeTexture', (...a: unknown[]) => void>;
    for (const k of ['writeBuffer', 'writeTexture'] as const) {
      const orig = q[k];
      q[k] = function (this: unknown, ...a: unknown[]) {
        const s = performance.now();
        orig.apply(this, a);
        if (!self.cur) {
          // outside a host tick (a port message handler, a promise): big writes go in the log
          const mb = writeBytes(k, a) / 1e6;
          if (mb >= 1)
            self.data.messages.push([
              wall(s),
              `${k} ${mb.toFixed(1)}MB ${(performance.now() - s).toFixed(1)}ms`,
            ]);
          return;
        }
        phase(self.cur, 'write', performance.now() - s, true);
        phase(self.cur, 'writeMB', writeBytes(k, a) / 1e6, true);
      };
      self.undo.push(() => {
        q[k] = orig;
      });
    }
  }

  // main-thread stalls: a timer that fires late
  let due = performance.now() + STALL_PERIOD_MS;
  const timer = setInterval(() => {
    const now = performance.now();
    const late = now - due;
    if (late > STALL_MS) self.data.stalls.push([wall(due), late]);
    due = now + STALL_PERIOD_MS;
  }, STALL_PERIOD_MS);
  self.undo.push(() => clearInterval(timer));

  // long animation frames (>= 50 ms) with script attribution
  try {
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const x = e as PerformanceEntry & {
          blockingDuration?: number;
          scripts?: Array<{ invoker?: string; sourceURL?: string; duration: number }>;
        };
        const f: LongFrame = {
          start: wall(x.startTime),
          duration: x.duration,
          blocking: x.blockingDuration ?? 0,
          scripts: (x.scripts ?? []).map((s) => ({
            invoker: s.invoker ?? '?',
            source: s.sourceURL,
            duration: s.duration,
          })),
        };
        self.data.longFrames.push(f);
      }
    });
    obs.observe({ type: 'long-animation-frame', buffered: false });
    self.undo.push(() => obs.disconnect());
  } catch {
    // no LoAF in this Chromium: the stall detector still sees the blocking
  }

  setMessagePortTap((env, start, ms) => {
    self.data.messages.push([wall(start), `${envKind(env)} ${ms.toFixed(1)}ms`]);
  });
  self.undo.push(() => setMessagePortTap(null));
}

/** Stops the trace and returns what it recorded (waits a little for the last GPU completions). */
export async function stopFrameTracer(self: FrameTracer): Promise<FrameTrace> {
  if (!self.running) return self.data;
  self.running = false;
  for (const u of self.undo.splice(0).reverse()) u();
  await new Promise((r) => setTimeout(r, 50));
  return self.data;
}
