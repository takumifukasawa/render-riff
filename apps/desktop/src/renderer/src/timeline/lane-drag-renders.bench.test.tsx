// @vitest-environment jsdom
// CE-perf (decision 0033 D15 / §5): how often the Timeline panel renders (commits) per lane key
// drag move, wired like the app (the document through `useTimelineDoc`, so every applied move
// re-renders the panel and its track list, `TrackRows`, which is not memoized). Numbers are printed
// for the task report. Measured at CE-perf: ~1.8 commits per move (the drag's own state and the
// applied document each render the panel once); the assert pins "at most two" so that a further
// echo is caught. One per move is CE5b's goal (at most one apply per frame, 0033 §5).
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import { applyTimelineSnapshot, createTimelineDocs, type TimelineDocs } from './docs';
import { gestureAsset, TPF } from './gesture-fixtures';
import { TimelineView } from './TimelinePanel';
import { useTimelineDoc } from './use-timeline-doc';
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

let commits = 0;
let renderMs = 0;

function Panel({ docs }: { docs: TimelineDocs }) {
  const v = useTimelineDoc('a', docs);
  if (!v) return null;
  return (
    <TimelineView
      name="a"
      asset={v.asset}
      scene={scene}
      director={null}
      dirView={null}
      edit={{
        target: v.target,
        banner: null,
        onReload: () => {},
        params: [],
        declaredIds: null,
        refreshParams: () => {},
        entity: cam,
        registry,
      }}
    />
  );
}
const registry = createSceneRegistry();

function render(docs: TimelineDocs) {
  act(() =>
    root.render(
      <Profiler
        id="timeline"
        onRender={(_id, _phase, actual) => {
          commits++;
          renderMs += actual;
        }}
      >
        <Panel docs={docs} />
      </Profiler>,
    ),
  );
}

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

const X_ROW = 'binding:Cam/prop:transform.t/ch:0';
const MOVES = 40;

describe('CE-perf: panel renders per lane drag move', () => {
  it('a key drag renders the panel at most twice per move', () => {
    const docs = docsWith();
    render(docs);
    runFrames();
    const lanes = tid('timeline-lanes');
    const y = rowY(X_ROW);
    pointer(lanes, 'pointerdown', 4400, y);
    runFrames();
    commits = 0;
    renderMs = 0;
    for (let i = 1; i <= MOVES; i++) {
      pointer(lanes, 'pointermove', 4400 + (i % 6) * TPF + (i % 2), y);
      runFrames();
    }
    const perMove = commits / MOVES;
    const ms = renderMs / MOVES;
    pointer(lanes, 'pointerup', 4400, y);
    console.info(
      `[CE-perf renders] ${MOVES} moves: ${commits} panel commits (${perMove.toFixed(2)} per move), render ${ms.toFixed(3)} ms per move (jsdom)`,
    );
    expect(perMove).toBeLessThanOrEqual(2);
  });
});
