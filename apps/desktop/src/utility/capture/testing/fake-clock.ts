// Manual clock + timers for deterministic playback / recorder tests.
interface Timer {
  id: number;
  at: number;
  fn: () => void;
}

export class FakeClock {
  t = 1_000_000;
  private timers: Timer[] = [];
  private nextId = 1;

  now = (): number => this.t;
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.push({ id, at: this.t + ms, fn });
    return id;
  };
  clearTimer = (h: unknown): void => {
    this.timers = this.timers.filter((x) => x.id !== h);
  };
  get pending(): number {
    return this.timers.length;
  }

  /** Let promise continuations (async reads) run. */
  async flush(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  /** Advance time, firing due timers in order and flushing between them. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await this.flush();
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.t = Math.max(this.t, next.at);
      next.fn();
      await this.flush();
    }
    this.t = end;
    await this.flush();
  }
}
