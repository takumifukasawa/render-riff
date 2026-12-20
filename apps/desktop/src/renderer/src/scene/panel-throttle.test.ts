import { describe, expect, it } from 'vitest';
import {
  changePanelThrottle,
  createPanelThrottle,
  disposePanelThrottle,
  PANEL_DRAG_MS,
} from './panel-throttle';

function rig() {
  let now = 0;
  const timers: { at: number; cb: () => void; id: number }[] = [];
  let ids = 0;
  let notified = 0;
  const t = createPanelThrottle({
    notify: () => notified++,
    now: () => now,
    setTimer: (cb, ms) => {
      const id = ++ids;
      timers.push({ at: now + ms, cb, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const x of timers.filter((x) => x.at <= now)) {
      timers.splice(timers.indexOf(x), 1);
      x.cb();
    }
  };
  return { t, advance, notified: () => notified, pending: () => timers.length };
}

describe('panel throttle (RF04: panels follow a drag at most every PANEL_DRAG_MS)', () => {
  it('outside a drag every change is passed on at once', () => {
    const r = rig();
    for (let i = 0; i < 5; i++) changePanelThrottle(r.t, false);
    expect(r.notified()).toBe(5);
    expect(r.pending()).toBe(0);
  });

  it('during a drag: the first change at once, the rest of the window as one trailing notification', () => {
    const r = rig();
    changePanelThrottle(r.t, true);
    expect(r.notified()).toBe(1);
    for (let i = 0; i < 10; i++) {
      r.advance(4);
      changePanelThrottle(r.t, true);
    }
    expect(r.notified()).toBe(1);
    expect(r.pending()).toBe(1);
    r.advance(PANEL_DRAG_MS);
    expect(r.notified()).toBe(2); // the last change lands
    expect(r.pending()).toBe(0);
  });

  it('the commit that ends a drag is passed on at once and cancels the pending one', () => {
    const r = rig();
    changePanelThrottle(r.t, true);
    r.advance(5);
    changePanelThrottle(r.t, true);
    expect(r.pending()).toBe(1);
    changePanelThrottle(r.t, false);
    expect(r.notified()).toBe(2);
    expect(r.pending()).toBe(0);
    r.advance(PANEL_DRAG_MS * 2);
    expect(r.notified()).toBe(2);
  });

  it('dispose drops a pending notification', () => {
    const r = rig();
    changePanelThrottle(r.t, true);
    r.advance(1);
    changePanelThrottle(r.t, true);
    disposePanelThrottle(r.t);
    r.advance(PANEL_DRAG_MS * 2);
    expect(r.notified()).toBe(1);
  });
});
