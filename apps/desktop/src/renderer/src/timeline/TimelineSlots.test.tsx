// @vitest-environment jsdom
// CA0 (decision 0037): the panel seams for F2 slice C change nothing on screen except the
// Frames | Beats switch, which 0037 §4.3 shows disabled without a tempo: the tempo slots sit after
// Duration (before + Track), no pinned row is drawn, and the detail bar's sections share one frame.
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
import { NO_TEMPO_TIP } from './TimelineTempo';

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
const scene = { version: 7, entities: [cam] } as unknown as Scene;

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

describe('CA0: the toolbar tempo slots', () => {
  it('Frames | Beats sits after Duration and before + Track: Frames, disabled, Beats says why', () => {
    act(() => root.render(<TimelineView {...props(docsWith(gestureAsset()))} />));
    const unit = tid('timeline-time-unit')!;
    expect(unit.getAttribute('aria-label')).toBe('Time unit');
    const order = [tid('timeline-duration')!, unit, tid('timeline-add-track')!];
    for (let i = 1; i < order.length; i++)
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    const frames = unit.querySelector<HTMLButtonElement>('[data-unit="frames"]')!;
    const beats = unit.querySelector<HTMLButtonElement>('[data-unit="beats"]')!;
    expect(frames.getAttribute('aria-pressed')).toBe('true');
    expect(frames.disabled && beats.disabled).toBe(true);
    expect(beats.getAttribute('data-tip')).toBe(NO_TEMPO_TIP);
  });

  it('read-only: no tempo slots (the edit bar is not drawn)', () => {
    act(() => root.render(<TimelineView {...props(null)} />));
    expect(tid('timeline-time-unit')).toBeNull();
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
