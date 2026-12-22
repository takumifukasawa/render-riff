import { describe, expect, it } from 'vitest';
import { POINT_CLOUD } from './effects/point-cloud';
import { TRAILS } from './effects/trails';
import { resolveEffect, type EffectDef, type EffectModule } from './schema';
import {
  createLaneSwap,
  currentLaneSwap,
  frameLaneSwap,
  keepParticlesLane,
  requestLaneSwap,
} from './lane-swap';

const withNode = (
  def: EffectDef,
  id: string,
  patch: NonNullable<EffectModule['params']>,
): EffectDef => ({
  ...def,
  render: def.render.map((n) => (n.id === id ? { ...n, params: { ...n.params, ...patch } } : n)),
});

describe('keepParticlesLane', () => {
  const base = resolveEffect(POINT_CLOUD);
  it('keeps particles across a param-only / module edit', () => {
    const drag = resolveEffect({
      ...POINT_CLOUD,
      update: [{ id: 'drag', module: 'Drag', params: { coefficient: 2 } }, ...POINT_CLOUD.update],
    });
    expect(keepParticlesLane(base, drag)).toEqual({ keep: true });
  });
  it('resets on capacity, render kind and the Trails pool params', () => {
    expect(
      keepParticlesLane(base, resolveEffect({ ...POINT_CLOUD, capacity: 1024 })),
    ).toMatchObject({ keep: false, reason: 'capacity 98304 -> 1024' });
    const point = resolveEffect({
      ...POINT_CLOUD,
      render: [{ id: 'out', module: 'OutputPoint' }],
    });
    expect(keepParticlesLane(base, point)).toEqual({
      keep: false,
      reason: 'render OutputQuad -> OutputPoint',
    });
    const t = resolveEffect(TRAILS);
    const out = TRAILS.render[0]!.id;
    for (const p of ['stripCount', 'points', 'eventCapacity'])
      expect(keepParticlesLane(t, resolveEffect(withNode(TRAILS, out, { [p]: 64 })))).toMatchObject(
        {
          keep: false,
          reason: expect.stringContaining(`OutputStrip.${p}`),
        },
      );
    expect(keepParticlesLane(t, resolveEffect(withNode(TRAILS, out, { pointLife: 1 })))).toEqual({
      keep: true,
    });
  });
  it('keeps particles when only OutputQuad.blend or OutputMesh.mesh change (0043, 2026-12-21)', () => {
    expect(
      keepParticlesLane(base, resolveEffect(withNode(POINT_CLOUD, 'out', { blend: 'additive' }))),
    ).toEqual({ keep: true });
    // OutputMesh.mesh: one built-in mesh today (cube); not in the reset rule either.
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
    const s = createLaneSwap('A');
    const r = await requestLaneSwap(
      s,
      1,
      async () => 'B',
      () => {},
    );
    expect(r.status).toBe('staged');
    expect(currentLaneSwap(s)).toBe('A');
    expect(frameLaneSwap(s)).toEqual({ current: 'B', retired: 'A' });
    expect(frameLaneSwap(s)).toEqual({ current: 'B', retired: null });
  });

  it('keeps the current lane and reports the error when the build fails', async () => {
    const s = createLaneSwap('A');
    const r = await requestLaneSwap(
      s,
      1,
      async () => {
        throw new Error('post: invalid WGSL');
      },
      () => {},
    );
    expect(r).toMatchObject({ revision: 1, status: 'failed' });
    expect(String((r as { error: unknown }).error)).toContain('post: invalid WGSL');
    expect(frameLaneSwap(s)).toEqual({ current: 'A', retired: null });
    expect(s.error?.revision).toBe(1);
    await requestLaneSwap(
      s,
      2,
      async () => 'C',
      () => {},
    );
    expect(frameLaneSwap(s).current).toBe('C');
    expect(s.error).toBeNull();
  });

  it('latest revision wins: an older build finishing late is discarded', async () => {
    const s = createLaneSwap('A');
    const slow = deferred<string>();
    const discarded: string[] = [];
    const p1 = requestLaneSwap(
      s,
      1,
      () => slow.promise,
      (l) => discarded.push(l),
    );
    const r2 = await requestLaneSwap(
      s,
      2,
      async () => 'C',
      (l) => discarded.push(l),
    );
    slow.resolve('B');
    expect((await p1).status).toBe('stale');
    expect(r2.status).toBe('staged');
    expect(discarded).toEqual(['B']);
    expect(frameLaneSwap(s).current).toBe('C');
    // a staged lane replaced by a newer request before the frame boundary is discarded too
    await requestLaneSwap(
      s,
      3,
      async () => 'D',
      (l) => discarded.push(l),
    );
    await requestLaneSwap(
      s,
      4,
      async () => 'E',
      (l) => discarded.push(l),
    );
    expect(discarded).toEqual(['B', 'D']);
    expect(frameLaneSwap(s)).toEqual({ current: 'E', retired: 'C' });
  });
});
