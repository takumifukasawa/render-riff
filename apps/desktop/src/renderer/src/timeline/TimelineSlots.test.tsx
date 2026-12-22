// @vitest-environment jsdom
// CA0 / CA6 (decision 0037): the panel seams for F2 slice C: the tempo slots (CA6), no pinned row is
// drawn, and the detail bar's sections share one frame.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineViewProps } from './TimelinePanel';
import { TimelineDetailSection } from './TimelineDetail';
import { getTimeUnit, setTimeUnit } from './time-unit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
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
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 8, entities: [cam] } as unknown as Scene;

function docsWith(asset: TimelineAsset): TimelineDocs {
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

function props(docs: TimelineDocs | null): TimelineViewProps {
  const asset = docs ? timelineDoc(docs, 'a')! : gestureAsset();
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
        tick: 0,
        playing: false,
        wrap: 'hold',
        duration: asset.duration,
        tickResolution: asset.tickResolution,
      },
    } as TimelineViewProps['dirView'],
    edit: docs
      ? {
          target: docsEditTarget(docs, 'a'),
          banner: null,
          onReload: () => {},
          params: [],
          declaredIds: null,
          refreshParams: () => {},
          entity: cam,
          registry: createSceneRegistry(),
        }
      : null,
  };
}

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = (el: Element | null) => act(() => (el as HTMLElement).click());
const withTempo = (): TimelineAsset => ({ ...gestureAsset(), tempo: { bpm: 120 } });

describe('CA6: the toolbar tempo slots', () => {
  beforeEach(() => setTimeUnit('frames'));
  it('without a tempo: "No tempo" and a disabled Frames | Beats switch, left of the info slot', () => {
    act(() => root.render(<TimelineView {...props(docsWith(gestureAsset()))} />));
    expect(tid('timeline-tempo')!.textContent).toBe('No tempo');
    const unit = tid('timeline-unit')!;
    expect(unit.querySelectorAll('button')).toHaveLength(2);
    expect([...unit.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
    // the track buttons keep their order after the info slot (they are right of it)
    const bar = tid('timeline-info')!.parentElement!;
    const order = [...bar.children].map((c) => c.getAttribute('data-testid') ?? '');
    expect(order.indexOf('timeline-tempo')).toBe(-1); // wrapped in .rr-tl-tempo
    const idx = (id: string) =>
      [...bar.children].findIndex(
        (c) => c.querySelector(`[data-testid="${id}"]`) || c.getAttribute('data-testid') === id,
      );
    expect(idx('timeline-tempo')).toBeLessThan(idx('timeline-info'));
    expect(idx('timeline-unit')).toBeLessThan(idx('timeline-info'));
    expect(idx('timeline-info')).toBeLessThan(idx('timeline-add-track'));
  });
  it('with a tempo: the BPM shows and Beats can be picked; the ruler counts bars', () => {
    act(() => root.render(<TimelineView {...props(docsWith(withTempo()))} />));
    expect(tid('timeline-tempo')!.textContent).toBe('120 BPM');
    const beats = document.querySelector<HTMLButtonElement>('[data-unit="beats"]')!;
    expect(beats.disabled).toBe(false);
    expect(beats.getAttribute('aria-checked')).toBe('false');
    click(beats);
    expect(getTimeUnit()).toBe('beats');
    expect(document.querySelector('[data-unit="beats"]')!.getAttribute('aria-checked')).toBe(
      'true',
    );
    click(document.querySelector('[data-unit="frames"]'));
    expect(getTimeUnit()).toBe('frames');
  });
  it('the popover: its fields, and Remove tempo is one undo step that closes it', () => {
    const docs = docsWith(withTempo());
    act(() => root.render(<TimelineView {...props(docs)} />));
    expect(tid('timeline-tempo-popover')).toBeNull();
    click(tid('timeline-tempo'));
    const pop = tid('timeline-tempo-popover')!;
    expect(pop.getAttribute('role')).toBe('dialog');
    expect(tid('timeline-tempo-bpm')).not.toBeNull();
    expect(tid('timeline-tempo-beats-per-bar')).not.toBeNull();
    expect(tid('timeline-tempo-offset')).not.toBeNull();
    click(tid('timeline-tempo-remove'));
    expect(timelineDoc(docs, 'a')!.tempo).toBeUndefined();
    expect(tid('timeline-tempo-popover')).toBeNull();
    act(() => root.render(<TimelineView {...props(docs)} />)); // the panel re-renders on the new document
    expect(tid('timeline-tempo')!.textContent).toBe('No tempo');
  });
  it('removing the tempo leaves Beats', () => {
    const docs = docsWith(withTempo());
    act(() => root.render(<TimelineView {...props(docs)} />));
    click(document.querySelector('[data-unit="beats"]'));
    click(tid('timeline-tempo'));
    click(tid('timeline-tempo-remove'));
    expect(getTimeUnit()).toBe('frames');
  });
  it('a read-only timeline shows the tempo but cannot open the popover', () => {
    act(() => root.render(<TimelineView {...props(null)} />));
    expect((tid('timeline-tempo') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('CA0: pinned rows and the detail section slot', () => {
  it('no row is pinned: neither side of the pinned rows is drawn', () => {
    act(() => root.render(<TimelineView {...props(docsWith(gestureAsset()))} />));
    expect(tid('timeline-pinned-label')).toBeNull();
    expect(tid('timeline-pinned-lane')).toBeNull();
    expect(document.querySelector('.rr-tl-pinned')).toBeNull();
  });

  it('a detail section: the name slot, then the fields, under the detail test id and kind', () => {
    act(() =>
      root.render(
        <TimelineDetailSection kind="audio" name="kick.wav">
          <span data-testid="field">x</span>
        </TimelineDetailSection>,
      ),
    );
    const section = tid('timeline-detail')!;
    expect(section.getAttribute('data-kind')).toBe('audio');
    const [name, field] = [...section.children] as HTMLElement[];
    expect(name!.getAttribute('data-slot')).toBe('name');
    expect(name!.className).toContain('rr-truncate');
    expect(name!.textContent).toBe('kick.wav');
    expect(field!.getAttribute('data-testid')).toBe('field');
  });
});
