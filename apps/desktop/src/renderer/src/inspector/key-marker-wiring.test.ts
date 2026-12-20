// @vitest-environment jsdom
// RK1 (review state M): with Record off the markers' target is the Timeline panel's shown file /
// director, so the page wiring must hear the panel (its file / director, open / close) without a
// hand-made notify.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPanelPresences } from '../shell/panel-presence';
import { notifyTimelinePanel, registerTimelinePanel } from '../timeline/commands-panel';
import { recordRefusalText } from '../timeline/record-state';
import { createPageWiring } from './key-marker-wiring';

const handle = () => ({
  timeline: () => 'a',
  addKey: () => {},
  deleteSelection: () => {},
  frameAll: () => {},
});

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
  setPanelPresences(new Map());
});

describe('page wiring subscriptions', () => {
  it('the Timeline panel changing its file / director notifies the markers', () => {
    const cb = vi.fn();
    off = createPageWiring().store.source.subscribe(cb);
    cb.mockClear();
    notifyTimelinePanel();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('the panel mounting and unmounting notifies the markers', () => {
    const cb = vi.fn();
    off = createPageWiring().store.source.subscribe(cb);
    cb.mockClear();
    const unregister = registerTimelinePanel(handle());
    expect(cb).toHaveBeenCalledTimes(1);
    unregister();
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('the panel being closed / shown notifies the markers', () => {
    const cb = vi.fn();
    off = createPageWiring().store.source.subscribe(cb);
    cb.mockClear();
    setPanelPresences(new Map([['timeline', 'shown' as const]]));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('an unsubscribed wiring hears nothing', () => {
    const cb = vi.fn();
    createPageWiring().store.source.subscribe(cb)();
    notifyTimelinePanel();
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('refusal text (L3)', () => {
  it('a refused removal says it was not removed; a key says it was not keyed', () => {
    const base = { entity: 'cube', label: 'Position', reason: 'no key at f10' };
    expect(recordRefusalText(base)).toBe('Position was not keyed: no key at f10');
    expect(recordRefusalText({ ...base, action: 'add' })).toBe(
      'Position was not keyed: no key at f10',
    );
    expect(recordRefusalText({ ...base, action: 'remove' })).toBe(
      'Position: the key was not removed: no key at f10',
    );
  });
});
