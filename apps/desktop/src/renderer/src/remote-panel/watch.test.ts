import { describe, expect, it } from 'vitest';
import { startRemoteWatch } from './watch';

function rig(shown0: boolean) {
  let shown = shown0;
  const shownCbs = new Set<() => void>();
  const linkCbs = new Set<() => void>();
  const sent: boolean[] = [];
  const stop = startRemoteWatch({
    shown: () => shown,
    subscribeShown: (cb) => (shownCbs.add(cb), () => void shownCbs.delete(cb)),
    subscribeLink: (cb) => (linkCbs.add(cb), () => void linkCbs.delete(cb)),
    send: (on) => sent.push(on),
  });
  return {
    sent,
    stop,
    setShown(v: boolean) {
      shown = v;
      for (const cb of shownCbs) cb();
    },
    link() {
      for (const cb of linkCbs) cb();
    },
    listeners: () => shownCbs.size + linkCbs.size,
  };
}

describe('remote.watch (F5-7)', () => {
  it('hidden at start: nothing sent; shown / hidden: one message per change', () => {
    const r = rig(false);
    expect(r.sent).toEqual([]);
    r.setShown(true);
    r.setShown(true);
    r.setShown(false);
    expect(r.sent).toEqual([true, false]);
  });

  it('a new output link while shown sends it again; while hidden nothing', () => {
    const r = rig(true);
    expect(r.sent).toEqual([true]);
    r.link();
    expect(r.sent).toEqual([true, true]);
    r.setShown(false);
    r.link();
    expect(r.sent).toEqual([true, true, false]);
  });

  it('stop: unwatch once and no listeners left', () => {
    const r = rig(true);
    r.stop();
    expect(r.sent).toEqual([true, false]);
    expect(r.listeners()).toBe(0);
  });
});
