import { describe, expect, it } from 'vitest';
import { PoolSim } from './pool-sim';

describe('alive / dead bookkeeping (CPU mirror of the lane kernels)', () => {
  it('starts with every slot dead', () => {
    const p = new PoolSim(8);
    expect(p.alive).toEqual([]);
    expect(p.dead).toBe(8);
    p.checkConservation();
  });

  it('budget = min(request, dead); never exceeds capacity', () => {
    const p = new PoolSim(100);
    const s = p.step({ dt: 0.016, spawnRequest: 250, lifetime: () => 10 });
    expect(s).toEqual({ budget: 100, spawned: 100, killed: 0, alive: 100, dead: 0 });
    const s2 = p.step({ dt: 0.016, spawnRequest: 50, lifetime: () => 10 });
    expect(s2.budget).toBe(0);
    expect(s2.alive).toBe(100);
    p.checkConservation();
  });

  it('rejected samples do not consume slots', () => {
    const p = new PoolSim(100);
    const s = p.step({ dt: 0.016, spawnRequest: 60, accept: (i) => i % 3 === 0 });
    expect(s.budget).toBe(60);
    expect(s.spawned).toBe(20);
    expect(s.dead).toBe(80);
    p.checkConservation();
  });

  it('killed particles return their slots, reusable in the same frame', () => {
    const p = new PoolSim(10);
    p.step({ dt: 0.1, spawnRequest: 10, lifetime: (i) => (i < 4 ? 0.15 : 10) });
    const s = p.step({ dt: 0.1, spawnRequest: 0 });
    expect(s.killed).toBe(0);
    // ages reach 0.2 >= 0.15: 4 die; budget is from the dead count at prepare (0)
    const s2 = p.step({ dt: 0.1, spawnRequest: 10 });
    expect(s2.killed).toBe(4);
    expect(s2.budget).toBe(0);
    expect(s2.alive).toBe(6);
    const s3 = p.step({ dt: 0.1, spawnRequest: 10, lifetime: () => 10 });
    expect(s3.budget).toBe(4);
    expect(s3.alive).toBe(10);
    p.checkConservation();
  });

  it('a steady burst + short lifetime stays bounded and conserves slots', () => {
    const p = new PoolSim(98_304);
    let maxAlive = 0;
    for (let f = 0; f < 120; f++) {
      const burst = f % 2 === 0 ? 76_800 : 0; // 30 Hz refresh at 60 fps
      const s = p.step({
        dt: 1 / 60,
        spawnRequest: burst,
        accept: (i) => i % 5 !== 0,
        lifetime: (i) => 0.045 + (i % 16) * 0.001,
      });
      maxAlive = Math.max(maxAlive, s.alive);
      expect(s.alive + s.dead).toBe(98_304);
    }
    expect(maxAlive).toBeLessThanOrEqual(98_304);
    p.checkConservation();
  });
});
