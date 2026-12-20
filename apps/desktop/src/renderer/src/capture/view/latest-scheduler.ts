/**
 * Latest-frame-only scheduler: `push` replaces whatever is waiting; at most one item is being
 * processed; the next processing starts on the next animation frame after the previous one
 * finished. Anything replaced before it started is counted in `skipped` (no backlog).
 */
export interface LatestSchedulerOptions<T> {
  process: (item: T) => void | Promise<void>;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (h: number) => void;
}
export type LatestScheduler<T> = {
  skipped: number;
  processed: number;
  pending: { item: T } | null;
  busy: boolean;
  handle: number | null;
  stopped: boolean;
  readonly raf: (cb: () => void) => number;
  readonly caf: (h: number) => void;
  readonly opts: LatestSchedulerOptions<T>;
};

export function createLatestScheduler<T>(opts: LatestSchedulerOptions<T>): LatestScheduler<T> {
  const self: LatestScheduler<T> = {
    skipped: 0,
    processed: 0,
    pending: null,
    busy: false,
    handle: null,
    stopped: false,
    raf: opts.requestFrame ?? ((cb) => requestAnimationFrame(() => cb())),
    caf: opts.cancelFrame ?? ((h) => cancelAnimationFrame(h)),
    opts,
  };
  return self;
}

export function pushLatestScheduler<T>(self: LatestScheduler<T>, item: T): void {
  if (self.stopped) return;
  if (self.pending) self.skipped++;
  self.pending = { item };
  scheduleLatestScheduler(self);
}

/** Drop pending work and ignore further pushes until `start()`. */
export function stopLatestScheduler<T>(self: LatestScheduler<T>): void {
  self.stopped = true;
  self.pending = null;
  if (self.handle !== null) self.caf(self.handle);
  self.handle = null;
}

export function startLatestScheduler<T>(self: LatestScheduler<T>): void {
  self.stopped = false;
}

function scheduleLatestScheduler<T>(self: LatestScheduler<T>): void {
  if (self.busy || self.handle !== null || self.stopped) return;
  self.handle = self.raf(() => {
    self.handle = null;
    void runLatestScheduler(self);
  });
}

async function runLatestScheduler<T>(self: LatestScheduler<T>): Promise<void> {
  const p = self.pending;
  if (!p || self.stopped) return;
  self.pending = null;
  self.busy = true;
  try {
    await self.opts.process(p.item);
    self.processed++;
  } catch (e) {
    console.warn('[capture-view] frame failed', e);
  } finally {
    self.busy = false;
    if (self.pending) scheduleLatestScheduler(self);
  }
}
