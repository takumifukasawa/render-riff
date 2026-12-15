// @vitest-environment jsdom
// CA7 (decision 0037 §5, §8): markers in the Timeline panel (DOM): K on an event row while paused
// adds a marker and opens the popover; while playing K K K adds three and opens nothing (focus
// stays); the arg field refuses bad JSON with the reason; rename; copy / paste / delete; Enter;
// the Events leaf's command. The lanes' pointer logic is pure (marker-select tests).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import { type EventTrack, type TimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineViewProps } from './TimelinePanel';
import { getTimelinePanel } from './commands-panel';
import { createMarkerClipboardStore, markerCommands } from './commands-markers';
import type { Command } from '../commands/registry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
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
const scene = { version: 7, entities: [cam] } as unknown as Scene;

function asset(): TimelineAsset {
  const a = gestureAsset();
  a.tracks.push({
    id: 'ev',
    kind: 'event',
    binding: 'Cam',
    markers: [{ id: 'm1', tick: 400, event: 'hit', arg: { n: 1 } }],
  });
  return a;
}

function docsWith(a: TimelineAsset): TimelineDocs {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: a, rev: 1 }],
  });
  return docs;
}

function props(docs: TimelineDocs, playing: boolean): TimelineViewProps {
  const a = timelineDoc(docs, 'a')!;
  return {
    name: 'a',
    asset: a,
    scene,
    director: null,
    dirView: {
      previewing: true,
      at: Date.now(),
      director: {
        entity: 'd',
        component: 'c',
        timeline: 'a',
        tick: 6000,
        playing,
        wrap: 'hold',
        duration: a.duration,
        tickResolution: a.tickResolution,
      },
    } as TimelineViewProps['dirView'],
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
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const tid = (id: string) => {
  const el = q(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el;
};
const render = (docs: TimelineDocs, playing = false) =>
  act(() => root.render(<TimelineView {...props(docs, playing)} />));
const markers = (docs: TimelineDocs) =>
  (timelineDoc(docs, 'a')!.tracks.find((t) => t.id === 'ev') as EventTrack).markers;
const key = (el: Element, k: string) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const typeInto = (el: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

function commands(docs: TimelineDocs) {
  const list = markerCommands({
    docs: () => docs,
    panel: getTimelinePanel,
    focused: () => true,
    clipboard: createMarkerClipboardStore(),
  });
  const cmd = (id: string): Command => list.find((c) => c.id === id)!;
  const run = (id: string, args?: unknown) => {
    let out: unknown;
    act(() => void (out = cmd(id).run(args)));
    render(docs, playingNow);
    return out as { ok: boolean; markers?: string[]; message?: string };
  };
  return { cmd, run };
}
let playingNow = false;

const EVENT_ROW = 'timeline-row-binding:Cam/event:ev';

describe('markers in the Timeline panel', () => {
  it('K on an event row while paused adds a marker at the playhead and opens the popover', () => {
    playingNow = false;
    const docs = docsWith(asset());
    render(docs);
    const { cmd, run } = commands(docs);
    expect(cmd('timeline.addMarker').enabled!()).toBe(false); // no event row: K stays addKey's
    act(() => tid(EVENT_ROW).click());
    expect(cmd('timeline.addMarker').enabled!()).toBe(true);
    const r = run('timeline.addMarker');
    expect(r.ok).toBe(true);
    const m = markers(docs);
    expect(m).toHaveLength(2);
    // the track's last name, at the playhead snapped to a frame
    expect(m[1]!.event).toBe('hit');
    expect(m[1]!.tick % 400).toBe(0);
    expect(tid('timeline-marker-popover')).toBeTruthy();
    expect((tid('timeline-marker-name') as HTMLInputElement).value).toBe('hit');
    expect(document.activeElement).toBe(tid('timeline-marker-name'));
  });

  it('K K K while playing adds three markers, opens nothing, the focus stays', () => {
    playingNow = true;
    const docs = docsWith(asset());
    render(docs, true);
    const { run } = commands(docs);
    act(() => tid(EVENT_ROW).click());
    const focus = document.activeElement;
    run('timeline.addMarker');
    run('timeline.addMarker');
    run('timeline.addMarker');
    expect(markers(docs)).toHaveLength(4);
    expect(q('[data-testid="timeline-marker-popover"]')).toBeNull();
    expect(document.activeElement).toBe(focus);
    // the last one added is selected: Enter opens its popover
    const { cmd } = commands(docs);
    expect(cmd('timeline.editMarker').enabled!()).toBe(true);
    run('timeline.editMarker');
    expect(tid('timeline-marker-popover')).toBeTruthy();
    playingNow = false;
  });

  it('the arg field refuses invalid JSON with the reason and keeps the old value', () => {
    playingNow = false;
    const docs = docsWith(asset());
    render(docs);
    const { run } = commands(docs);
    act(() => tid(EVENT_ROW).click());
    run('timeline.addMarker', { tick: 800 });
    run('timeline.editMarker');
    const arg = tid('timeline-marker-arg') as HTMLInputElement;
    typeInto(arg, '{bad');
    key(arg, 'Enter');
    expect(tid('timeline-marker-note').textContent).toMatch(/^Not JSON/);
    expect(tid('timeline-marker-note').getAttribute('data-tone')).toBe('error');
    expect(markers(docs)[1]!.arg).toBeUndefined();
    typeInto(arg, JSON.stringify('x'.repeat(5000)));
    key(arg, 'Enter');
    expect(tid('timeline-marker-note').textContent).toMatch(/at most 4096/);
    typeInto(arg, '{"a": [1, 2]}');
    key(arg, 'Enter');
    render(docs);
    expect(markers(docs)[1]!.arg).toEqual({ a: [1, 2] });
    expect(q('[data-testid="timeline-marker-popover"]')).toBeNull();
  });

  it('the name combobox renames (free text) as one undo step; Escape closes', () => {
    const docs = docsWith(asset());
    render(docs);
    const { run } = commands(docs);
    act(() => tid(EVENT_ROW).click());
    run('timeline.addMarker', { tick: 800, event: 'go' });
    run('timeline.editMarker');
    const name = tid('timeline-marker-name') as HTMLInputElement;
    typeInto(name, 'boom');
    key(name, 'Enter');
    render(docs);
    expect(markers(docs).map((m) => m.event)).toEqual(['hit', 'boom']);
    key(tid('timeline-marker-name'), 'Escape');
    expect(q('[data-testid="timeline-marker-popover"]')).toBeNull();
  });

  it('copy / paste keeps the spacing at the playhead; Delete removes the selected markers', () => {
    const docs = docsWith(asset());
    render(docs);
    const { run, cmd } = commands(docs);
    act(() => tid(EVENT_ROW).click());
    run('timeline.addMarker', { tick: 1200, event: 'b' });
    // select both markers through the API copy (ids) and paste at 8000
    expect(cmd('timeline.pasteMarkers').enabled!()).toBe(false); // nothing copied yet
    const c = run('timeline.copyMarkers', { track: 'ev', markers: ['m1', markers(docs)[1]!.id] });
    expect(c.ok).toBe(true);
    const p = run('timeline.pasteMarkers', { tick: 8000 });
    expect(p.ok).toBe(true);
    expect(markers(docs).map((m) => m.tick)).toEqual([400, 1200, 8000, 8800]);
    // the pasted markers are selected: Delete removes them
    act(() => void getTimelinePanel()!.deleteSelection());
    expect(markers(docs).map((m) => m.tick)).toEqual([400, 1200]);
  });

  it('Add event track: the picked entity row, once', () => {
    const a = asset();
    a.tracks = a.tracks.filter((t) => t.id !== 'ev');
    const docs = docsWith(a);
    render(docs);
    const { run } = commands(docs);
    act(() => tid('timeline-row-binding:Cam').click());
    const r = run('timeline.addEventTrack');
    expect(r.ok).toBe(true);
    const ev = timelineDoc(docs, 'a')!.tracks.find((t) => t.kind === 'event');
    expect(ev).toMatchObject({ binding: 'Cam', markers: [] });
    expect(run('timeline.addEventTrack').ok).toBe(false);
  });

  it('the API adds a marker with an arg; a refusal answers the reason', () => {
    const docs = docsWith(asset());
    render(docs);
    const { cmd } = commands(docs);
    let r: unknown;
    act(
      () =>
        void (r = cmd('timeline.addMarker').run(
          { track: 'ev', tick: 30000, event: 'late', arg: [1] },
          'api',
        )),
    );
    expect(r).toMatchObject({ ok: true, track: 'ev' });
    expect(markers(docs).at(-1)).toMatchObject({ tick: 30000, event: 'late', arg: [1] });
    act(() => void (r = cmd('timeline.addMarker').run({ track: 'mv', tick: 0 }, 'api')));
    expect(r).toMatchObject({ ok: false, reason: 'not-event-track' });
    expect(cmd('timeline.addMarker').args!.check!({ arg: 'x'.repeat(5000) })).toMatch(/at most/);
  });
});

describe('the marker detail', () => {
  it('one selected marker shows its name, frame and arg; the arg commits as one step', () => {
    const docs = docsWith(asset());
    render(docs);
    const { run } = commands(docs);
    act(() => tid(EVENT_ROW).click());
    run('timeline.addMarker', { tick: 800, event: 'go' });
    expect(tid('timeline-detail').getAttribute('data-kind')).toBe('marker');
    expect(tid('timeline-detail').textContent).toContain('go @ f2');
    const arg = tid('timeline-detail-marker-arg') as HTMLInputElement;
    typeInto(arg, 'nope');
    key(arg, 'Enter');
    expect(tid('timeline-problem').textContent).toMatch(/^Not JSON/);
    typeInto(arg, '[3]');
    key(arg, 'Enter');
    expect(markers(docs)[1]!.arg).toEqual([3]);
  });
});
