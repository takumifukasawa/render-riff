import { describe, expect, it } from 'vitest';
import {
  createRevisionSlot,
  setRevisionSlotInitial,
  acceptRevision,
  stageRevision,
  revisionSlotCurrent,
  swapRevisionSlot,
  revisionSlotLatest,
  isLatestRevision,
  supersedeRevision,
} from './revision-slot';

describe('RevisionSlot', () => {
  it('swaps a staged latest revision only at the frame boundary', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    expect(acceptRevision(s, 1).accepted).toBe(true);
    expect(stageRevision(s, 1, 'p1')).toBe(true);
    expect(revisionSlotCurrent(s)).toEqual({ revision: null, value: 'p0' });
    expect(swapRevisionSlot(s)).toEqual({ revision: 1, value: 'p1' });
    expect(revisionSlotCurrent(s)).toEqual({ revision: 1, value: 'p1' });
    expect(swapRevisionSlot(s)).toBeNull();
  });

  it('rejects revisions that are not newer than the latest accepted', () => {
    const s = createRevisionSlot<string>();
    expect(acceptRevision(s, 3).accepted).toBe(true);
    expect(acceptRevision(s, 2).accepted).toBe(false);
    expect(acceptRevision(s, 3).accepted).toBe(false);
    expect(revisionSlotLatest(s)).toBe(3);
  });

  it('drops a late result of an older revision (stale)', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    acceptRevision(s, 2);
    expect(isLatestRevision(s, 1)).toBe(false);
    expect(stageRevision(s, 1, 'p1')).toBe(false);
    expect(swapRevisionSlot(s)).toBeNull();
    expect(revisionSlotCurrent(s)?.value).toBe('p0');
  });

  it('drops a staged pipeline when a newer revision is accepted before the frame', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    stageRevision(s, 1, 'p1');
    const r = acceptRevision(s, 2);
    expect(r.accepted).toBe(true);
    expect(r.dropped).toEqual({ revision: 1, value: 'p1' });
    // Revision 2 fails: nothing to swap, last good (p0) stays.
    expect(swapRevisionSlot(s)).toBeNull();
    expect(revisionSlotCurrent(s)?.value).toBe('p0');
  });

  it('keeps the last good pipeline when the latest revision fails', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    stageRevision(s, 1, 'p1');
    swapRevisionSlot(s);
    acceptRevision(s, 2); // fails: never staged
    expect(swapRevisionSlot(s)).toBeNull();
    expect(revisionSlotCurrent(s)).toEqual({ revision: 1, value: 'p1' });
  });

  it('supersede advances latest without an apply: older builds are dropped', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    // Revision 2 was issued upstream and failed before reaching the engine.
    expect(supersedeRevision(s, 2)).toEqual({ superseded: true, dropped: null });
    expect(revisionSlotLatest(s)).toBe(2);
    expect(stageRevision(s, 1, 'p1')).toBe(false);
    expect(swapRevisionSlot(s)).toBeNull();
    expect(revisionSlotCurrent(s)?.value).toBe('p0');
  });

  it('supersede drops a staged older revision', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    acceptRevision(s, 1);
    stageRevision(s, 1, 'p1');
    expect(supersedeRevision(s, 2)).toEqual({
      superseded: true,
      dropped: { revision: 1, value: 'p1' },
    });
    expect(swapRevisionSlot(s)).toBeNull();
  });

  it('a superseding revision may still be accepted exactly once', () => {
    const s = createRevisionSlot<string>();
    setRevisionSlotInitial(s, 'p0');
    supersedeRevision(s, 2);
    expect(supersedeRevision(s, 2).superseded).toBe(false);
    expect(supersedeRevision(s, 1).superseded).toBe(false);
    expect(acceptRevision(s, 1).accepted).toBe(false);
    expect(acceptRevision(s, 2).accepted).toBe(true);
    expect(acceptRevision(s, 2).accepted).toBe(false);
    expect(stageRevision(s, 2, 'p2')).toBe(true);
    expect(swapRevisionSlot(s)).toEqual({ revision: 2, value: 'p2' });
  });
});
