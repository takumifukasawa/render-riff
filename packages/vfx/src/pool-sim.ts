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

export class PoolSim {
  readonly particles: SimParticle[];
  /** Ping-pong alive lists; `cur` is the list the last finalize published. */
  private lists: [number[], number[]] = [[], []];
  private cur: 0 | 1 = 0;
  private deadList: number[];
  private deadCount: number;
  private aliveCount = 0;

  constructor(readonly capacity: number) {
    this.particles = Array.from({ length: capacity }, () => ({ age: 0, lifetime: 0 }));
    // Same initial content the GPU lane writes: deadList[i] = capacity - 1 - i, dead = capacity.
    this.deadList = Array.from({ length: capacity }, (_, i) => capacity - 1 - i);
    this.deadCount = capacity;
  }

  get alive(): readonly number[] {
    return this.lists[this.cur].slice(0, this.aliveCount);
  }

  get dead(): number {
    return this.deadCount;
  }

  step(f: SimFrame): SimStats {
    // prepare
    const budget = Math.min(f.spawnRequest, this.deadCount);
    const cur = this.lists[this.cur];
    const next: number[] = [];
    // update (user GLSL) would integrate here; post: AgeAndKill
    let killed = 0;
    for (let i = 0; i < this.aliveCount; i++) {
      const slot = cur[i]!;
      const p = this.particles[slot]!;
      p.age += f.dt;
      if (!(p.age < p.lifetime)) {
        this.deadList[this.deadCount++] = slot;
        killed++;
      } else next.push(slot);
    }
    // spawn
    let spawned = 0;
    for (let i = 0; i < budget; i++) {
      if (f.accept && !f.accept(i)) continue;
      const slot = this.deadList[--this.deadCount]!;
      if (this.deadCount < 0) throw new Error('dead stack underflow');
      this.particles[slot] = { age: 0, lifetime: f.lifetime?.(i) ?? 1 };
      next.push(slot);
      spawned++;
    }
    // finalize
    this.lists[this.cur === 0 ? 1 : 0] = next;
    this.cur = this.cur === 0 ? 1 : 0;
    this.aliveCount = next.length;
    return { budget, spawned, killed, alive: this.aliveCount, dead: this.deadCount };
  }

  /** Every slot is either alive (once) or on the dead stack (once). */
  checkConservation(): void {
    const seen = new Set<number>();
    for (const s of this.alive) {
      if (seen.has(s)) throw new Error(`slot ${s} alive twice`);
      seen.add(s);
    }
    for (let i = 0; i < this.deadCount; i++) {
      const s = this.deadList[i]!;
      if (seen.has(s)) throw new Error(`slot ${s} both alive and dead (or dead twice)`);
      seen.add(s);
    }
    if (seen.size !== this.capacity)
      throw new Error(`lost slots: ${this.capacity - seen.size} of ${this.capacity}`);
  }
}
