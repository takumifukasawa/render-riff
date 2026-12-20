// Manual clock + timers for deterministic playback / recorder tests.
interface Timer {
  id: number;
  at: number;
  fn: () => void;
}
export type FakeClock = {
  t: number;
  timers: Timer[];
  nextId: number;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
};

export function createFakeClock(): FakeClock {
  const self: FakeClock = {
    t: 1_000_000,
    timers: [],
    nextId: 1,
    now: (): number => self.t,
    setTimer: (fn: () => void, ms: number): unknown => {
      const id = self.nextId++;
      self.timers.push({ id, at: self.t + ms, fn });
      return id;
    },
    clearTimer: (h: unknown): void => {
      self.timers = self.timers.filter((x) => x.id !== h);
    },
  };
  return self;
}

export function pendingFakeClock(self: FakeClock): number {
  return self.timers.length;
}

/** Let promise continuations (async reads) run. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Advance time, firing due timers in order and flushing between them. */
export async function advanceFakeClock(self: FakeClock, ms: number): Promise<void> {
  const end = self.t + ms;
  await flushMicrotasks();
  for (;;) {
    self.timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const next = self.timers[0];
    if (!next || next.at > end) break;
    self.timers.shift();
    self.t = Math.max(self.t, next.at);
    next.fn();
    await flushMicrotasks();
  }
  self.t = end;
  await flushMicrotasks();
}
