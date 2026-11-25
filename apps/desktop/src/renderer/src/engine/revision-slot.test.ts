import { describe, expect, it } from 'vitest';
import { RevisionSlot } from './revision-slot';

describe('RevisionSlot', () => {
  it('swaps a staged latest revision only at the frame boundary', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    expect(s.accept(1).accepted).toBe(true);
    expect(s.stage(1, 'p1')).toBe(true);
    expect(s.current).toEqual({ revision: null, value: 'p0' });
    expect(s.swap()).toEqual({ revision: 1, value: 'p1' });
    expect(s.current).toEqual({ revision: 1, value: 'p1' });
    expect(s.swap()).toBeNull();
  });

  it('rejects revisions that are not newer than the latest accepted', () => {
    const s = new RevisionSlot<string>();
    expect(s.accept(3).accepted).toBe(true);
    expect(s.accept(2).accepted).toBe(false);
    expect(s.accept(3).accepted).toBe(false);
    expect(s.latest).toBe(3);
  });

  it('drops a late result of an older revision (stale)', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    s.accept(2);
    expect(s.isLatest(1)).toBe(false);
    expect(s.stage(1, 'p1')).toBe(false);
    expect(s.swap()).toBeNull();
    expect(s.current?.value).toBe('p0');
  });

  it('drops a staged pipeline when a newer revision is accepted before the frame', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    s.stage(1, 'p1');
    const r = s.accept(2);
    expect(r.accepted).toBe(true);
    expect(r.dropped).toEqual({ revision: 1, value: 'p1' });
    // Revision 2 fails: nothing to swap, last good (p0) stays.
    expect(s.swap()).toBeNull();
    expect(s.current?.value).toBe('p0');
  });

  it('keeps the last good pipeline when the latest revision fails', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    s.stage(1, 'p1');
    s.swap();
    s.accept(2); // fails: never staged
    expect(s.swap()).toBeNull();
    expect(s.current).toEqual({ revision: 1, value: 'p1' });
  });

  it('supersede advances latest without an apply: older builds are dropped', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    // Revision 2 was issued upstream and failed before reaching the engine.
    expect(s.supersede(2)).toEqual({ superseded: true, dropped: null });
    expect(s.latest).toBe(2);
    expect(s.stage(1, 'p1')).toBe(false);
    expect(s.swap()).toBeNull();
    expect(s.current?.value).toBe('p0');
  });

  it('supersede drops a staged older revision', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.accept(1);
    s.stage(1, 'p1');
    expect(s.supersede(2)).toEqual({ superseded: true, dropped: { revision: 1, value: 'p1' } });
    expect(s.swap()).toBeNull();
  });

  it('a superseding revision may still be accepted exactly once', () => {
    const s = new RevisionSlot<string>();
    s.setInitial('p0');
    s.supersede(2);
    expect(s.supersede(2).superseded).toBe(false);
    expect(s.supersede(1).superseded).toBe(false);
    expect(s.accept(1).accepted).toBe(false);
    expect(s.accept(2).accepted).toBe(true);
    expect(s.accept(2).accepted).toBe(false);
    expect(s.stage(2, 'p2')).toBe(true);
    expect(s.swap()).toEqual({ revision: 2, value: 'p2' });
  });
});
