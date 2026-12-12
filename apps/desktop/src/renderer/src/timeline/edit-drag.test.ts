import { describe, expect, it } from 'vitest';
import type { DocOp } from '@render-riff/timeline';
import {
  applyTimelineSnapshot,
  canUndoTimelineDoc,
  createTimelineDocs,
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocFile,
  undoTimelineDoc,
  type TimelineDocsChange,
} from './docs';
import { cancelDrag, endDrag, moveDrag, startDrag } from './edit-drag';
import { docsEditTarget, type EditTarget } from './edit-target';
import { gestureAsset, ticksOf } from './gesture-fixtures';
import type { KeyRef } from './gesture-refs';

/** TB7b (decision 0029 §1 / §7): a panel drag is one replace transaction of the document. */

function setup() {
  const changes: TimelineDocsChange[] = [];
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: gestureAsset(), rev: 1 }],
  });
  subscribeTimelineDocs(docs, (c) => changes.push(c));
  return { docs, target: docsEditTarget(docs, 'a'), changes };
}
const kx = (tick: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick,
});
const keyMove = { kind: 'key-move', anchor: kx(400) } as const;

describe('timeline panel drag', () => {
  it('1000 moves end as one undo step holding the final position', () => {
    const { docs, target } = setup();
    const start = timelineDoc(docs, 'a')!;
    const d = startDrag(target, keyMove, 10_000, [kx(400)], 'Move keys')!;
    for (let i = 1; i <= 1000; i++) moveDrag(target, d, 10_000 + (i % 7) * 400);
    moveDrag(target, d, 10_000 + 2000);
    const r = endDrag(target, d);
    expect(r.problem).toBeNull();
    expect(r.selection).toEqual([kx(2400)]);
    expect(ticksOf(timelineDoc(docs, 'a')!, 'mv', 'c1')).toEqual([0, 800, 2400, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.undo).toHaveLength(1);
    undoTimelineDoc(docs, 'a');
    expect(timelineDoc(docs, 'a')).toEqual(start);
  });

  it('a move whose snapped position did not change does not reach the document', () => {
    const { target, changes } = setup();
    const d = startDrag(target, keyMove, 10_000, [], 'Move keys')!;
    expect(moveDrag(target, d, 10_000 + 100)).toBe(false);
    expect(changes.filter((c) => c.kind === 'ops')).toHaveLength(0);
    expect(moveDrag(target, d, 10_000 + 2000)).toBe(true);
    expect(changes.filter((c) => c.kind === 'ops')).toHaveLength(1);
    endDrag(target, d);
  });

  it('Escape returns the start document (===) and the start selection', () => {
    const { docs, target } = setup();
    const start = timelineDoc(docs, 'a')!;
    const d = startDrag(
      target,
      { kind: 'clip-move', clip: { trackId: 'mv', clipId: 'c1' } },
      0,
      [kx(0)],
      'Move clip',
    )!;
    moveDrag(target, d, 2000);
    expect(timelineDoc(docs, 'a')).not.toBe(start);
    expect(cancelDrag(target, d)).toEqual([kx(0)]);
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(canUndoTimelineDoc(docs, 'a')).toBe(false);
  });

  it('a refused move keeps the last valid state and marks the drag invalid', () => {
    const doc = gestureAsset();
    let replaced = 0;
    const target: EditTarget = {
      doc: () => doc,
      apply: () => null,
      begin: () => true,
      replace: (ops: readonly DocOp[]) => (++replaced === 2 ? `refused ${ops.length}` : null),
      commit: () => null,
      cancel: () => {},
    };
    const d = startDrag(target, keyMove, 0, [], 'Move keys')!;
    moveDrag(target, d, 400 * 3);
    expect(d.invalid).toBe(false);
    const sel = d.selection;
    moveDrag(target, d, 400 * 4);
    expect(d.invalid).toBe(true);
    expect(d.problem).toMatch(/^refused/);
    expect(d.selection).toBe(sel);
  });

  it('a commit the full check refuses cancels back to the start and reports it', () => {
    const { docs, target } = setup();
    const start = timelineDoc(docs, 'a')!;
    const h = timelineDocFile(docs, 'a')!.history!;
    const d = startDrag(target, keyMove, 10_000, [], 'Move keys')!;
    moveDrag(target, d, 12_000);
    h.check = () => [{ path: 'tracks.0', message: 'nope' }];
    const r = endDrag(target, d);
    expect(r.problem).toMatch(/tracks\.0: nope/);
    expect(r.selection).toEqual([]);
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(h.tx).toBeNull();
  });

  it('apply is one undo step and reports a refusal as text', () => {
    const { docs, target } = setup();
    expect(
      target.apply([{ op: 'set', path: ['duration'], value: 480_000 }], 'Duration'),
    ).toBeNull();
    expect(timelineDoc(docs, 'a')!.duration).toBe(480_000);
    expect(target.apply([{ op: 'set', path: ['duration'], value: -1 }], 'Duration')).toMatch(
      /duration/,
    );
    expect(timelineDocFile(docs, 'a')!.history!.undo).toHaveLength(1);
  });
});
