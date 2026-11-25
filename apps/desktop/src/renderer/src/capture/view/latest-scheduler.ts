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

export class LatestScheduler<T> {
  skipped = 0;
  processed = 0;
  private pending: { item: T } | null = null;
  private busy = false;
  private handle: number | null = null;
  private stopped = false;
  private readonly raf: (cb: () => void) => number;
  private readonly caf: (h: number) => void;

  constructor(private readonly opts: LatestSchedulerOptions<T>) {
    this.raf = opts.requestFrame ?? ((cb) => requestAnimationFrame(() => cb()));
    this.caf = opts.cancelFrame ?? ((h) => cancelAnimationFrame(h));
  }

  push(item: T): void {
    if (this.stopped) return;
    if (this.pending) this.skipped++;
    this.pending = { item };
    this.schedule();
  }

  /** Drop pending work and ignore further pushes until `start()`. */
  stop(): void {
    this.stopped = true;
    this.pending = null;
    if (this.handle !== null) this.caf(this.handle);
    this.handle = null;
  }

  start(): void {
    this.stopped = false;
  }

  private schedule(): void {
    if (this.busy || this.handle !== null || this.stopped) return;
    this.handle = this.raf(() => {
      this.handle = null;
      void this.run();
    });
  }

  private async run(): Promise<void> {
    const p = this.pending;
    if (!p || this.stopped) return;
    this.pending = null;
    this.busy = true;
    try {
      await this.opts.process(p.item);
      this.processed++;
    } catch (e) {
      console.warn('[capture-view] frame failed', e);
    } finally {
      this.busy = false;
      if (this.pending) this.schedule();
    }
  }
}
