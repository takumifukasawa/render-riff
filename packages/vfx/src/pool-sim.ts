/**
 * CPU mirror of a lane's alive / dead bookkeeping (codegen.ts kernels: prepare -> update ->
 * post -> spawn -> finalize), sequential instead of atomic, for tests. Atomic order differs on
 * the GPU, so only order-independent facts are asserted (counts, slot uniqueness, conservation).
 */
export interface SimParticle {
  age: number;
  lifetime: number;
}

export interface SimFrame {
  dt: number;
  spawnRequest: number;
  /** Per spawn thread: accept the sample? (filter / invalid depth). Default: accept. */
  accept?: (thread: number) => boolean;
  /** Lifetime of a newly spawned particle. */
  lifetime?: (thread: number) => number;
}

export interface SimStats {
  budget: number;
  spawned: number;
  killed: number;
  alive: number;
  dead: number;
}
export type PoolSim = {
  readonly particles: SimParticle[];
  /** Ping-pong alive lists; `cur` is the list the last finalize published. */
  lists: [number[], number[]];
  cur: 0 | 1;
  deadList: number[];
  deadCount: number;
  aliveCount: number;
  readonly capacity: number;
};

export function createPoolSim(capacity: number): PoolSim {
  const self: PoolSim = {
    particles: Array.from({ length: capacity }, () => ({ age: 0, lifetime: 0 })),
    lists: [[], []],
    cur: 0,
    deadList: Array.from({ length: capacity }, (_, i) => capacity - 1 - i),
    deadCount: capacity,
    aliveCount: 0,
    capacity,
  };
  return self;
}

export function alivePoolSim(self: PoolSim): readonly number[] {
  return self.lists[self.cur].slice(0, self.aliveCount);
}

export function deadPoolSim(self: PoolSim): number {
  return self.deadCount;
}

export function stepPoolSim(self: PoolSim, f: SimFrame): SimStats {
  // prepare
  const budget = Math.min(f.spawnRequest, self.deadCount);
  const cur = self.lists[self.cur];
  const next: number[] = [];
  // update (user GLSL) would integrate here; post: AgeAndKill
  let killed = 0;
  for (let i = 0; i < self.aliveCount; i++) {
    const slot = cur[i]!;
    const p = self.particles[slot]!;
    p.age += f.dt;
    if (!(p.age < p.lifetime)) {
      self.deadList[self.deadCount++] = slot;
      killed++;
    } else next.push(slot);
  }
  // spawn
  let spawned = 0;
  for (let i = 0; i < budget; i++) {
    if (f.accept && !f.accept(i)) continue;
    const slot = self.deadList[--self.deadCount]!;
    if (self.deadCount < 0) throw new Error('dead stack underflow');
    self.particles[slot] = { age: 0, lifetime: f.lifetime?.(i) ?? 1 };
    next.push(slot);
    spawned++;
  }
  // finalize
  self.lists[self.cur === 0 ? 1 : 0] = next;
  self.cur = self.cur === 0 ? 1 : 0;
  self.aliveCount = next.length;
  return { budget, spawned, killed, alive: self.aliveCount, dead: self.deadCount };
}

/** Every slot is either alive (once) or on the dead stack (once). */
export function checkConservationPoolSim(self: PoolSim): void {
  const seen = new Set<number>();
  for (const s of alivePoolSim(self)) {
    if (seen.has(s)) throw new Error(`slot ${s} alive twice`);
    seen.add(s);
  }
  for (let i = 0; i < self.deadCount; i++) {
    const s = self.deadList[i]!;
    if (seen.has(s)) throw new Error(`slot ${s} both alive and dead (or dead twice)`);
    seen.add(s);
  }
  if (seen.size !== self.capacity)
    throw new Error(`lost slots: ${self.capacity - seen.size} of ${self.capacity}`);
}
