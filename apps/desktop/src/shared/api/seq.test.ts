import { describe, expect, it } from 'vitest';
import { SEQ_EPOCH_ORIGIN, SEQ_SPAN, afterSeqState, newSeqBase, seqEpoch } from './seq';

describe('seq epoch (R703, F7 C2)', () => {
  it('a later page boot has a higher base; seqs stay safe integers', () => {
    const a = newSeqBase(SEQ_EPOCH_ORIGIN + 100_000);
    const b = newSeqBase(SEQ_EPOCH_ORIGIN + 160_000);
    expect(b).toBeGreaterThan(a);
    expect(seqEpoch(a + 5)).toBe(seqEpoch(a));
    expect(
      Number.isSafeInteger(newSeqBase(SEQ_EPOCH_ORIGIN + 10 * 365 * 86_400_000) + SEQ_SPAN),
    ).toBe(true);
  });

  it('afterSeqState: ready, wait, stale', () => {
    const old = 10 * SEQ_SPAN + 57;
    const fresh = 20 * SEQ_SPAN;
    expect(afterSeqState(old, null)).toBe('wait');
    expect(afterSeqState(old, old)).toBe('ready');
    expect(afterSeqState(old + 1, old)).toBe('wait');
    // the new document's counter restarted: the old number is from another session
    expect(afterSeqState(old, fresh + 1)).toBe('stale');
    // a new-session seq against the not yet replaced old mirror: wait for the snapshot
    expect(afterSeqState(fresh + 1, old)).toBe('wait');
    expect(afterSeqState(0, fresh + 1)).toBe('ready');
  });
});
