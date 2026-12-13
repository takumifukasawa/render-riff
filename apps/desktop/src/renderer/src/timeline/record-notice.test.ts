import { describe, expect, it, vi } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import {
  applyTimelineSnapshot,
  canUndoTimelineDoc,
  createTimelineDocs,
  editTimelineDoc,
  timelineDoc,
} from './docs';
import type { RecordEcho, Recorder } from './record-session';
import { createRecordState, type RecordState } from './record-state';
import {
  RECORD_NOTICE_MS,
  createRecordNoticeStore,
  dismissRecordNotice,
  undoRecordNotice,
  watchRecordKeys,
} from './record-notice';

/** TBR4 (decision 0031 U3 b): "Keyed <Field> at f<frame>" with an Undo that undoes that key. */

const RES = 24000; // the default display rate is 60 fps -> 400 ticks per frame

function fixture() {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'intro', status: 'ok', timeline: createTimelineAsset(RES), rev: 1 }],
  });
  const state: RecordState = createRecordState();
  state.on = true;
  state.file = 'intro';
  const rec = { echoes: [], listeners: new Set<() => void>(), rev: 0 } as unknown as Recorder;
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const log = vi.fn();
  const store = createRecordNoticeStore();
  const deps = {
    state,
    docs: () => docs,
    entityName: (id: string) => (id === 'e1' ? 'Cube' : null),
    log,
    setTimer: (fn: () => void, ms: number) => {
      timers.push({ fn, ms, live: true });
      return timers.length - 1;
    },
    clearTimer: (h: unknown) => void (timers[h as number]!.live = false),
  };
  const off = watchRecordKeys(store, rec, deps);
  const key = (entity: string, path: string[], tick: number) => {
    const echo = {
      entity,
      path,
      value: 1,
      director: { entity: 'dir', component: 'c' },
      tick,
      seen: null,
      until: 1,
    } as RecordEcho;
    (rec as unknown as { echoes: RecordEcho[] }).echoes = [...rec.echoes, echo];
    for (const cb of [...rec.listeners]) cb();
  };
  return { docs, state, rec, store, timers, log, off, key };
}

describe('record notice', () => {
  it('a new key shows "Keyed <entity> <field> at f<frame>", writes the Console line, restarts the timer', () => {
    const f = fixture();
    f.key('e1', ['transform', 't'], 800 * 3);
    expect(f.store.notice?.text).toBe('Keyed Cube transform.t at f6');
    expect(f.store.notice?.file).toBe('intro');
    expect(f.log).toHaveBeenCalledWith('Keyed Cube transform.t at f6');
    expect(f.timers[0]).toMatchObject({ ms: RECORD_NOTICE_MS, live: true });
    f.key('e9', ['x'], 400);
    expect(f.store.notice?.text).toBe('Keyed e9 x at f1');
    expect(f.timers[0]!.live).toBe(false); // the first timer was replaced
    // an echo already seen does not notify again
    for (const cb of [...f.rec.listeners]) cb();
    expect(f.log).toHaveBeenCalledTimes(2);
  });

  it('goes after the timeout, and when Record turns off', () => {
    const f = fixture();
    f.key('e1', ['a'], 0);
    f.timers[0]!.fn();
    expect(f.store.notice).toBeNull();
    f.key('e1', ['a'], 0);
    f.state.on = false;
    for (const cb of [...f.state.listeners]) cb();
    expect(f.store.notice).toBeNull();
  });

  it('Undo undoes that key in the timeline file history and dismisses the notice', () => {
    const f = fixture();
    const before = timelineDoc(f.docs, 'intro')!;
    editTimelineDoc(
      f.docs,
      'intro',
      [{ op: 'set', path: ['duration'], value: before.duration * 2 }] as never,
      'Record x',
    );
    expect(canUndoTimelineDoc(f.docs, 'intro')).toBe(true);
    f.key('e1', ['a'], 0);
    expect(undoRecordNotice(f.store, f.docs, { clearTimer: () => {} })).toBe(true);
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(before.duration);
    expect(f.store.notice).toBeNull();
    // nothing up, nothing to undo
    expect(undoRecordNotice(f.store, f.docs)).toBe(false);
  });

  it('Undo with nothing to undo only dismisses', () => {
    const f = fixture();
    f.key('e1', ['a'], 0);
    expect(undoRecordNotice(f.store, f.docs, { clearTimer: () => {} })).toBe(false);
    expect(f.store.notice).toBeNull();
    dismissRecordNotice(f.store);
  });
});
