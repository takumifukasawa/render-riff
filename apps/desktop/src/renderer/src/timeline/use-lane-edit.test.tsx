// @vitest-environment jsdom
// RB1 (B1 review): a drag's replace transaction belongs to the file it began on. Unmounting the
// panel or switching the shown file mid-drag cancels it there (else that file stays `busy` for
// the session); Escape cancels a marquee too.
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDocFile,
  type TimelineDocs,
} from './docs';
import { docsEditTarget, type EditTarget } from './edit-target';
import { EMPTY_SELECTION, type PanelSelection } from './edit-selection';
import { gestureAsset } from './gesture-fixtures';
import { useNumberEdit, type NumberEdit } from './TimelineDetail';
import { useLaneEdit, type LaneEdit } from './use-lane-edit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function twoFiles(): TimelineDocs {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [
      { name: 'a', status: 'ok', timeline: gestureAsset(), rev: 1 },
      { name: 'b', status: 'ok', timeline: gestureAsset(), rev: 2 },
    ],
  });
  return docs;
}

const viewport = { originTick: 0, pxPerTick: 1 / 400 };
const current: { lane: LaneEdit | null; number: NumberEdit | null; sel: PanelSelection } = {
  lane: null,
  number: null,
  sel: EMPTY_SELECTION,
};

const setSel = (s: PanelSelection) => void (current.sel = s);
const noReport = () => {};

function Probe({ target }: { target: EditTarget | null }) {
  const asset = gestureAsset();
  const lane = useLaneEdit(
    target,
    { rows: [], viewport, rowH: 20, scrollTop: 0, asset, selection: EMPTY_SELECTION },
    setSel,
    noReport,
  );
  const number = useNumberEdit(target, noReport);
  useLayoutEffect(() => {
    current.lane = lane;
    current.number = number;
  });
  return null;
}

const ev = (x: number, pointerId = 1) =>
  ({
    button: 0,
    clientX: x,
    clientY: 5,
    pointerId,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} },
  }) as never;

/** Press the ruler at the end line: a duration drag (one replace transaction). */
function pressDuration(): void {
  const x = gestureAsset().duration * viewport.pxPerTick;
  act(() => current.lane!.ruler.onPointerDown(ev(x)));
}

const txOf = (docs: TimelineDocs, name: string) => timelineDocFile(docs, name)!.history!.tx;

describe('useLaneEdit: the drag transaction follows its own file (RB1)', () => {
  it('unmounting mid-drag cancels the transaction', () => {
    const docs = twoFiles();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'a')} />));
    pressDuration();
    expect(txOf(docs, 'a')).not.toBeNull();
    act(() => root.render(<></>));
    expect(txOf(docs, 'a')).toBeNull();
  });

  it('switching the file mid-drag cancels it on the old file; pointerup does not touch the new one', () => {
    const docs = twoFiles();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'a')} />));
    pressDuration();
    expect(txOf(docs, 'a')).not.toBeNull();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'b')} />));
    expect(txOf(docs, 'a')).toBeNull();
    act(() => current.lane!.lanes.onPointerUp(ev(0)));
    expect(txOf(docs, 'b')).toBeNull();
    expect(current.lane!.dragging).toBe(false);
  });

  it('a target that only re-renders (same object) keeps the drag', () => {
    const docs = twoFiles();
    const t = docsEditTarget(docs, 'a');
    act(() => root.render(<Probe target={t} />));
    pressDuration();
    act(() => root.render(<Probe target={t} />));
    expect(txOf(docs, 'a')).not.toBeNull();
    act(() => current.lane!.ruler.onPointerUp(ev(0)));
    expect(txOf(docs, 'a')).toBeNull();
  });

  it('Escape cancels a marquee: it is an active press and cancel() puts the selection back', () => {
    const docs = twoFiles();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'a')} />));
    // rows: [] -> an empty lane press starts a marquee
    act(() => current.lane!.lanes.onPointerDown(ev(10)));
    expect(current.lane!.marquee).not.toBeNull();
    expect(current.lane!.dragging).toBe(true); // the panel's Escape listener is armed
    let did = false;
    act(() => void (did = current.lane!.cancel()));
    expect(did).toBe(true);
    expect(current.lane!.marquee).toBeNull();
    expect(current.lane!.dragging).toBe(false);
  });
});

describe('useNumberEdit: the drag transaction follows its own file (RB1)', () => {
  const fieldOf = () =>
    current.number!('Duration', (_s, v) => [{ op: 'set', path: ['duration'], value: v }]);

  it('switching the file mid-drag cancels it on the old file', () => {
    const docs = twoFiles();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'a')} />));
    const f = fieldOf();
    act(() => f.onDragStart!());
    act(() => f.onDrag!(300_000));
    expect(txOf(docs, 'a')).not.toBeNull();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'b')} />));
    expect(txOf(docs, 'a')).toBeNull();
    // the field's stale callbacks do nothing to b
    act(() => f.onDrag!(310_000));
    act(() => f.onDragEnd!());
    expect(txOf(docs, 'b')).toBeNull();
    expect(timelineDocFile(docs, 'b')!.history!.undo).toHaveLength(0);
  });

  it('unmounting mid-drag cancels it', () => {
    const docs = twoFiles();
    act(() => root.render(<Probe target={docsEditTarget(docs, 'a')} />));
    const f = fieldOf();
    act(() => f.onDragStart!());
    act(() => root.render(<></>));
    expect(txOf(docs, 'a')).toBeNull();
  });
});
