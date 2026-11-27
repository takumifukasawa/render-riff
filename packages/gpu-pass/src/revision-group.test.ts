import { describe, expect, it } from 'vitest';
import { createRevisionGroup } from './revision-group';
import {
  createRevisionSlot,
  setRevisionSlotInitial,
  revisionSlotCurrent,
  acceptRevision,
  revisionSlotLatest,
  stageRevision,
  swapRevisionSlot,
  replaceRevisionSlotLive,
} from './revision-slot';

function make() {
  const compute = createRevisionSlot<string>();
  const render = createRevisionSlot<string>();
  setRevisionSlotInitial(compute, 'c0');
  setRevisionSlotInitial(render, 'r0');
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
    expect(revisionSlotCurrent(compute)?.value).toBe('c0');
    expect(revisionSlotCurrent(render)?.value).toBe('r0');
    const swapped = group.swapAll();
    expect(swapped).toEqual({
      compute: { revision: 1, value: 'c1' },
      render: { revision: 1, value: 'r1' },
    });
    expect(revisionSlotCurrent(compute)?.value).toBe('c1');
    expect(revisionSlotCurrent(render)?.value).toBe('r1');
    expect(group.swapAll()).toEqual({});
  });

  it('a failed build stages nothing: both members keep their last-good pipeline', () => {
    const { compute, render, group } = make();
    group.accept(1);
    // (the caller never calls stageAll when any member failed to build)
    expect(group.swapAll()).toEqual({});
    expect(revisionSlotCurrent(compute)?.value).toBe('c0');
    expect(revisionSlotCurrent(render)?.value).toBe('r0');
  });

  it('a newer revision on ONE member makes the whole group edit stale', () => {
    const { compute, render, group } = make();
    group.accept(1);
    expect(acceptRevision(compute, 2).accepted).toBe(true); // a single-pipeline edit raced in
    expect(group.stageAll(1, { compute: 'c1', render: 'r1' })).toBe(false);
    expect(group.swapAll()).toEqual({});
    expect(revisionSlotCurrent(render)?.value).toBe('r0');
  });

  it('accept is all or nothing', () => {
    const { compute, render, group } = make();
    acceptRevision(compute, 5);
    expect(group.accept(3).accepted).toBe(false);
    expect(revisionSlotLatest(render)).toBe(-Infinity); // render was not touched
    expect(group.accept(6).accepted).toBe(true);
    expect(revisionSlotLatest(render)).toBe(6);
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
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    stageRevision(s, 1, 'p1');
    swapRevisionSlot(s);
    acceptRevision(s, 2);
    stageRevision(s, 2, 'p2');
    expect(replaceRevisionSlotLive(s, 'p1-rebuilt')?.revision).toBe(2);
    expect(revisionSlotCurrent(s)).toEqual({ revision: 1, value: 'p1-rebuilt' });
    expect(swapRevisionSlot(s)).toBeNull();
  });
});
