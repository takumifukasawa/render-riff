// @vitest-environment jsdom
// TBR4 (decision 0031 D9 / U3 b): the toolbar Record button, the red playhead / ruler mode of the
// panel and the Scene view badge / key notice, in a DOM.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSceneRegistry, type Scene } from '@render-riff/scene';
import { RecordBadge, RecordKeyNotice } from '../scene-view/RecordOverlay';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc } from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineViewProps } from './TimelinePanel';
import type { NavRecord } from './TimelineNav';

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

const scene = { version: 8, entities: [] } as unknown as Scene;

function view(record: NavRecord | undefined, note: string | null = null): TimelineViewProps {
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
  const asset = timelineDoc(docs, 'a')!;
  return {
    name: 'a',
    asset,
    scene,
    director: { entity: 'd', component: 'c', timeline: 'a', data: {} },
    dirView: null,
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
    nav: { head: <span />, note, ...(record ? { record } : {}) },
  };
}

const tid = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = (el: Element) =>
  act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const rec = (o: Partial<NavRecord> = {}): NavRecord => ({
  on: false,
  active: false,
  unavailable: null,
  onToggle: () => {},
  ...o,
});

describe('toolbar Record button', () => {
  it('is pressed while on, calls onToggle, and marks the panel for the red playhead / ruler', () => {
    const onToggle = vi.fn();
    act(() => root.render(<TimelineView {...view(rec({ onToggle }))} />));
    const btn = tid('timeline-record')!;
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(tid('timeline-panel')!.hasAttribute('data-record')).toBe(false);
    click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    act(() => root.render(<TimelineView {...view(rec({ on: true, active: true }))} />));
    expect(tid('timeline-record')!.getAttribute('aria-pressed')).toBe('true');
    expect(tid('timeline-record')!.dataset['variant']).toBe('danger');
    expect(tid('timeline-panel')!.dataset['record']).toBe('active');
  });

  it('suspended: still pressed, the panel is marked suspended (tinted, not red), the note names why', () => {
    act(() =>
      root.render(
        <TimelineView
          {...view(
            rec({ on: true }),
            'Record suspended: the timeline is playing (pause it to record)',
          )}
        />,
      ),
    );
    expect(tid('timeline-panel')!.dataset['record']).toBe('suspended');
    expect(tid('timeline-note')!.textContent).toMatch(/^Record suspended: the timeline is playing/);
  });

  it('the tip follows the state: keys while active, the reason while suspended (RR2 L2)', () => {
    const tipOf = () => tid('timeline-record')!.getAttribute('data-tip');
    act(() => root.render(<TimelineView {...view(rec({ on: true, active: true }))} />));
    expect(tipOf()).toMatch(/become keys at the playhead/);
    act(() =>
      root.render(
        <TimelineView
          {...view(rec({ on: true, suspended: 'the timeline is playing (pause it to record)' }))}
        />,
      ),
    );
    expect(tipOf()).toBe(
      'Record suspended: the timeline is playing (pause it to record) (click to stop)',
    );
  });

  it('is disabled while off when there is nothing to record into', () => {
    act(() =>
      root.render(
        <TimelineView {...view(rec({ unavailable: 'no director plays this timeline' }))} />,
      ),
    );
    expect((tid('timeline-record') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a panel without the record prop (the design reference) has no button', () => {
    act(() => root.render(<TimelineView {...view(undefined)} />));
    expect(tid('timeline-record')).toBeNull();
  });
});

describe('Scene view overlay parts', () => {
  it('in Play the badge tells keys (stay) from Play edits (dropped at Stop); not in Edit (RR2 M4, D5)', () => {
    act(() => root.render(<RecordBadge file="intro" frame={12} suspended={null} />));
    expect(tid('scene-view-rec-play')).toBeNull();
    act(() => root.render(<RecordBadge file="intro" frame={12} suspended={null} play />));
    expect(tid('scene-view-rec-play')!.textContent).toBe('Play: only keys stay after Stop');
  });

  it('the badge shows REC, the timeline and the frame; suspended is marked', () => {
    act(() => root.render(<RecordBadge file="intro" frame={12} suspended={null} />));
    expect(tid('scene-view-rec-badge')!.textContent).toBe('RECintrof12');
    expect(tid('scene-view-rec-badge')!.hasAttribute('data-suspended')).toBe(false);
    act(() =>
      root.render(
        <RecordBadge file="intro" frame={null} suspended="no link to the output window" />,
      ),
    );
    expect(tid('scene-view-rec-badge')!.hasAttribute('data-suspended')).toBe(true);
  });

  it('the key notice shows the text and its Undo calls back', () => {
    const onUndo = vi.fn();
    act(() =>
      root.render(
        <RecordKeyNotice
          notice={{ id: 1, text: 'Keyed Cube transform.t at f6', file: 'a', origin: 'record' }}
          onUndo={onUndo}
        />,
      ),
    );
    expect(tid('scene-view-key-notice')!.textContent).toContain('Keyed Cube transform.t at f6');
    click(tid('scene-view-key-undo')!);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('RR4: the notice Undo is disabled with the reason as its tip while the key cannot be undone', () => {
    const onUndo = vi.fn();
    const reason = 'the key was changed or removed since (undo it in the Timeline panel)';
    act(() =>
      root.render(
        <RecordKeyNotice
          notice={{ id: 1, text: 'Keyed Cube transform.t at f6', file: 'a', origin: 'record' }}
          onUndo={onUndo}
          undoProblem={reason}
        />,
      ),
    );
    const b = tid('scene-view-key-undo') as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    click(b);
    expect(onUndo).not.toHaveBeenCalled();
    expect(document.body.innerHTML).toContain(reason);
  });
});
