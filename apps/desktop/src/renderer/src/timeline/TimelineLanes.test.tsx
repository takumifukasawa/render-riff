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
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const cs = real(el, pseudo);
    return new Proxy(cs, {
      get: (t, k) => {
        if (k === 'getPropertyValue')
          return (n: string) =>
            n === '--vj-size-timeline-row' ? `${ROW_H}px` : t.getPropertyValue(n);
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
const scene = { version: 7, entities: [cam] } as unknown as Scene;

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
