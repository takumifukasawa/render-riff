// @vitest-environment jsdom
// RB2 (review M4, decision 0029 §7): the Timeline panel's pointer wiring in a DOM: a key drag on
// the lanes (one undo step), Escape mid-drag (start document and selection back, transaction
// closed), a lost pointer capture (kept), a marquee (keys in the rectangle) and the ruler's
// duration drag. jsdom has no layout: the lanes are 1 px per tick (the panel's fallback viewport
// until the canvas reports a size) and the row height token is stubbed.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import { getTimelinePanel } from './commands-panel';
import {
  applyTimelineSnapshot,
  canUndoTimelineDoc,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset, TPF } from './gesture-fixtures';
import { TimelineView, type TimelineViewProps } from './TimelinePanel';
import { buildRows, flattenRows } from './view-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW_H = 24;
/** The row height token as the stylesheet gives it ('' = not applied yet). */
let rowToken = `${ROW_H}px`;
let host: HTMLDivElement;
let root: Root;
let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  rowToken = `${ROW_H}px`;
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const cs = real(el, pseudo);
    return new Proxy(cs, {
      get: (t, k) => {
        if (k === 'getPropertyValue')
          return (n: string) => (n === '--vj-size-timeline-row' ? rowToken : t.getPropertyValue(n));
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
  });
  frames = [];
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const runFrames = () =>
  act(() => {
    const f = frames;
    frames = [];
    for (const cb of f) cb(0);
  });

const cam = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [1, 2, 3], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 8, entities: [cam] } as unknown as Scene;

function docsWith(): TimelineDocs {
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
  return docs;
}

function render(docs: TimelineDocs) {
  const asset = timelineDoc(docs, 'a')!;
  const p: TimelineViewProps = {
    name: 'a',
    asset,
    scene,
    director: null,
    dirView: null,
    edit: {
      target: docsEditTarget(docs, 'a'),
      banner: null,
      onReload: () => {},
      params: [],
      declaredIds: null,
      refreshParams: () => {},
      entity: cam,
      registry: createSceneRegistry(),
    },
  };
  act(() => root.render(<TimelineView {...p} />));
}

/** The panel re-renders with the store's document (the panel does it through `useTimelineDoc`). */
const rerender = (docs: TimelineDocs) => render(docs);

const tid = (id: string) => {
  const el = document.querySelector(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el as HTMLElement;
};
const pointer = (el: Element, type: string, x: number, y = 0, init: MouseEventInit = {}) => {
  const e = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...init,
  });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void el.dispatchEvent(e));
};
const escape = () =>
  act(
    () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );

/** The y (lane coordinates) of the middle of the row showing `id`. */
function rowY(id: string): number {
  const rows = flattenRows(
    buildRows({ asset: gestureAsset(), scene, declaredParams: null }),
    new Set(),
  );
  const i = rows.findIndex((r) => r.row.id === id);
  if (i < 0) throw new Error(`no row ${id}: ${rows.map((r) => r.row.id).join(', ')}`);
  return i * ROW_H + ROW_H / 2;
}

/** The x curve of clip c1 (keys at 0 / 400 / 800 / 8000 relative to the clip start 4000). */
const xKeys = (docs: TimelineDocs) => {
  const t = timelineDoc(docs, 'a')!.tracks[0]!;
  return t.kind === 'property' ? t.clips[0]!.curves[0]!.keys.map((k) => k.tick) : [];
};
const X_ROW = 'binding:Cam/prop:transform.t/ch:0';

describe('Timeline lanes: pointer wiring (DOM)', () => {
  it('a key drag of 3 frames is one undo step', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointermove', 4400 + 3 * TPF, y);
    runFrames();
    pointer(lanes, 'pointerup', 4400 + 3 * TPF, y);
    expect(xKeys(docs)).toEqual([0, 800, 1600, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    undoTimelineDoc(docs, 'a');
    expect(xKeys(docs)).toEqual([0, 400, 800, 8000]);
    expect(canUndoTimelineDoc(docs, 'a')).toBe(false);
  });

  it('Escape mid-drag puts the document and the selection back and closes the transaction', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointermove', 4400 + 2 * TPF, y);
    runFrames();
    expect(xKeys(docs)).toEqual([0, 800, 1200, 8000]);
    escape();
    expect(xKeys(docs)).toEqual([0, 400, 800, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    expect(canUndoTimelineDoc(docs, 'a')).toBe(false);
    pointer(lanes, 'pointerup', 4400 + 2 * TPF, y); // the press is over: nothing more happens
    expect(xKeys(docs)).toEqual([0, 400, 800, 8000]);
    // the pressed key is still the selection (Delete removes it)
    rerender(docs);
    act(() => void getTimelinePanel()!.deleteSelection());
    expect(xKeys(docs)).toEqual([0, 800, 8000]);
  });

  it('a lost pointer capture keeps what the drag did', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointermove', 4400 + 2 * TPF, y);
    pointer(lanes, 'lostpointercapture', 4400 + 2 * TPF, y);
    expect(xKeys(docs)).toEqual([0, 800, 1200, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    expect(canUndoTimelineDoc(docs, 'a')).toBe(true);
  });

  it('a view switch mid-drag (API toggleCurves) cancels the drag: start document, no tx (RC1)', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointermove', 4400 + 2 * TPF, y);
    runFrames();
    expect(xKeys(docs)).toEqual([0, 800, 1200, 8000]);
    act(() => void getTimelinePanel()!.toggleCurves!());
    expect(getTimelinePanel()!.curvesShown!()).toBe(true);
    expect(xKeys(docs)).toEqual([0, 400, 800, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    // the rest of the press (captured by the lane area) changes nothing
    pointer(lanes, 'pointermove', 4400 + 4 * TPF, y);
    runFrames();
    pointer(lanes, 'pointerup', 4400 + 4 * TPF, y);
    expect(xKeys(docs)).toEqual([0, 400, 800, 8000]);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    expect(canUndoTimelineDoc(docs, 'a')).toBe(false);
  });

  it('a view switch mid marquee cancels it', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 13_000, y - ROW_H / 2 + 1);
    pointer(lanes, 'pointermove', 4300, y + ROW_H / 2 - 1);
    runFrames();
    act(() => void getTimelinePanel()!.toggleCurves!());
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([]);
    act(() => void getTimelinePanel()!.toggleCurves!());
    expect(document.querySelector('[data-testid="timeline-marquee"]')).toBeNull();
  });

  it('the row height token read late (no commit after it) still takes a press (RC1, L4)', () => {
    rowToken = ''; // the stylesheet is not applied when the body mounts
    const docs = docsWith();
    render(docs);
    rowToken = `${ROW_H}px`; // it arrives; nothing renders the panel again
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointermove', 4400 + 3 * TPF, y);
    runFrames();
    pointer(lanes, 'pointerup', 4400 + 3 * TPF, y);
    expect(xKeys(docs)).toEqual([0, 800, 1600, 8000]);
  });

  it('the row height token is read again when the lanes get a size (RC1, L4)', () => {
    const observers: (() => void)[] = [];
    const prevRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      rowToken = '';
      const docs = docsWith();
      render(docs);
      const shownRows = () => document.querySelectorAll('[data-testid^="timeline-row-"]').length;
      // no row height: the first pass renders every row
      expect(shownRows()).toBeGreaterThan(3);
      rowToken = `${ROW_H}px`;
      vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
        width: 800,
        height: ROW_H,
        left: 0,
        top: 0,
        right: 800,
        bottom: ROW_H,
        x: 0,
        y: 0,
      } as DOMRect);
      act(() => observers.forEach((cb) => cb()));
      // one row tall: the row window (1 row + 2 overscan) needs the row height
      expect(shownRows()).toBe(3);
    } finally {
      globalThis.ResizeObserver = prevRO;
    }
  });

  it('the detail bar keeps its slot with no selection (a selection never moves the lanes, RC1 H1)', () => {
    const docs = docsWith();
    render(docs);
    const bar = tid('timeline-detail-bar');
    expect(bar.children.length).toBe(0);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    pointer(lanes, 'pointerup', 4400, y);
    rerender(docs);
    expect(tid('timeline-detail-bar')).toBe(bar);
    expect(bar.children.length).toBeGreaterThan(0);
  });

  it('a marquee on an empty lane selects the keys inside it', () => {
    const docs = docsWith();
    render(docs);
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    // from an empty spot between the clips (12000..20000) leftwards over 4400 / 4800 / 12000
    pointer(lanes, 'pointerdown', 13_000, y - ROW_H / 2 + 1);
    expect(tid('timeline-marquee')).toBeTruthy();
    pointer(lanes, 'pointermove', 4300, y + ROW_H / 2 - 1);
    runFrames();
    pointer(lanes, 'pointerup', 4300, y + ROW_H / 2 - 1);
    expect(document.querySelector('[data-testid="timeline-marquee"]')).toBeNull();
    rerender(docs);
    act(() => void getTimelinePanel()!.deleteSelection());
    expect(xKeys(docs)).toEqual([0]);
  });

  it('a ruler press at the end line drags the duration (one step, display frames)', () => {
    const docs = docsWith();
    render(docs);
    const ruler = tid('timeline-ruler');
    pointer(ruler, 'pointerdown', 240_000);
    pointer(ruler, 'pointermove', 200_123);
    runFrames();
    pointer(ruler, 'pointerup', 200_123);
    expect(timelineDoc(docs, 'a')!.duration % TPF).toBe(0);
    expect(timelineDoc(docs, 'a')!.duration).toBe(Math.round(200_123 / TPF) * TPF);
    undoTimelineDoc(docs, 'a');
    expect(timelineDoc(docs, 'a')!.duration).toBe(240_000);
  });
});
