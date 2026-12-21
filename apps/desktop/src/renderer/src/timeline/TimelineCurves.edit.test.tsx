// @vitest-environment jsdom
// CE5b (decision 0033 D3 / D4 / D6 / D7 / D8 / D14): editing in the Curves view of the Timeline
// panel, wired like the app (the document through `useTimelineDoc`): key drag in time and value
// with a readout, Shift / Alt pressed mid-drag, handle drag (auto -> user, Alt break), box select,
// Alt+click shape-kept insert, Escape, one undo step per drag, at most one apply per frame, a
// Record transaction and a curve drag refusing each other, dimmed rows, Fit framing values.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import { evalCurve, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';
import { getWindowCommands } from '../commands/window-commands';
import { registerCommands } from '../commands/registry';
import { getTimelinePanel } from './commands-panel';
import { curvesAsset, x1 } from './curve-fixtures';
import { keyHandles } from './curve-hit';
import { curveInstances, instanceCurve, type CurvesScale } from './curve-view';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  cancelTimelineDocTx,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  type TimelineDocs,
} from './docs';
import { TimelineView } from './TimelinePanel';
import { useTimelineDoc } from './use-timeline-doc';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const F = 400; // ticks per frame (24000 / 60)
let host: HTMLDivElement;
let root: Root;
let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 300, left: 0, top: 0, right: 800, bottom: 300, x: 0, y: 0 }) as DOMRect;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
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
});

const cam = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [1, 2, 3], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 8, entities: [cam] } as unknown as Scene;
const registry = createSceneRegistry();

function docsWith(asset: TimelineAsset = curvesAsset()): TimelineDocs {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: asset, rev: 1 }],
  });
  return docs;
}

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

const tid = (id: string) => {
  const el = document.querySelector(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el as HTMLElement;
};
const runFrames = () =>
  act(() => {
    const f = frames;
    frames = [];
    for (const cb of f) cb(0);
  });
type Mods = { shiftKey?: boolean; altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
const pointer = (type: string, x: number, y: number, init: MouseEventInit & Mods = {}) => {
  const e = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...init,
  });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void tid('timeline-curves').dispatchEvent(e));
};
const key = (type: 'keydown' | 'keyup', k: string, init: KeyboardEventInit = {}) =>
  act(() => void window.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, ...init })));

/** Mount, pick the Cam row and enter Curves (framed on Cam's number curves). */
function curves(asset?: TimelineAsset) {
  const docs = docsWith(asset);
  act(() => root.render(<Panel docs={docs} />));
  runFrames();
  act(() => tid('timeline-row-binding:Cam').click());
  act(() => (document.querySelector('[data-mode="curves"]') as HTMLElement).click());
  runFrames();
  return docs;
}
const scaleOf = (): CurvesScale => {
  const c = tid('timeline-curves');
  return {
    originTick: Number(c.dataset.originTick),
    pxPerTick: Number(c.dataset.pxPerTick),
    valueTop: Number(c.dataset.valueTop),
    pxPerValue: Number(c.dataset.pxPerValue),
  };
};
const px = (s: CurvesScale, tick: number, value: number) => ({
  x: (tick - s.originTick) * s.pxPerTick,
  y: (s.valueTop - value) * s.pxPerValue,
});
const undoCount = (docs: TimelineDocs) => timelineDocFile(docs, 'a')!.history!.undo.length;
/** Clip c1's x curve (starts at tick 4000 = frame 10). */
const xKeys = (docs: TimelineDocs): TimelineKey[] =>
  (timelineDoc(docs, 'a')!.tracks[0] as { clips: { curves: { keys: TimelineKey[] }[] }[] })
    .clips[0]!.curves[0]!.keys;
const C1 = 10 * F;

describe('Curves editing in the Timeline panel (CE5b)', () => {
  it('a key drag moves time and value, shows a readout, and is one undo step', () => {
    const docs = curves();
    const s = scaleOf();
    const at = px(s, C1 + 20 * F, 10); // x key at frame 20 of the clip, value 10
    const undo0 = undoCount(docs);
    pointer('pointerdown', at.x, at.y);
    const to = px(s, C1 + 25 * F, 8);
    pointer('pointermove', to.x, to.y);
    pointer('pointermove', to.x + 0.2, to.y); // two moves in one frame: one apply
    runFrames();
    expect(tid('timeline-curves').dataset.readout).toBe('f35  8.000');
    pointer('pointerup', to.x, to.y);
    const k = xKeys(docs)[1]!;
    expect(k.tick).toBe(25 * F);
    expect(k.value).toBeCloseTo(8, 2);
    expect(undoCount(docs)).toBe(undo0 + 1);
    expect(tid('timeline-curves').dataset.readout).toBeUndefined();
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([x1(25, F)]);
  });

  it('Shift pressed mid-drag keeps only the dominant axis; Escape returns the start document', () => {
    const docs = curves();
    const s = scaleOf();
    const start = timelineDoc(docs, 'a');
    const at = px(s, C1 + 20 * F, 10);
    pointer('pointerdown', at.x, at.y);
    const to = px(s, C1 + 30 * F, 9.5); // mostly to the right
    pointer('pointermove', to.x, to.y);
    runFrames();
    expect(xKeys(docs)[1]!.value).not.toBe(10);
    key('keydown', 'Shift', { shiftKey: true });
    runFrames();
    expect(xKeys(docs)[1]).toMatchObject({ tick: 30 * F, value: 10 });
    key('keydown', 'Escape', { shiftKey: true });
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
  });

  it('a handle drag makes the key user with a tangent; Alt pressed mid-drag breaks it', () => {
    const docs = curves();
    const s = scaleOf();
    const at = px(s, C1 + 20 * F, 10);
    pointer('pointerdown', at.x, at.y); // select the key (a click)
    pointer('pointerup', at.x, at.y);
    const h = keyHandles(timelineDoc(docs, 'a')!, s, x1(20, F)).find((g) => g.side === 'out')!;
    const undo0 = undoCount(docs);
    pointer('pointerdown', h.x, h.y);
    pointer('pointermove', h.x + 4, h.y - 30);
    runFrames();
    const k = xKeys(docs)[1]!;
    expect(k.tangentMode).toBe('user');
    expect(typeof k.tangent).toBe('number');
    expect(tid('timeline-curves').dataset.readout).toMatch(/^out -?\d+\.\d{3}\/s$/);
    key('keydown', 'Alt', { altKey: true });
    runFrames();
    const b = xKeys(docs)[1]!;
    expect(b.tangentMode).toBe('break');
    expect('tangent' in b).toBe(false);
    pointer('pointerup', h.x + 4, h.y - 30, { altKey: true });
    expect(undoCount(docs)).toBe(undo0 + 1);
  });

  it('an empty drag box-selects keys in time x value; Shift adds', () => {
    curves();
    const s = scaleOf();
    // around the x keys at frames 0 and 20 (values 0 and 10), not the y keys (value 5 at 0 / 40)
    const a = px(s, C1 - 2 * F, 11);
    const b = px(s, C1 + 22 * F, 7);
    pointer('pointerdown', a.x, a.y);
    pointer('pointermove', b.x, b.y);
    runFrames();
    expect(tid('timeline-curves-box')).toBeTruthy();
    pointer('pointerup', b.x, b.y);
    expect(document.querySelector('[data-testid="timeline-curves-box"]')).toBeNull();
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([x1(20, F)]);
    const c = px(s, C1 - 2 * F, 1);
    const d = px(s, C1 + 2 * F, -1);
    pointer('pointerdown', c.x, c.y, { shiftKey: true });
    pointer('pointermove', d.x, d.y, { shiftKey: true });
    pointer('pointerup', d.x, d.y, { shiftKey: true });
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([x1(20, F), x1(0, F)]);
  });

  it('Alt+click on a curve adds a shape-kept key (one undo step)', () => {
    const docs = curves();
    const s = scaleOf();
    // the x curve between its keys at frames 0 and 20, at frame 4 (away from the y curve's 5)
    const tick = C1 + 4 * F;
    const asset = timelineDoc(docs, 'a')!;
    const inst = curveInstances(asset, { trackId: 'mv', curve: 'transform.t:0' })[0]!;
    const p = px(s, tick, evalCurve(instanceCurve(asset, inst), 4 * F));
    const undo0 = undoCount(docs);
    pointer('pointerdown', p.x, p.y, { altKey: true });
    pointer('pointerup', p.x, p.y, { altKey: true });
    const keys = xKeys(docs);
    expect(keys.map((k) => k.tick)).toEqual([0, 4 * F, 20 * F, 60 * F]);
    expect(keys[1]!.tangentMode).toBe('user');
    expect(undoCount(docs)).toBe(undo0 + 1);
  });

  it('a Record transaction refuses a curve drag; a curve drag refuses a Record transaction', () => {
    const docs = curves();
    const s = scaleOf();
    const at = px(s, C1 + 20 * F, 10);
    // a Record drag holds the file's replace transaction
    expect(beginTimelineDocTx(docs, 'a', 'replace', 'Record')).toBe(true);
    const held = timelineDoc(docs, 'a');
    pointer('pointerdown', at.x, at.y);
    pointer('pointermove', at.x + 30, at.y + 30);
    runFrames();
    pointer('pointerup', at.x + 30, at.y + 30);
    expect(tid('timeline-problem').textContent).toBe('Cannot edit now (another edit is open)');
    expect(timelineDoc(docs, 'a')).toBe(held);
    cancelTimelineDocTx(docs, 'a');
    // the curve drag holds it now: Record's press sees the open transaction (record-session)
    pointer('pointerdown', at.x, at.y);
    expect(timelineDocFile(docs, 'a')!.history!.tx).not.toBeNull();
    expect(beginTimelineDocTx(docs, 'a', 'replace', 'Record')).toBe(false);
    pointer('pointerup', at.x, at.y);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
  });

  it('a view switch mid-drag (API toggleCurves) cancels the drag: start document, no tx (RC1)', () => {
    const docs = curves();
    const s = scaleOf();
    const start = timelineDoc(docs, 'a');
    const undo0 = undoCount(docs);
    const at = px(s, C1 + 20 * F, 10);
    pointer('pointerdown', at.x, at.y);
    const to = px(s, C1 + 25 * F, 8);
    pointer('pointermove', to.x, to.y);
    runFrames();
    expect(timelineDoc(docs, 'a')).not.toBe(start);
    act(() => void getTimelinePanel()!.toggleCurves!());
    expect(getTimelinePanel()!.curvesShown!()).toBe(false);
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    // the rest of the press lands on the Dope lanes: nothing more happens
    const lanes = tid('timeline-lanes');
    const send = (type: string) => {
      const e = new MouseEvent(type, { bubbles: true, clientX: 300, clientY: 40, button: 0 });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      act(() => void lanes.dispatchEvent(e));
    };
    send('pointermove');
    runFrames();
    send('pointerup');
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(undoCount(docs)).toBe(undo0);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
  });

  it('a view switch mid box select cancels it (the selection before the press)', () => {
    curves();
    const s = scaleOf();
    const a = px(s, C1 - 2 * F, 11);
    const b = px(s, C1 + 22 * F, 7);
    const before = getTimelinePanel()!.selectedKeys!();
    pointer('pointerdown', a.x, a.y);
    pointer('pointermove', b.x, b.y);
    runFrames();
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([x1(20, F)]);
    act(() => void getTimelinePanel()!.toggleCurves!());
    expect(getTimelinePanel()!.selectedKeys!()).toEqual(before);
    expect(document.querySelector('[data-testid="timeline-curves-box"]')).toBeNull();
  });

  it('dims rows with nothing drawn in Curves, with the reason (D6)', () => {
    const asset = curvesAsset();
    asset.tracks.push({
      id: 'act',
      kind: 'activation',
      binding: 'Cam',
      clips: [{ id: 'a1', start: 0, duration: 4000 }],
    });
    curves(asset);
    const rows = [...document.querySelectorAll('[data-testid^="timeline-row-"]')] as HTMLElement[];
    const dimmed = rows.filter((r) => r.hasAttribute('data-dimmed')).map((r) => r.dataset.testid!);
    // the text curve (a string) and the activation track; the text row's tooltip stays its
    // problem (the entity has no text component), the activation row's is the reason
    expect(dimmed.length).toBe(2);
    expect(dimmed.some((id) => id.includes('text'))).toBe(true);
    const act_ = rows.find(
      (r) => r.hasAttribute('data-dimmed') && !r.dataset.testid!.includes('text'),
    )!;
    expect(act_.getAttribute('data-tip')).toBe('Activation tracks are not drawn in Curves');
    expect(tid('timeline-row-binding:Cam').hasAttribute('data-dimmed')).toBe(false);
    act(() => (document.querySelector('[data-mode="dope"]') as HTMLElement).click());
    expect(document.querySelector('[data-dimmed]')).toBeNull();
  });

  it('Fit in Curves frames the values as A does', () => {
    curves();
    // (the first entry keeps the Dope time zoom, RC1: Fit frames time and values)
    act(() => tid('timeline-zoom-fit').click());
    const framed = scaleOf();
    // pan the values away (middle drag), then Fit
    pointer('pointerdown', 100, 100, { button: 1 });
    pointer('pointermove', 100, 180, { button: 1 });
    pointer('pointerup', 100, 180, { button: 1 });
    expect(scaleOf().valueTop).not.toBe(framed.valueTop);
    act(() => tid('timeline-zoom-fit').click());
    expect(scaleOf()).toEqual(framed);
  });
});

describe('Key menu (CE5c, 0033 D11)', () => {
  let ran: { id: string; args: unknown }[] = [];
  let off = () => {};
  beforeEach(() => {
    ran = [];
    const log = (id: string) => ({
      id,
      title: id,
      run: (args?: unknown) => void ran.push({ id, args }),
    });
    off = registerCommands(getWindowCommands(), [
      log('timeline.setTangentMode'),
      log('timeline.setInterpolation'),
    ]);
  });
  afterEach(() => off());

  const contextmenu = (x: number, y: number) => {
    const e = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    });
    act(() => void tid('timeline-curves').dispatchEvent(e));
    return e;
  };
  const menu = () => document.querySelector('[data-testid="timeline-key-menu"]');

  it('a right-click on a key selects it and opens the menu; the items run the CE6 commands', () => {
    curves();
    const s = scaleOf();
    const at = px(s, C1 + 20 * F, 10);
    const e = contextmenu(at.x, at.y);
    expect(e.defaultPrevented).toBe(true);
    expect(getTimelinePanel()!.selectedKeys!()).toEqual([x1(20, F)]);
    expect(menu()).not.toBeNull();
    const items = [...document.querySelectorAll('[data-testid^="timeline-key-menu-"]')].map((n) =>
      n.getAttribute('data-testid')!.replace('timeline-key-menu-', ''),
    );
    expect(items).toEqual([
      'auto',
      'user',
      'break',
      'flat',
      'linear',
      'constant',
      'cubic',
      'ease',
      'delete',
    ]);
    act(() => tid('timeline-key-menu-flat').click());
    expect(menu()).toBeNull();
    act(() => void contextmenu(at.x, at.y));
    act(() => tid('timeline-key-menu-ease').click());
    act(() => void contextmenu(at.x, at.y));
    act(() => tid('timeline-key-menu-cubic').click());
    expect(ran).toEqual([
      { id: 'timeline.setTangentMode', args: { mode: 'flat' } },
      { id: 'timeline.setInterpolation', args: { interpolation: 'ease', ease: 'sineInOut' } },
      { id: 'timeline.setInterpolation', args: { interpolation: 'cubic' } },
    ]);
  });

  it('UX3: Delete key in the key menu deletes the selected key (one undo step)', () => {
    const docs = curves();
    const s = scaleOf();
    const at = px(s, C1 + 20 * F, 10);
    const undo0 = undoCount(docs);
    contextmenu(at.x, at.y);
    // the delete item runs the registered command: use the panel's own action
    off();
    off = registerCommands(getWindowCommands(), [
      {
        id: 'timeline.deleteSelection',
        title: 'Delete',
        run: () => void getTimelinePanel()!.deleteSelection!(),
      },
    ]);
    act(() => tid('timeline-key-menu-delete').click());
    expect(xKeys(docs).map((k) => k.tick)).toEqual([0, 60 * F]);
    expect(undoCount(docs)).toBe(undo0 + 1);
  });

  it('UX3: double-click on a curve line adds a shape-kept key there (one undo step)', () => {
    const docs = curves();
    const s = scaleOf();
    const asset = timelineDoc(docs, 'a')!;
    const inst = curveInstances(asset, { trackId: 'mv', curve: 'transform.t:0' })[0]!;
    const p = px(s, C1 + 4 * F, evalCurve(instanceCurve(asset, inst), 4 * F));
    const undo0 = undoCount(docs);
    act(
      () =>
        void tid('timeline-curves').dispatchEvent(
          new MouseEvent('dblclick', { bubbles: true, clientX: p.x, clientY: p.y }),
        ),
    );
    expect(xKeys(docs).map((k) => k.tick)).toEqual([0, 4 * F, 20 * F, 60 * F]);
    expect(undoCount(docs)).toBe(undo0 + 1);
  });

  it('UX3: right-click on a curve line opens "Add key here" (no Paste); it adds the key', () => {
    const docs = curves();
    const s = scaleOf();
    const asset = timelineDoc(docs, 'a')!;
    const inst = curveInstances(asset, { trackId: 'mv', curve: 'transform.t:0' })[0]!;
    const p = px(s, C1 + 4 * F, evalCurve(instanceCurve(asset, inst), 4 * F));
    const e = contextmenu(p.x, p.y);
    expect(e.defaultPrevented).toBe(true);
    const items = [...document.querySelectorAll('[data-testid^="timeline-keypoint-menu-"]')];
    expect(items.map((n) => n.textContent)).toEqual(['Add key here']);
    expect(menu()).toBeNull();
    const undo0 = undoCount(docs);
    act(() => tid('timeline-keypoint-menu-add').click());
    expect(xKeys(docs).map((k) => k.tick)).toEqual([0, 4 * F, 20 * F, 60 * F]);
    expect(undoCount(docs)).toBe(undo0 + 1);
  });

  it('UX5: empty space with several curves and no selection: Add key here / double-click take the nearest curve', () => {
    const docs = curves();
    const s = scaleOf();
    const asset = timelineDoc(docs, 'a')!;
    const at = (curve: string, frame: number) => {
      const inst = curveInstances(asset, { trackId: 'mv', curve })[0]!;
      return evalCurve(instanceCurve(asset, inst), frame * F);
    };
    const yKeys = () =>
      (timelineDoc(docs, 'a')!.tracks[0] as { clips: { curves: { keys: TimelineKey[] }[] }[] })
        .clips[0]!.curves[1]!.keys.length;
    const y0 = yKeys();
    const x0 = xKeys(docs).length;
    // frame 50: just above the y curve (value ~5), far from the x curve
    const near = px(s, C1 + 50 * F, at('transform.t:1', 50) + 0.3);
    const e = contextmenu(near.x, near.y);
    expect(e.defaultPrevented).toBe(true);
    expect([...document.querySelectorAll('[data-testid^="timeline-keypoint-menu-"]')].length).toBe(
      1,
    );
    act(() => tid('timeline-keypoint-menu-add').click());
    expect(yKeys()).toBe(y0 + 1);
    expect(xKeys(docs).length).toBe(x0);
  });

  it('UX5: double-click near the x curve (several curves, no selection) keys the x curve', () => {
    const docs = curves();
    const s = scaleOf();
    const asset = timelineDoc(docs, 'a')!;
    const inst = curveInstances(asset, { trackId: 'mv', curve: 'transform.t:0' })[0]!;
    const x0 = xKeys(docs).length;
    const v = evalCurve(instanceCurve(asset, inst), 4 * F);
    const nx = px(s, C1 + 4 * F, v - 0.2);
    act(
      () =>
        void tid('timeline-curves').dispatchEvent(
          new MouseEvent('dblclick', { bubbles: true, clientX: nx.x, clientY: nx.y }),
        ),
    );
    expect(xKeys(docs).length).toBe(x0 + 1);
  });

  it('a right-click on a key inside the selection keeps the whole selection', () => {
    curves();
    const s = scaleOf();
    const a = px(s, C1 - 2 * F, 11);
    const b = px(s, C1 + 22 * F, -1); // x keys at frames 0 and 20
    pointer('pointerdown', a.x, a.y);
    pointer('pointermove', b.x, b.y);
    runFrames();
    pointer('pointerup', b.x, b.y);
    const before = getTimelinePanel()!.selectedKeys!();
    expect(before.length).toBeGreaterThan(1);
    const at = px(s, C1 + 20 * F, 10);
    contextmenu(at.x, at.y);
    expect(getTimelinePanel()!.selectedKeys!()).toEqual(before);
    expect(menu()).not.toBeNull();
  });

  it('a right-click on empty space opens nothing', () => {
    curves();
    const s = scaleOf();
    const at = px(s, C1 + 8 * F, 9);
    const e = contextmenu(at.x, at.y);
    expect(e.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  it('T (the handle) opens the menu for the selected keys only', () => {
    curves();
    const h = getTimelinePanel()!;
    act(() => void h.tangentMenu!());
    expect(menu()).toBeNull();
    const at = px(scaleOf(), C1 + 20 * F, 10);
    pointer('pointerdown', at.x, at.y);
    pointer('pointerup', at.x, at.y);
    act(() => void h.tangentMenu!());
    expect(menu()).not.toBeNull();
    // Escape closes it
    act(
      () =>
        void document
          .querySelector('[role="menu"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(menu()).toBeNull();
  });
});
