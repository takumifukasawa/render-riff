import { describe, expect, it } from 'vitest';
import { POINT_CLOUD } from '../effects/point-cloud';
import { TRAILS } from '../effects/trails';
import { resolveEffect, type EffectDef, type EffectNode } from '../schema';
import {
  carryParamsGs2,
  createLaneSwapGs2,
  currentLaneSwapGs2,
  frameLaneSwapGs2,
  keepParticlesGs2,
  requestLaneSwapGs2,
} from './gs2-lane-swap';

const withNode = (
  def: EffectDef,
  id: string,
  patch: NonNullable<EffectNode['params']>,
): EffectDef => ({
  ...def,
  nodes: def.nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, ...patch } } : n)),
});

describe('keepParticlesGs2 (P6 rule)', () => {
  const base = resolveEffect(POINT_CLOUD);
  it('keeps particles across a param-only / module edit', () => {
    const drag = resolveEffect({
      ...POINT_CLOUD,
      nodes: [
        ...POINT_CLOUD.nodes.slice(0, -2),
        { id: 'drag', block: 'Drag', params: { coefficient: 2 } },
        ...POINT_CLOUD.nodes.slice(-2),
      ],
    });
    expect(keepParticlesGs2(base, drag)).toEqual({ keep: true });
  });
  it('resets on capacity, render kind and the codegen output params', () => {
    expect(keepParticlesGs2(base, resolveEffect({ ...POINT_CLOUD, capacity: 1024 }))).toMatchObject(
      { keep: false, reason: 'capacity 98304 -> 1024' },
    );
    expect(
      keepParticlesGs2(base, resolveEffect(withNode(POINT_CLOUD, 'out', { blend: 'additive' }))),
    ).toMatchObject({ keep: false, reason: 'OutputQuad.blend alpha -> additive' });
    const point = resolveEffect({
      ...POINT_CLOUD,
      nodes: POINT_CLOUD.nodes.map((n) =>
        n.id === 'out' ? { id: 'out', block: 'OutputPoint' } : n,
      ),
    });
    expect(keepParticlesGs2(base, point)).toMatchObject({ keep: false });
    const t = resolveEffect(TRAILS);
    const out = TRAILS.nodes.find((n) => n.block === 'OutputStrip')!.id;
    for (const p of ['stripCount', 'points', 'eventCapacity'])
      expect(keepParticlesGs2(t, resolveEffect(withNode(TRAILS, out, { [p]: 64 })))).toMatchObject({
        keep: false,
      });
    expect(keepParticlesGs2(t, resolveEffect(withNode(TRAILS, out, { pointLife: 1 })))).toEqual({
      keep: true,
    });
  });
});

describe('carryParamsGs2', () => {
  it('carries live values by <module id>.<param> even when slots move', () => {
    const from = resolveEffect(POINT_CLOUD);
    from.paramValues[from.initialize.find((n) => n.id === 'size')!.slots.size!] = 0.25;
    // A new module in front shifts every later slot.
    const to = resolveEffect({
      ...POINT_CLOUD,
      nodes: [
        POINT_CLOUD.nodes[0]!,
        { id: 'life0', block: 'SetLifetime', params: { min: 1, max: 2 } },
        ...POINT_CLOUD.nodes.slice(1),
      ],
    });
    const sizeTo = to.initialize.find((n) => n.id === 'size')!.slots.size!;
    expect(sizeTo).not.toBe(from.initialize.find((n) => n.id === 'size')!.slots.size);
    const carried = carryParamsGs2(from, to);
    expect(to.paramValues[sizeTo]).toBeCloseTo(0.25);
    expect(carried).toContain('size.size');
    expect(carried).not.toContain('life0.min');
    expect(to.paramValues[to.initialize.find((n) => n.id === 'life0')!.slots.min!]).toBe(1);
  });
});

describe('lane swap by revision', () => {
  const deferred = <T>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
    return { promise, resolve, reject };
  };

  it('swaps only at the frame boundary and retires the old lane', async () => {
    const s = createLaneSwapGs2('A');
    const r = await requestLaneSwapGs2(
      s,
      1,
      async () => 'B',
      () => {},
    );
    expect(r.status).toBe('staged');
    expect(currentLaneSwapGs2(s)).toBe('A');
    expect(frameLaneSwapGs2(s)).toEqual({ current: 'B', retired: 'A' });
    expect(frameLaneSwapGs2(s)).toEqual({ current: 'B', retired: null });
  });

  it('keeps the current lane and reports the error when the build fails', async () => {
    const s = createLaneSwapGs2('A');
    const r = await requestLaneSwapGs2(
      s,
      1,
      async () => {
        throw new Error('post: invalid WGSL');
      },
      () => {},
    );
    expect(r).toEqual({ revision: 1, status: 'failed', error: 'post: invalid WGSL' });
    expect(frameLaneSwapGs2(s)).toEqual({ current: 'A', retired: null });
    expect(s.error).toEqual({ revision: 1, message: 'post: invalid WGSL' });
    await requestLaneSwapGs2(
      s,
      2,
      async () => 'C',
      () => {},
    );
    expect(frameLaneSwapGs2(s).current).toBe('C');
    expect(s.error).toBeNull();
  });

  it('latest revision wins: an older build finishing late is discarded', async () => {
    const s = createLaneSwapGs2('A');
    const slow = deferred<string>();
    const discarded: string[] = [];
    const p1 = requestLaneSwapGs2(
      s,
      1,
      () => slow.promise,
      (l) => discarded.push(l),
    );
    const r2 = await requestLaneSwapGs2(
      s,
      2,
      async () => 'C',
      (l) => discarded.push(l),
    );
    slow.resolve('B');
    expect((await p1).status).toBe('stale');
    expect(r2.status).toBe('staged');
    expect(discarded).toEqual(['B']);
    expect(frameLaneSwapGs2(s).current).toBe('C');
    // a staged lane replaced by a newer request before the frame boundary is discarded too
    await requestLaneSwapGs2(
      s,
      3,
      async () => 'D',
      (l) => discarded.push(l),
    );
    await requestLaneSwapGs2(
      s,
      4,
      async () => 'E',
      (l) => discarded.push(l),
    );
    expect(discarded).toEqual(['B', 'D']);
    expect(frameLaneSwapGs2(s)).toEqual({ current: 'E', retired: 'C' });
  });
});
