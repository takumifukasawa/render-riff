import {
  beginDocTx,
  cancelDocTx,
  checkTimelineDoc,
  commitDocTx,
  createTimelineHistory,
  replaceDocTx,
  undoDoc,
  type TimelineAsset,
} from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import { applyValid, gestureAsset, ticksOf } from './gesture-fixtures';
import {
  beginGesture,
  cancelGesture,
  endGesture,
  moveGesture,
  resolveKeyRefs,
  type GestureSpec,
  type KeyRef,
} from './gesture';

const kx = (tick: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick,
});
const c1 = { trackId: 'mv', clipId: 'c1' };

/** Drive a gesture through a doc history as the panel does. */
function drag(
  doc: TimelineAsset,
  spec: GestureSpec,
  ticks: number[],
  selection: KeyRef[] = [],
): { h: ReturnType<typeof createTimelineHistory>; sel: KeyRef[]; steps: number } {
  const h = createTimelineHistory(doc);
  const g = beginGesture(doc, spec, 10_000, selection)!;
  beginDocTx(h, 'replace', 'drag');
  let steps = 0;
  for (const t of ticks) {
    const s = moveGesture(g, t);
    if (!s) continue;
    steps++;
    if (s.docChanged) {
      const r = replaceDocTx(h, s.ops);
      expect(r.ok).toBe(true);
    }
    expect(checkTimelineDoc(h.doc)).toBeNull();
  }
  const end = endGesture(g);
  commitDocTx(h);
  return { h, sel: end.selection, steps };
}

describe('gesture state machine', () => {
  it('key move: each step from the start document, selection by identity', () => {
    const a = gestureAsset();
    const { h, sel } = drag(
      a,
      { kind: 'key-move', anchor: kx(400) },
      [10_400, 11_000, 12_000],
      [kx(400)],
    );
    const b = h.doc as TimelineAsset;
    expect(ticksOf(b, 'mv', 'c1')).toEqual([0, 800, 2400, 8000]);
    expect(resolveKeyRefs(b, sel)).toEqual([kx(2400)]);
    expect(h.undo).toHaveLength(1); // one undo step for the whole drag
    undoDoc(h);
    expect(h.doc).toEqual(a);
  });

  it('key move: an occupied frame keeps the last valid position and marks invalid', () => {
    const a = gestureAsset();
    const g = beginGesture(a, { kind: 'key-move', anchor: kx(400) }, 0, [kx(400)])!;
    const s1 = moveGesture(g, 800)!; // 400 -> 1200
    expect(s1).toMatchObject({ docChanged: true, invalid: false, selection: [kx(1200)] });
    const s2 = moveGesture(g, 400)!; // 400 -> 800: occupied
    expect(s2).toMatchObject({ docChanged: false, invalid: true, selection: [kx(1200)] });
    expect(s2.ops).toBe(s1.ops);
    expect(moveGesture(g, 410)).toBeNull(); // still invalid
    expect(moveGesture(g, 1200)).toMatchObject({ docChanged: true, invalid: false }); // jumped over
    expect(endGesture(g).selection).toEqual([kx(1600)]);
  });

  it('skips moves whose snapped position did not change', () => {
    const a = gestureAsset();
    const g = beginGesture(a, { kind: 'clip-move', clip: c1 }, 0, [])!;
    expect(moveGesture(g, 50)).toBeNull(); // still on the same frame
    expect(moveGesture(g, 400)).toMatchObject({ docChanged: true });
    expect(moveGesture(g, 450)).toBeNull();
  });

  it('marks a blocked clip move invalid but still applies the clamped position', () => {
    const a = gestureAsset();
    const g = beginGesture(a, { kind: 'clip-move', clip: c1 }, 0, [])!;
    const s = moveGesture(g, 100_000)!;
    expect(s).toMatchObject({ invalid: true, docChanged: true });
    applyValid(a, s.ops);
  });

  it('start trim shifts the selected refs of the clip', () => {
    const a = gestureAsset();
    const { sel, h } = drag(
      a,
      { kind: 'clip-resize', clip: c1, side: 'start' },
      [10_800],
      [kx(800)],
    );
    expect(resolveKeyRefs(h.doc as TimelineAsset, sel)).toEqual([kx(0)]);
  });

  it('Escape: cancel restores the start document and the start selection', () => {
    const a = gestureAsset();
    const h = createTimelineHistory(a);
    const g = beginGesture(a, { kind: 'key-move', anchor: kx(800) }, 0, [kx(400)])!;
    expect(g.moving).toEqual([kx(800)]); // unselected anchor moves alone
    beginDocTx(h, 'replace');
    replaceDocTx(h, moveGesture(g, 1200)!.ops);
    expect(h.doc).not.toBe(a);
    const c = cancelGesture(g);
    cancelDocTx(h);
    expect(h.doc).toBe(a);
    expect(c.doc).toBe(a);
    expect(c.selection).toEqual([kx(400)]);
  });

  it('refuses gestures on missing targets', () => {
    const a = gestureAsset();
    expect(beginGesture(a, { kind: 'key-move', anchor: kx(123) }, 0, [])).toBeNull();
    expect(
      beginGesture(a, { kind: 'ease', clip: { trackId: 'mv', clipId: 'x' }, side: 'in' }, 0, []),
    ).toBeNull();
  });

  it('every gesture kind keeps the document valid over a pointer sweep', () => {
    const a = gestureAsset();
    const sweep = Array.from(
      { length: 300 },
      (_, i) => 10_000 + Math.round(Math.sin(i * 0.37) * 30_000),
    );
    const specs: GestureSpec[] = [
      { kind: 'key-move', anchor: kx(400) },
      { kind: 'clip-move', clip: c1 },
      { kind: 'clip-resize', clip: c1, side: 'start' },
      { kind: 'clip-resize', clip: { trackId: 'mv', clipId: 'c2' }, side: 'end' },
      { kind: 'ease', clip: c1, side: 'out' },
      { kind: 'duration' },
    ];
    for (const spec of specs) drag(a, spec, sweep, [kx(0), kx(400), kx(8000)]);
  });
});
