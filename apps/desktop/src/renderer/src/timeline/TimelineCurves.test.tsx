// @vitest-environment jsdom
// CE5a (decision 0033): the Curves view in the Timeline panel in a DOM: the toggle keeps the key
// selection / playhead / zoom and drops clips, the shown set is sticky, the first entry frames,
// F / A through the panel handle, previous / next key. The painter and the gestures are tested
// on their own (curve-draw / curve-hit / gesture-curves); the canvas is not drawn here.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { getTimelinePanel } from './commands-panel';
import { TimelineView, type TimelineEdit, type TimelineViewProps } from './TimelinePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 300, left: 0, top: 0, right: 800, bottom: 300, x: 0, y: 0 }) as DOMRect;
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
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

function props(docs: TimelineDocs): TimelineViewProps {
  const asset = timelineDoc(docs, 'a')!;
  const edit: TimelineEdit = {
    target: docsEditTarget(docs, 'a'),
    banner: null,
    onReload: () => {},
    params: [],
    declaredIds: null,
    refreshParams: () => {},
    entity: cam,
    registry: createSceneRegistry(),
  };
  return {
    name: 'a',
    asset,
    scene,
    director: null,
    dirView: {
      previewing: true,
      at: 0,
      director: {
        entity: 'd',
        component: 'c',
        timeline: 'a',
        tick: 6000,
        playing: false,
        wrap: 'hold',
        duration: asset.duration,
        tickResolution: asset.tickResolution,
      },
    } as TimelineViewProps['dirView'],
    edit,
  };
}

const tid = (id: string) => {
  const el = document.querySelector(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el as HTMLElement;
};
const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
const mode = (m: 'dope' | 'curves') =>
  act(() => (document.querySelector(`[data-mode="${m}"]`) as HTMLElement).click());
const swatches = () =>
  [...document.querySelectorAll('[data-testid^="timeline-curve-swatch-"]')].map((e) =>
    e.getAttribute('data-testid')!.slice('timeline-curve-swatch-'.length),
  );
const view = () => {
  const c = tid('timeline-curves');
  return {
    origin: Number(c.dataset.originTick),
    ppt: Number(c.dataset.pxPerTick),
    top: Number(c.dataset.valueTop),
    ppv: Number(c.dataset.pxPerValue),
  };
};
const mount = () => {
  const docs = docsWith();
  act(() => root.render(<TimelineView {...props(docs)} />));
  return docs;
};
/** The panel reads the store's current document through `useTimelineDoc`; tests re-render with it. */
const rerender = (docs: TimelineDocs) => act(() => root.render(<TimelineView {...props(docs)} />));

describe('Curves view in the Timeline panel (CE5a)', () => {
  it('the toggle switches the right area; Dope stays the default', () => {
    mount();
    expect(has('timeline-curves')).toBe(false);
    expect(tid('timeline-lanes').dataset.mode).toBe('dope');
    mode('curves');
    expect(has('timeline-curves')).toBe(true);
    expect(has('timeline-playhead')).toBe(true);
    mode('dope');
    expect(has('timeline-curves')).toBe(false);
  });

  it('keeps the key selection (and the detail row) across the toggle', () => {
    const docs = mount();
    act(() => tid('timeline-row-binding:Cam').click());
    act(() => tid('timeline-add-key').click());
    rerender(docs);
    expect(tid('timeline-detail').dataset.kind).toBe('keys');
    mode('curves');
    expect(tid('timeline-detail').dataset.kind).toBe('keys');
    mode('dope');
    expect(tid('timeline-detail').dataset.kind).toBe('keys');
  });

  it("shows the picked row's curves (swatch per channel); a pick change recomputes", () => {
    mount();
    act(() => tid('timeline-row-binding:Cam').click());
    mode('curves');
    expect(swatches().sort()).toEqual([
      'mv/light/intensity:',
      'mv/transform.t:0',
      'mv/transform.t:1',
    ]);
    act(() => tid('timeline-row-param:p1').click());
    expect(swatches()).toEqual(['p1/:']);
  });

  it('no pick, no selection: every number curve', () => {
    mount();
    mode('curves');
    expect(swatches().length).toBeGreaterThan(2);
  });

  it('the swatch hides / shows a curve and the choice survives leaving and entering', () => {
    mount();
    act(() => tid('timeline-row-binding:Cam').click());
    mode('curves');
    const sw = () => tid('timeline-curve-swatch-mv/transform.t:1');
    expect(sw().getAttribute('aria-pressed')).toBe('true');
    act(() => sw().click());
    expect(sw().getAttribute('aria-pressed')).toBe('false');
    mode('dope');
    mode('curves');
    expect(sw().getAttribute('aria-pressed')).toBe('false');
    act(() => sw().click());
    expect(sw().getAttribute('aria-pressed')).toBe('true');
  });

  it('the first entry frames the shown values and keeps the Dope time zoom; later entries keep the zoom', () => {
    mount();
    act(() => tid('timeline-row-binding:Cam').click());
    act(() => tid('timeline-zoom-in').click());
    const ruler = () =>
      [...document.querySelectorAll('.rr-tl-ruler-label')].map(
        (e) => `${(e as HTMLElement).dataset.frame}@${(e as HTMLElement).style.transform}`,
      );
    const dopeRuler = ruler();
    expect(dopeRuler.length).toBeGreaterThan(0);
    mode('curves');
    const first = view();
    expect(first.ppv).toBeGreaterThan(0);
    // RC1 (0033 §5-1 "the toggle keeps the time zoom"): the first entry frames only the values;
    // the time axis stays the Dope one
    expect(ruler()).toEqual(dopeRuler);
    mode('dope');
    expect(ruler()).toEqual(dopeRuler);
    act(() => tid('timeline-zoom-in').click());
    mode('curves');
    const zoomed = view();
    expect(zoomed.ppt).toBeGreaterThan(first.ppt);
    expect(zoomed.ppv).toBe(first.ppv);
    mode('dope');
    mode('curves');
    expect(view()).toEqual(zoomed);
  });

  it('the panel handle: curvesShown / toggleCurves / frameSelection / frameAllCurves', () => {
    const docs = mount();
    const h = getTimelinePanel()!;
    expect(h.curvesShown!()).toBe(false);
    act(() => void h.toggleCurves!());
    expect(h.curvesShown!()).toBe(true);
    expect(has('timeline-curves')).toBe(true);
    act(() => tid('timeline-zoom-out').click());
    const out = view();
    act(() => void h.frameAllCurves!());
    const all = view();
    expect(all.ppt).not.toBe(out.ppt);
    // F with a selection frames the selected keys
    act(() => tid('timeline-row-binding:Cam').click());
    act(() => void h.toggleCurves!());
    act(() => tid('timeline-add-key').click());
    rerender(docs);
    act(() => void h.toggleCurves!());
    expect(h.selectedKeys!().length).toBe(3);
    act(() => void h.frameSelection!());
    expect(view().ppt).not.toBe(all.ppt);
    act(() => void h.toggleCurves!());
    expect(h.curvesShown!()).toBe(false);
  });

  it('goToKey moves the playhead to the previous / next key of the picked row', () => {
    mount();
    const h = getTimelinePanel()!;
    act(() => tid('timeline-row-binding:Cam').click());
    // playhead 6000; keys of Cam at 4000 / 4400 / 4800 / 12000 (clip c1), 20000 (c2)
    let answer: unknown;
    act(() => void (answer = h.goToKey!(1)));
    expect(answer).toMatchObject({ moved: true, tick: expect.any(Number) });
    expect(tid('timeline-playhead').style.transform).toContain('translateX(');
    act(() => void h.goToKey!(-1));
    act(() => void h.goToKey!(-1));
    act(() => void h.goToKey!(-1));
    act(() => void h.goToKey!(-1));
    // before the first key: a hint, no throw
    act(() => void (answer = h.goToKey!(-1)));
    expect(answer).toEqual({ moved: false });
    expect(tid('timeline-problem').textContent).toBe('No previous key');
  });
});
