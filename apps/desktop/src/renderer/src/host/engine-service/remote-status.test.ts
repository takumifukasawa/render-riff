import { describe, expect, it } from 'vitest';
import type { RemoteStateEvent } from '../protocol';
import { createRemoteStatusFeed, REMOTE_STATE_MS, remoteAlertKey } from './remote-status';

const closed = (): RemoteStateEvent => ({
  open: false,
  rev: 0,
  inputs: 0,
  dropped: 0,
  stale: 0,
  limited: 0,
  limitedOpen: 0,
  unsent: 0,
  problems: [],
  presets: [],
  lastInput: null,
});

function rig() {
  let s = closed();
  const sent: RemoteStateEvent[] = [];
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let next = 1;
  const feed = createRemoteStatusFeed({
    status: () => s,
    emit: (e) => sent.push(e),
    clock: {
      setInterval: (cb, ms) => {
        const id = next++;
        timers.set(id, { cb, ms });
        return id;
      },
      clearInterval: (h) => void timers.delete(h as number),
    },
  });
  return {
    feed,
    sent,
    timers,
    set(p: Partial<RemoteStateEvent>) {
      s = { ...s, ...p };
    },
    tick() {
      for (const t of [...timers.values()]) t.cb();
    },
  };
}

describe('remote.state feed (F5-7)', () => {
  it('closed and unchanged: no timer, nothing sent, even while watched (A8)', () => {
    const r = rig();
    r.feed.changed();
    expect(r.sent).toEqual([]);
    r.feed.watch(true); // the panel shows the state once
    expect(r.sent).toHaveLength(1);
    expect(r.timers.size).toBe(0);
    r.feed.changed();
    expect(r.sent).toHaveLength(1);
  });

  it('a chip-relevant change is sent at once without a watcher; a counter change is not', () => {
    const r = rig();
    r.set({ open: true });
    r.feed.changed();
    expect(r.sent.map((s) => s.open)).toEqual([true]);
    expect(r.timers.size).toBe(0); // nobody watches
    r.set({ inputs: 5 });
    r.feed.changed();
    expect(r.sent).toHaveLength(1);
    r.set({ problems: ['remote.json: bad'] });
    r.feed.changed();
    r.set({ limitedOpen: 1 });
    r.feed.changed();
    r.set({ limitedOpen: 9 });
    r.feed.changed();
    expect(r.sent).toHaveLength(3);
  });

  it('watched and open: one timer at REMOTE_STATE_MS; unwatched or closed: stopped', () => {
    const r = rig();
    r.set({ open: true });
    r.feed.changed();
    r.feed.watch(true);
    expect(r.timers.size).toBe(1);
    expect([...r.timers.values()][0]!.ms).toBe(REMOTE_STATE_MS);
    r.set({ inputs: 3 });
    r.tick();
    expect(r.sent.at(-1)!.inputs).toBe(3);
    r.feed.watch(false);
    expect(r.timers.size).toBe(0);
    r.feed.watch(true);
    r.set({ open: false });
    r.feed.changed();
    expect(r.timers.size).toBe(0);
    expect(r.sent.at(-1)!.open).toBe(false);
  });

  it('snapshot sends now (a new editor link); dispose stops the timer', () => {
    const r = rig();
    r.feed.snapshot();
    expect(r.sent).toHaveLength(1);
    r.set({ open: true });
    r.feed.watch(true);
    r.feed.changed();
    expect(r.timers.size).toBe(1);
    r.feed.dispose();
    expect(r.timers.size).toBe(0);
  });

  it('remoteAlertKey: open, limited since open, the problems and the preset names', () => {
    expect(remoteAlertKey(closed())).toBe('0|0||');
    expect(remoteAlertKey({ ...closed(), open: true, limitedOpen: 4, problems: ['a', 'b'] })).toBe(
      '1|1|a\nb|',
    );
    expect(remoteAlertKey({ ...closed(), presets: ['calm', 'loud'] })).toBe('0|0||calm\nloud');
  });
});
