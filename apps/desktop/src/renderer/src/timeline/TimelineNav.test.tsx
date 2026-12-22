// @vitest-environment jsdom
// TB7c (decision 0029 §5 / §7): the Timeline panel's transport row, the ruler scrub and the panel
// hook the timeline commands use (TB5 commands-panel.ts), in a DOM with a fake transport.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Scene } from '@render-riff/scene';
import { ticksPerFrame } from '@render-riff/timeline';
import type { ApiTimelineState } from '../../../shared/api/methods-timeline';
import type { TimelineTransport } from '../api/timeline-transport';
import { getConsoleLog, linesConsoleLog } from '../console/console-log';
import { getTimelinePanel, inTimelinePanel } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { TimelineEmpty, TimelineView, type TimelineViewProps } from './TimelinePanel';
import { TIP_FOLLOW_MS } from './TimelineNav';
import { secondsTip } from './panel-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const runFrames = () =>
  act(() => {
    const f = frames;
    frames = [];
    for (const cb of f) cb(0);
  });
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

const scene = { version: 8, entities: [] } as unknown as Scene;
const DIRECTOR = { entity: 'd', component: 'c', timeline: 'a', data: {} };

function fakeTransport() {
  const calls: [string, unknown][] = [];
  const st: ApiTimelineState = {
    director: { entity: 'd', component: 'c', timeline: 'a' },
    tick: 0,
    frame: 0,
    seconds: 0,
    playing: false,
    previewing: true,
    seq: 1,
  };
  const t: TimelineTransport = {
    state: () => Promise.resolve(st),
    transport: (playing, d) => {
      calls.push(['transport', { playing, d }]);
      return Promise.resolve();
    },
    setPreview: () => Promise.resolve(),
    seek: (to) => {
      calls.push(['seek', to]);
      return Promise.resolve(st);
    },
  };
  return { t, calls };
}

function docsWith(): TimelineDocs {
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
      { name: 'b', status: 'ok', timeline: gestureAsset(), rev: 1 },
    ],
  });
  return docs;
}

function props(
  docs: TimelineDocs,
  t: TimelineTransport,
  director: TimelineViewProps['director'] = DIRECTOR,
): TimelineViewProps {
  const asset = timelineDoc(docs, 'a')!;
  return {
    name: 'a',
    asset,
    scene,
    director,
    dirView: director
      ? ({
          previewing: true,
          at: 0,
          director: {
            entity: 'd',
            component: 'c',
            timeline: 'a',
            tick: 0,
            playing: false,
            wrap: 'hold',
            duration: asset.duration,
            tickResolution: asset.tickResolution,
          },
        } as TimelineViewProps['dirView'])
      : null,
    edit: {
      target: docsEditTarget(docs, 'a'),
      banner: null,
      onReload: () => {},
      params: [],
      declaredIds: null,
      refreshParams: () => {},
      entity: null,
      registry: createSceneRegistry(),
    },
    nav: { head: <span data-testid="head" />, note: null },
    transport: () => t,
  };
}

const tid = (id: string) => {
  const el = document.querySelector(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el as HTMLElement;
};
const pointer = (el: Element, type: string, clientX = 0, shiftKey = false) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0, shiftKey });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void el.dispatchEvent(e));
};
const click = (el: Element) =>
  act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

describe('Timeline panel transport and scrub (DOM)', () => {
  it('the panel root is the timeline focus scope and registers the panel hook', () => {
    const docs = docsWith();
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    expect(inTimelinePanel(tid('timeline-ruler'))).toBe(true);
    const panel = getTimelinePanel()!;
    expect(panel.timeline()).toBe('a');
    expect(panel.director?.()).toEqual({ entity: 'd', component: 'c' });
    act(() => root.unmount());
    expect(getTimelinePanel()).toBeNull();
    root = createRoot(host);
  });

  it('play / step / start / end drive the director transport', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t, calls } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    click(tid('timeline-play'));
    click(tid('timeline-step-forward'));
    click(tid('timeline-end'));
    await flush();
    const d = { entity: 'd', component: 'c' };
    expect(calls).toEqual([
      ['transport', { playing: true, d }],
      ['seek', { tick: tpf, director: d }],
      ['seek', { tick: asset.duration, director: d }],
    ]);
    // the readout shows the frame at once (held until the output answers)
    expect(tid('timeline-frame').textContent).toBe(String(Math.round(asset.duration / tpf)));
  });

  it('previous / next key buttons go to the neighbouring key and disable at the ends (UX1 H7)', () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const prev = tid('timeline-prev-key') as HTMLButtonElement;
    const next = tid('timeline-next-key') as HTMLButtonElement;
    expect(prev.getAttribute('aria-label')).toBe('Previous key (Mod+[)');
    expect(next.getAttribute('aria-label')).toBe('Next key (Mod+])');
    // the playhead starts on the first key: nothing before it
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    click(next);
    expect(Number(tid('timeline-frame').textContent)).toBeGreaterThan(0);
    expect((tid('timeline-prev-key') as HTMLButtonElement).disabled).toBe(false);
    for (let i = 0; i < 40 && !(tid('timeline-next-key') as HTMLButtonElement).disabled; i++)
      click(tid('timeline-next-key'));
    expect((tid('timeline-next-key') as HTMLButtonElement).disabled).toBe(true);
    expect(Number(tid('timeline-frame').textContent) * tpf).toBeLessThanOrEqual(asset.duration);
    click(tid('timeline-prev-key'));
    expect((tid('timeline-next-key') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a ruler scrub moves the playhead and seeks at most once per animation frame; CA4: scrub steps, then the release', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t, calls } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const ruler = tid('timeline-ruler');
    // no lane width in jsdom: 1 px = 1 tick
    pointer(ruler, 'pointerdown', tpf * 3);
    pointer(ruler, 'pointermove', tpf * 4);
    pointer(ruler, 'pointermove', tpf * 5);
    expect(tid('timeline-frame').textContent).toBe('5');
    runFrames();
    pointer(ruler, 'pointerup', tpf * 5);
    runFrames();
    await flush();
    // 0037 §3.8 (M2): the output holds the director while scrubbing, the release resumes it
    expect(calls.filter((c) => c[0] === 'seek')).toEqual([
      ['seek', { tick: tpf * 5, director: { entity: 'd', component: 'c' }, scrub: true }],
      ['seek', { tick: tpf * 5, director: { entity: 'd', component: 'c' }, scrub: false }],
    ]);
  });

  it('CA4: a scrub cancelled by the system (pointercancel) still releases the output', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t, calls } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const ruler = tid('timeline-ruler');
    pointer(ruler, 'pointerdown', tpf * 2);
    runFrames();
    pointer(ruler, 'pointercancel', tpf * 2);
    runFrames();
    await flush();
    expect(
      calls.filter((c) => c[0] === 'seek').map((c) => (c[1] as { scrub?: boolean }).scrub),
    ).toEqual([true, false]);
  });

  it('UX7: Shift while scrubbing snaps to a key (highlight on the playhead); released mid-drag it stops', () => {
    const docs = docsWith();
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const ruler = tid('timeline-ruler');
    const head = tid('timeline-playhead');
    // 1 px = 1 tick in jsdom; the fixture has a key at tick 4400 (clip c1 starts at 4000)
    pointer(ruler, 'pointerdown', 4403);
    expect(head.hasAttribute('data-snap')).toBe(false); // no Shift: plain frame snapping
    pointer(ruler, 'pointermove', 4403, true);
    expect(head.hasAttribute('data-snap')).toBe(true);
    expect(tid('timeline-frame').textContent).toBe('11');
    pointer(ruler, 'pointermove', 4100, true); // 300 ticks from any point: outside the radius
    expect(head.hasAttribute('data-snap')).toBe(false);
    pointer(ruler, 'pointermove', 4403, true);
    pointer(ruler, 'pointermove', 4403, false); // Shift released: next move is plain
    expect(head.hasAttribute('data-snap')).toBe(false);
    pointer(ruler, 'pointermove', 4403, true);
    pointer(ruler, 'pointerup', 4403, true);
    expect(head.hasAttribute('data-snap')).toBe(false); // cleared with the drag
  });

  it('the frame readout tooltip follows the playhead while hovered (RB2 L10)', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const readout = tid('timeline-frame');
    act(() => void readout.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(readout.getAttribute('data-tip')).toBe(secondsTip(0, asset.tickResolution, tpf));
    pointer(tid('timeline-ruler'), 'pointerdown', tpf * 30);
    pointer(tid('timeline-ruler'), 'pointerup', tpf * 30);
    await act(() => new Promise((r) => setTimeout(r, TIP_FOLLOW_MS * 2)));
    expect(readout.getAttribute('data-tip')).toBe(secondsTip(tpf * 30, asset.tickResolution, tpf));
  });

  it('Escape during a ruler scrub puts the playhead back (RB2 L2)', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t, calls } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const ruler = tid('timeline-ruler');
    pointer(ruler, 'pointerdown', tpf * 3);
    pointer(ruler, 'pointermove', tpf * 6);
    runFrames();
    expect(tid('timeline-frame').textContent).toBe('6');
    act(
      () =>
        void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(tid('timeline-frame').textContent).toBe('0');
    pointer(ruler, 'pointermove', tpf * 8); // the scrub is over: moves do nothing
    pointer(ruler, 'pointerup', tpf * 8);
    runFrames();
    await flush();
    const seeks = calls.filter((c) => c[0] === 'seek').map((c) => (c[1] as { tick: number }).tick);
    expect(seeks.at(-1)).toBe(0);
    expect(tid('timeline-frame').textContent).toBe('0');
  });

  it('the toolbar zoom buttons zoom around the lane centre and Fit frames all (RB2 L9)', () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    pointer(tid('timeline-ruler'), 'pointerdown', tpf * 5);
    pointer(tid('timeline-ruler'), 'pointerup', tpf * 5);
    const x = () =>
      parseFloat(tid('timeline-playhead').style.transform.slice('translateX('.length));
    expect(x()).toBe(tpf * 5); // 1 px per tick before layout (the zoom-in limit)
    click(tid('timeline-zoom-out'));
    expect(x()).toBeCloseTo((tpf * 5) / 1.5);
    click(tid('timeline-zoom-in'));
    expect(x()).toBeCloseTo(tpf * 5);
    click(tid('timeline-zoom-fit'));
    expect(x()).not.toBeCloseTo(tpf * 5);
  });

  it('a file no director uses: the playhead is local, play and Preview are off', async () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t, calls } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t, null)} />));
    expect((tid('timeline-play') as HTMLButtonElement).disabled).toBe(true);
    expect(tid('timeline-preview').getAttribute('aria-checked')).toBe('false');
    click(tid('timeline-step-forward'));
    pointer(tid('timeline-ruler'), 'pointerdown', tpf * 2);
    pointer(tid('timeline-ruler'), 'pointerup', tpf * 2);
    runFrames();
    await flush();
    expect(tid('timeline-frame').textContent).toBe('2');
    expect(calls).toEqual([]);
    expect(getTimelinePanel()?.director?.()).toBeUndefined();
  });

  it('a timeline switch starts the view afresh (no scrub, row or problem carried over)', () => {
    const docs = docsWith();
    const asset = timelineDoc(docs, 'a')!;
    const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate)!;
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    pointer(tid('timeline-ruler'), 'pointerdown', tpf * 5);
    pointer(tid('timeline-ruler'), 'pointerup', tpf * 5);
    act(() => tid('timeline-row-binding:Cam').click());
    act(() => void getTimelinePanel()!.deleteSelection());
    expect(tid('timeline-frame').textContent).toBe('5');
    expect(tid('timeline-row-binding:Cam').getAttribute('aria-selected')).toBe('true');
    const b = props(docs, t, { ...DIRECTOR, entity: 'd2', timeline: 'b' });
    const edit = { ...b.edit!, target: docsEditTarget(docs, 'b') };
    act(() =>
      root.render(<TimelineView {...b} name="b" asset={timelineDoc(docs, 'b')!} edit={edit} />),
    );
    expect(tid('timeline-frame').textContent).toBe('0');
    expect(tid('timeline-row-binding:Cam').getAttribute('aria-selected')).toBe('false');
    expect(document.querySelector('[data-testid="timeline-problem"]')).toBeNull();
    expect(getTimelinePanel()!.timeline()).toBe('b');
  });

  it('a read-only or empty panel registers and answers with its own reason', () => {
    const docs = docsWith();
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} edit={null} />));
    const ro = getTimelinePanel()!;
    expect(() => ro.addKey()).toThrow(/read-only/);
    expect(() => ro.deleteSelection()).toThrow(/read-only/);
    act(() => void ro.frameAll()); // F still fits the view
    act(() =>
      root.render(
        <TimelineEmpty head={null} note={null} message="Loading the scene" director={null} />,
      ),
    );
    const empty = getTimelinePanel()!;
    expect(empty.timeline()).toBeNull();
    expect(() => empty.addKey()).toThrow(/No timeline shown: Loading the scene/);
    expect(() => empty.frameAll()).toThrow(/Loading the scene/);
  });

  it('timeline.deleteSelection / frameAll / addKey through the panel hook', () => {
    const docs = docsWith();
    const { t } = fakeTransport();
    act(() => root.render(<TimelineView {...props(docs, t)} />));
    const panel = getTimelinePanel()!;
    const before = timelineDoc(docs, 'a');
    const logged = linesConsoleLog(getConsoleLog()).length;
    act(() => void panel.deleteSelection()); // nothing selected: a hint, no edit
    expect(timelineDoc(docs, 'a')).toBe(before);
    expect(tid('timeline-problem').textContent).toMatch(/Nothing selected/);
    act(() => void panel.addKey()); // no track row selected
    expect(tid('timeline-problem').textContent).toMatch(/track row/);
    // RB2 (L5): hints are not Console warnings
    expect(linesConsoleLog(getConsoleLog()).length).toBe(logged);
    act(() => void panel.frameAll());
  });
});
