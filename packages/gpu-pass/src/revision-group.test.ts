import { describe, expect, it } from 'vitest';
import { createRevisionGroup } from './revision-group';
import { RevisionSlot } from './revision-slot';

function make() {
  const compute = new RevisionSlot<string>();
  const render = new RevisionSlot<string>();
  compute.setInitial('c0');
  render.setInitial('r0');
  return { compute, render, group: createRevisionGroup({ compute, render }) };
}

describe('RevisionGroup (atomic multi-pipeline swap)', () => {
  it('stages every member in one call and swaps them together, never half applied', () => {
    const { compute, render, group } = make();
    expect(group.accept(1).accepted).toBe(true);
    // Only staged together: before stageAll nothing is visible to a swap.
    expect(group.swapAll()).toEqual({});
    expect(group.stageAll(1, { compute: 'c1', render: 'r1' })).toBe(true);
    // Both members are staged; the one swapAll promotes both at the same boundary.
    expect(compute.current?.value).toBe('c0');
    expect(render.current?.value).toBe('r0');
    const swapped = group.swapAll();
    expect(swapped).toEqual({
      compute: { revision: 1, value: 'c1' },
      render: { revision: 1, value: 'r1' },
    });
    expect(compute.current?.value).toBe('c1');
    expect(render.current?.value).toBe('r1');
    expect(group.swapAll()).toEqual({});
  });

  it('a failed build stages nothing: both members keep their last-good pipeline', () => {
    const { compute, render, group } = make();
    group.accept(1);
    // (the caller never calls stageAll when any member failed to build)
    expect(group.swapAll()).toEqual({});
    expect(compute.current?.value).toBe('c0');
    expect(render.current?.value).toBe('r0');
  });

  it('a newer revision on ONE member makes the whole group edit stale', () => {
    const { compute, render, group } = make();
    group.accept(1);
    expect(compute.accept(2).accepted).toBe(true); // a single-pipeline edit raced in
    expect(group.stageAll(1, { compute: 'c1', render: 'r1' })).toBe(false);
    expect(group.swapAll()).toEqual({});
    expect(render.current?.value).toBe('r0');
  });

  it('accept is all or nothing', () => {
    const { compute, render, group } = make();
    compute.accept(5);
    expect(group.accept(3).accepted).toBe(false);
    expect(render.latest).toBe(-Infinity); // render was not touched
    expect(group.accept(6).accepted).toBe(true);
    expect(render.latest).toBe(6);
  });

  it('a newer accept drops the staged group values of both members', () => {
    const { group } = make();
    group.accept(1);
    group.stageAll(1, { compute: 'c1', render: 'r1' });
    const r = group.accept(2);
    expect(Object.keys(r.dropped).sort()).toEqual(['compute', 'render']);
    expect(group.swapAll()).toEqual({});
  });

  it('replaceLive keeps the live revision (device recovery) and drops staged values', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    s.stage(1, 'p1');
    s.swap();
    s.accept(2);
    s.stage(2, 'p2');
    expect(s.replaceLive('p1-rebuilt')?.revision).toBe(2);
    expect(s.current).toEqual({ revision: 1, value: 'p1-rebuilt' });
    expect(s.swap()).toBeNull();
  });
});
